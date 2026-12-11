import "server-only";
import type { PhoneNumber } from "@prisma/client";
import { db } from "./db";
import { formatPhone, toE164 } from "./phone";
import { touchConversation } from "./conversations";
import { summarizeCall } from "./summarize";
import {
  callAction,
  decodeState,
  dialPstn,
  dialSoftphone,
  encodeState,
  hangupQuietly,
  ringbackUrl,
  startCallRecording,
  startTranscription,
  type ClientState,
} from "./telnyx";

/*
 * Every call runs through Telnyx Call Control, so the server controls caller ID and can record/transcribe.
 *
 * Inbound:  caller ──▶ ring every assigned softphone ──▶ first to answer wins ──▶ answer caller ──▶ notice ──▶ bridge
 *           nobody answers ──▶ AI Assistant (if configured) or greeting + beep + voicemail
 *
 * Outbound: user clicks Call ──▶ server dials the user's softphone (browser auto-answers, hears ringback)
 *           ──▶ server dials the customer from a verified business number ──▶ answered ──▶ notice ──▶ bridge
 *
 * Once bridged: each leg is transcribed separately (so we know who said what) and the call is recorded.
 * When it ends: Claude summarizes the transcript into the thread.
 */

type VoicePayload = {
  call_control_id: string;
  direction?: "incoming" | "outgoing";
  from?: string;
  to?: string;
  client_state?: string;
  recording_id?: string;
  recording_urls?: { mp3?: string };
  transcription_data?: { transcript?: string; is_final?: boolean };
};

const recordingEnabled = () => process.env.CALL_RECORDING !== "false";
const notice = () => process.env.CALL_RECORDING_NOTICE ?? "This call may be recorded and transcribed.";
const speak = (callControlId: string, payload: string, state: ClientState) =>
  callAction(callControlId, "speak", { payload, voice: "female", language: "en-US", client_state: encodeState(state) });

export async function handleVoiceEvent(type: string, p: VoicePayload) {
  const state = decodeState(p.client_state);
  switch (type) {
    case "call.initiated":
      if (p.direction === "incoming") await onInboundCall(p);
      break;
    case "call.answered":
      if (state?.k === "agent") await onSoftphoneAnswered(p.call_control_id, state.callId);
      else if (state?.k === "out-agent") await onOutboundSoftphoneAnswered(p.call_control_id, state.callId);
      else if (state?.k === "out-pstn") await onOutboundCustomerAnswered(p.call_control_id, state.callId);
      else if (state?.k === "bridge") await connect(p.call_control_id, state.callId, state.to);
      else if (state?.k === "vm")
        await speak(p.call_control_id, process.env.VOICEMAIL_GREETING || "Please leave a message after the tone.", state);
      else if (state?.k === "ai")
        await callAction(p.call_control_id, "ai_assistant_start", { assistant: { id: state.assistantId } });
      break;
    case "call.speak.ended":
      if (state?.k === "vm") {
        await callAction(p.call_control_id, "record_start", {
          format: "mp3",
          channels: "single",
          play_beep: true,
          max_length: 180,
          client_state: encodeState(state),
        });
        // Voicemails get a transcript too (the caller is the only speaker)
        if (recordingEnabled()) await startTranscription(p.call_control_id).catch((e) => console.error("Voicemail transcription failed", e));
      }
      else if (state?.k === "notice") await callAction(p.call_control_id, "bridge", { call_control_id: state.to });
      break;
    case "call.bridged":
      await onBridged(p.call_control_id);
      break;
    case "call.transcription":
      await onTranscription(p);
      break;
    case "call.recording.saved":
      await onRecordingSaved(p, state);
      break;
    case "call.hangup":
      await onHangup(p.call_control_id, state);
      break;
  }
}

// ---------- inbound ----------

async function onInboundCall(p: VoicePayload) {
  const to = toE164(p.to ?? "");
  const from = toE164(p.from ?? "") ?? p.from ?? "unknown";
  const number = to
    ? await db.phoneNumber.findUnique({ where: { e164: to }, include: { assignments: true } })
    : null;
  if (!number) {
    console.warn(`Inbound call to unknown number ${p.to}`);
    await hangupQuietly(p.call_control_id);
    return;
  }

  const conversation = await touchConversation(number.orgId, number.id, from);
  const call = await db.call.create({
    data: {
      orgId: number.orgId,
      phoneNumberId: number.id,
      conversationId: conversation.id,
      direction: "INBOUND",
      fromNumber: from,
      toNumber: number.e164,
      status: "RINGING",
      telnyxCallControlId: p.call_control_id,
    },
  });

  // Unassigned numbers ring the whole organization
  const userIds = number.assignments.length
    ? number.assignments.map((a) => a.userId)
    : (await db.membership.findMany({ where: { orgId: number.orgId } })).map((m) => m.userId);
  const users = await db.user.findMany({ where: { id: { in: userIds }, sipUsername: { not: null } } });

  const contact = await db.contact.findUnique({ where: { orgId_phone: { orgId: number.orgId, phone: from } } });
  const displayName = `${contact?.name ?? from} - ${number.label}`;

  const results = await Promise.allSettled(
    users.map(async (user) => {
      const callControlId = await dialSoftphone({
        sipUsername: user.sipUsername!,
        from,
        fromDisplayName: displayName,
        state: { k: "agent", callId: call.id },
      });
      await db.callLeg.create({ data: { callId: call.id, userId: user.id, callControlId } });
    }),
  );
  results.forEach((r) => r.status === "rejected" && console.error("Failed to ring softphone", r.reason));

  if (!results.some((r) => r.status === "fulfilled")) await sendToVoicemail(call.id, p.call_control_id);
}

async function onSoftphoneAnswered(legCallControlId: string, callId: string) {
  const leg = await db.callLeg.findUnique({ where: { callControlId: legCallControlId }, include: { call: true } });
  if (!leg?.call.telnyxCallControlId) {
    await hangupQuietly(legCallControlId);
    return;
  }

  // First answer wins; anyone answering a split second later gets dropped
  const won = await db.call.updateMany({
    where: { id: callId, status: "RINGING" },
    data: { status: "IN_PROGRESS", answeredAt: new Date(), userId: leg.userId },
  });
  if (!won.count) {
    await hangupQuietly(legCallControlId);
    return;
  }

  await db.callLeg.update({ where: { id: leg.id }, data: { state: "answered" } });
  const others = await db.callLeg.findMany({ where: { callId, state: "ringing", NOT: { id: leg.id } } });
  await Promise.all(others.map((o) => hangupQuietly(o.callControlId)));

  await callAction(leg.call.telnyxCallControlId, "answer", {
    client_state: encodeState({ k: "bridge", callId, to: legCallControlId }),
  });
}

/** Nobody picked up: hand the caller to the number's AI Assistant if it has one, otherwise voicemail. */
async function sendToVoicemail(callId: string, inboundCallControlId: string) {
  const call = await db.call.findUnique({ where: { id: callId }, include: { phoneNumber: true } });
  if (!call) return;
  const assistantId = call.phoneNumber.aiAssistantId;
  const claimed = await db.call.updateMany({
    where: { id: callId, status: "RINGING" },
    data: { status: assistantId ? "AI_HANDLED" : "MISSED" },
  });
  if (!claimed.count) return;
  await touchConversation(call.orgId, call.phoneNumberId, call.fromNumber, { unread: true });
  const state: ClientState = assistantId ? { k: "ai", callId, assistantId } : { k: "vm", callId };
  try {
    await callAction(inboundCallControlId, "answer", { client_state: encodeState(state) });
  } catch (e) {
    console.warn("Could not answer for voicemail/AI (caller probably hung up)", e);
  }
}

// ---------- outbound ----------

/** Step 1 of an outbound call: ring the user's own softphone, which auto-answers. */
export async function startOutboundCall(opts: {
  orgId: string;
  userId: string;
  sipUsername: string;
  number: PhoneNumber;
  to: string;
}) {
  const conversation = await touchConversation(opts.orgId, opts.number.id, opts.to);
  const contact = await db.contact.findUnique({ where: { orgId_phone: { orgId: opts.orgId, phone: opts.to } } });
  const call = await db.call.create({
    data: {
      orgId: opts.orgId,
      phoneNumberId: opts.number.id,
      conversationId: conversation.id,
      direction: "OUTBOUND",
      fromNumber: opts.number.e164,
      toNumber: opts.to,
      status: "RINGING",
      userId: opts.userId,
    },
  });
  try {
    const callControlId = await dialSoftphone({
      sipUsername: opts.sipUsername,
      from: opts.number.e164,
      fromDisplayName: `Calling ${contact?.name ?? formatPhone(opts.to)}`,
      state: { k: "out-agent", callId: call.id },
      timeoutSecs: 20,
    });
    await db.callLeg.create({ data: { callId: call.id, userId: opts.userId, callControlId } });
  } catch (e) {
    await db.call.update({ where: { id: call.id }, data: { status: "NO_ANSWER", endedAt: new Date() } });
    throw e;
  }
  return call;
}

/** Step 2: the user's softphone is up. Play ringback to them and dial the customer. */
async function onOutboundSoftphoneAnswered(agentCallControlId: string, callId: string) {
  const call = await db.call.findUnique({ where: { id: callId } });
  if (!call || call.status !== "RINGING") {
    await hangupQuietly(agentCallControlId);
    return;
  }
  await db.callLeg.updateMany({ where: { callControlId: agentCallControlId }, data: { state: "answered" } });
  try {
    await callAction(agentCallControlId, "playback_start", { audio_url: ringbackUrl(), loop: "infinity" });
  } catch (e) {
    console.warn("Ringback failed (is PUBLIC_URL reachable?)", e);
  }
  try {
    const pstn = await dialPstn({ to: call.toNumber, from: call.fromNumber, state: { k: "out-pstn", callId } });
    await db.call.update({ where: { id: callId }, data: { telnyxCallControlId: pstn } });
  } catch (e) {
    console.error("Outbound dial failed", e);
    await db.call.update({ where: { id: callId }, data: { status: "NO_ANSWER", endedAt: new Date() } });
    await hangupQuietly(agentCallControlId);
  }
}

/** Step 3: the customer answered. Stop ringback, play the notice, connect. */
async function onOutboundCustomerAnswered(customerCallControlId: string, callId: string) {
  const won = await db.call.updateMany({
    where: { id: callId, status: "RINGING" },
    data: { status: "IN_PROGRESS", answeredAt: new Date(), telnyxCallControlId: customerCallControlId },
  });
  const leg = await db.callLeg.findFirst({ where: { callId, state: "answered" } });
  if (!won.count || !leg) {
    await hangupQuietly(customerCallControlId);
    return;
  }
  try {
    await callAction(leg.callControlId, "playback_stop");
  } catch {}
  await connect(customerCallControlId, callId, leg.callControlId);
}

// ---------- both directions ----------

/** The customer leg is up: play the recording notice first (if recording), then bridge to the softphone. */
async function connect(customerCallControlId: string, callId: string, agentCallControlId: string) {
  if (recordingEnabled() && notice()) await speak(customerCallControlId, notice(), { k: "notice", callId, to: agentCallControlId });
  else await callAction(customerCallControlId, "bridge", { call_control_id: agentCallControlId });
}

async function onBridged(callControlId: string) {
  if (!recordingEnabled()) return;
  const isCustomer = await db.call.findUnique({ where: { telnyxCallControlId: callControlId }, select: { id: true } });
  const isAgent = isCustomer ? null : await db.callLeg.findUnique({ where: { callControlId }, select: { id: true } });
  if (!isCustomer && !isAgent) return;
  try {
    await startTranscription(callControlId);
    if (isCustomer) await startCallRecording(callControlId);
  } catch (e) {
    console.error("Could not start transcription/recording", e);
  }
}

async function onTranscription(p: VoicePayload) {
  const text = p.transcription_data?.transcript?.trim();
  if (!text || !p.transcription_data?.is_final) return;
  const call = await db.call.findUnique({ where: { telnyxCallControlId: p.call_control_id }, select: { id: true } });
  if (call) {
    await db.transcriptSegment.create({ data: { callId: call.id, speaker: "contact", text } });
    return;
  }
  const leg = await db.callLeg.findUnique({ where: { callControlId: p.call_control_id } });
  if (leg) await db.transcriptSegment.create({ data: { callId: leg.callId, speaker: "agent", userId: leg.userId, text } });
}

async function onHangup(callControlId: string, state: ClientState | null) {
  const leg = await db.callLeg.findUnique({ where: { callControlId }, include: { call: true } });
  if (leg) {
    await db.callLeg.update({ where: { id: leg.id }, data: { state: "ended" } });
    const { call } = leg;
    if (leg.state === "answered") {
      // The user hung up (connected, or still waiting on an outbound call)
      await finishCall(call.id);
      if (call.telnyxCallControlId) await hangupQuietly(call.telnyxCallControlId);
    } else if (call.direction === "INBOUND" && call.status === "RINGING" && call.telnyxCallControlId) {
      const stillRinging = await db.callLeg.count({ where: { callId: call.id, state: "ringing" } });
      if (!stillRinging) await sendToVoicemail(call.id, call.telnyxCallControlId);
    } else if (call.direction === "OUTBOUND") {
      // The user's softphone never picked up its own outbound leg
      await finishCall(call.id);
    }
    return;
  }

  // Otherwise this is the customer's leg. An outbound dial can fail before we've stored its id, so fall back to state.
  const call =
    (await db.call.findUnique({ where: { telnyxCallControlId: callControlId } })) ??
    (state?.k === "out-pstn" ? await db.call.findUnique({ where: { id: state.callId } }) : null);
  if (!call) return;
  const legs = await db.callLeg.findMany({ where: { callId: call.id, state: { in: ["ringing", "answered"] } } });
  await Promise.all(legs.map((l) => hangupQuietly(l.callControlId)));
  if (call.status === "RINGING") {
    const missed = call.direction === "INBOUND";
    await db.call.update({ where: { id: call.id }, data: { status: missed ? "MISSED" : "NO_ANSWER", endedAt: new Date() } });
    if (missed) await touchConversation(call.orgId, call.phoneNumberId, call.fromNumber, { unread: true });
  } else {
    await finishCall(call.id);
  }
}

async function finishCall(callId: string) {
  await db.call.updateMany({ where: { id: callId, status: "IN_PROGRESS" }, data: { status: "COMPLETED" } });
  await db.call.updateMany({ where: { id: callId, status: "RINGING", direction: "OUTBOUND" }, data: { status: "NO_ANSWER" } });
  await db.call.updateMany({ where: { id: callId, endedAt: null }, data: { endedAt: new Date() } });
  summarizeCall(callId).catch((e) => console.error("Call summary failed", e));
}

async function onRecordingSaved(p: VoicePayload, state: ClientState | null) {
  const call = await db.call.findUnique({ where: { telnyxCallControlId: p.call_control_id } });
  if (!call) return;
  await db.call.update({
    where: { id: call.id },
    data: {
      ...(state?.k === "vm" ? { status: "VOICEMAIL" as const } : {}),
      recordingId: p.recording_id ?? null,
      recordingUrl: p.recording_urls?.mp3 ?? null,
    },
  });
}
