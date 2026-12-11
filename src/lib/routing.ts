import "server-only";
import type { Call, PhoneNumber } from "@prisma/client";
import { db } from "./db";
import { formatPhone, toE164 } from "./phone";
import { touchConversation } from "./conversations";
import { summarizeCall } from "./summarize";
import { parseMenuOptions } from "./extensions";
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
 *           with a phone menu: answer ──▶ "press 1 for sales, or dial an extension" ──▶ ringback while that
 *           option's people (or that teammate) ring ──▶ first to answer is connected
 *
 * Outbound: user clicks Call ──▶ server dials the user's softphone (browser auto-answers, hears ringback)
 *           ──▶ server dials the customer from a verified business number ──▶ answered ──▶ notice ──▶ bridge
 *
 * Internal:  user dials a teammate's extension ──▶ server rings the user's softphone (auto-answers) ──▶ rings the
 *           teammate's softphone ──▶ bridged browser to browser (no phone network, no recording)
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
  digits?: string;
  status?: string;
};

const recordingEnabled = () => process.env.CALL_RECORDING !== "false";
const notice = () => process.env.CALL_RECORDING_NOTICE ?? "This call may be recorded and transcribed.";
const voicemailGreeting = () => process.env.VOICEMAIL_GREETING || "Please leave a message after the tone.";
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
      else if (state?.k === "vm") await speak(p.call_control_id, voicemailGreeting(), state);
      else if (state?.k === "menu") await playMenu(p.call_control_id, state.callId);
      else if (state?.k === "int-callee") await onTeammateAnswered(p.call_control_id, state.callId);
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
    case "call.gather.ended":
      if (state?.k === "menu") await onMenuChoice(p.call_control_id, state.callId, p.digits ?? "", p.status ?? "");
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

  if (number.menuEnabled) {
    await db.call.update({ where: { id: call.id }, data: { customerAnswered: true } });
    await callAction(p.call_control_id, "answer", { client_state: encodeState({ k: "menu", callId: call.id }) });
    return;
  }
  const rung = await ringSoftphones(call, number, await defaultRingGroup(number), from);
  if (!rung) await sendToVoicemail(call.id, p.call_control_id);
}

/** Who a number rings by default: its assigned people, or the whole workspace if nobody is assigned. */
async function defaultRingGroup(number: PhoneNumber) {
  const assigned = await db.numberAssignment.findMany({ where: { phoneNumberId: number.id } });
  if (assigned.length) return assigned.map((a) => a.userId);
  return (await db.membership.findMany({ where: { orgId: number.orgId } })).map((m) => m.userId);
}

/** Ring these workspace members' softphones for an inbound call. Returns how many started ringing. */
async function ringSoftphones(call: Call, number: PhoneNumber, userIds: string[], from: string, via?: string) {
  const users = await db.user.findMany({
    where: { id: { in: userIds }, sipUsername: { not: null }, memberships: { some: { orgId: call.orgId } } },
  });
  const contact = await db.contact.findUnique({ where: { orgId_phone: { orgId: call.orgId, phone: from } } });
  const displayName = `${contact?.name ?? from} - ${number.label}${via ? ` ${via}` : ""}`;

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
  return results.filter((r) => r.status === "fulfilled").length;
}

// ---------- phone menu ----------

async function playMenu(callControlId: string, callId: string) {
  const call = await db.call.findUnique({ where: { id: callId }, include: { phoneNumber: true } });
  if (!call) return;
  const options = parseMenuOptions(call.phoneNumber.menuOptions) ?? [];
  const greeting =
    call.phoneNumber.menuGreeting?.trim() ||
    ["Thanks for calling.", ...options.map((o) => `For ${o.label}, press ${o.digit}.`), "Or dial an extension at any time."].join(" ");
  await callAction(callControlId, "gather_using_speak", {
    payload: greeting,
    voice: "female",
    language: "en-US",
    minimum_digits: 1,
    maximum_digits: 4,
    maximum_tries: 2,
    timeout_millis: 6000,
    inter_digit_timeout_millis: 2500,
    valid_digits: "0123456789",
    terminating_digit: "#",
    client_state: encodeState({ k: "menu", callId }),
  });
}

/** The caller pressed something (or nothing): ring that option's people, that extension, or the default group. */
async function onMenuChoice(callControlId: string, callId: string, digits: string, status: string) {
  if (status === "call_hangup" || status === "cancelled") return;
  const call = await db.call.findUnique({ where: { id: callId }, include: { phoneNumber: true } });
  if (!call || call.status !== "RINGING") return;

  const options = parseMenuOptions(call.phoneNumber.menuOptions) ?? [];
  const option = digits ? options.find((o) => o.digit === digits) : undefined;
  const member = !option && digits ? await db.membership.findFirst({ where: { orgId: call.orgId, extension: digits } }) : null;
  let userIds: string[];
  let via: string | undefined;
  if (option) {
    userIds = option.userIds.length ? option.userIds : await defaultRingGroup(call.phoneNumber);
    via = option.label;
  } else if (member) {
    userIds = [member.userId];
    via = `ext ${digits}`;
  } else {
    userIds = await defaultRingGroup(call.phoneNumber);
  }

  try {
    await callAction(callControlId, "playback_start", { audio_url: ringbackUrl(), loop: "infinity" });
  } catch (e) {
    console.warn("Ringback failed (is PUBLIC_URL reachable?)", e);
  }
  const rung = await ringSoftphones(call, call.phoneNumber, userIds, call.fromNumber, via);
  if (!rung) await sendToVoicemail(callId, callControlId);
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

  if (leg.call.customerAnswered) {
    // Phone menu: the caller is already up and hearing ringback
    await callAction(leg.call.telnyxCallControlId, "playback_stop").catch(() => {});
    await connect(leg.call.telnyxCallControlId, callId, legCallControlId);
    return;
  }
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
  if (call.customerAnswered) {
    // Already answered for the phone menu: go straight to the assistant or the voicemail greeting
    await callAction(inboundCallControlId, "playback_stop").catch(() => {});
    try {
      if (assistantId) await callAction(inboundCallControlId, "ai_assistant_start", { assistant: { id: assistantId } });
      else await speak(inboundCallControlId, voicemailGreeting(), { k: "vm", callId });
    } catch (e) {
      console.warn("Could not start voicemail/AI (caller probably hung up)", e);
    }
    return;
  }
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

/** Internal call step 1: ring the caller's own softphone (auto-answers), like an outbound call. */
export async function startInternalCall(opts: {
  orgId: string;
  userId: string;
  sipUsername: string;
  number: PhoneNumber;
  callee: { userId: string; name: string; extension: string };
}) {
  const call = await db.call.create({
    data: {
      orgId: opts.orgId,
      phoneNumberId: opts.number.id,
      direction: "OUTBOUND",
      fromNumber: opts.number.e164,
      toNumber: `ext ${opts.callee.extension}`,
      status: "RINGING",
      userId: opts.userId,
      internal: true,
      toUserId: opts.callee.userId,
    },
  });
  try {
    const callControlId = await dialSoftphone({
      sipUsername: opts.sipUsername,
      from: opts.number.e164,
      fromDisplayName: `Calling ${opts.callee.name} ext ${opts.callee.extension}`,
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

/** Internal call step 3: the teammate picked up. Stop the caller's ringback and bridge the two browsers. */
async function onTeammateAnswered(calleeCallControlId: string, callId: string) {
  const caller = await db.callLeg.findFirst({ where: { callId, state: "answered" } });
  const won = await db.call.updateMany({ where: { id: callId, status: "RINGING" }, data: { status: "IN_PROGRESS", answeredAt: new Date() } });
  if (!won.count || !caller) {
    await hangupQuietly(calleeCallControlId);
    return;
  }
  await db.callLeg.updateMany({ where: { callControlId: calleeCallControlId }, data: { state: "answered" } });
  await callAction(caller.callControlId, "playback_stop").catch(() => {});
  await callAction(calleeCallControlId, "bridge", { call_control_id: caller.callControlId });
}

/** Step 2: the user's softphone is up. Play ringback to them and dial the customer (or the teammate). */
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
  if (call.internal) {
    try {
      const [callee, caller] = await Promise.all([
        db.user.findUniqueOrThrow({ where: { id: call.toUserId! } }),
        db.membership.findUniqueOrThrow({ where: { userId_orgId: { userId: call.userId!, orgId: call.orgId } }, include: { user: true } }),
      ]);
      if (!callee.sipUsername) throw new Error("Teammate's softphone isn't set up");
      const leg = await dialSoftphone({
        sipUsername: callee.sipUsername,
        from: call.fromNumber,
        fromDisplayName: `${caller.user.name}${caller.extension ? ` ext ${caller.extension}` : ""}`,
        state: { k: "int-callee", callId },
      });
      await db.callLeg.create({ data: { callId, userId: callee.id, callControlId: leg } });
    } catch (e) {
      console.error("Internal call failed", e);
      await db.call.update({ where: { id: callId }, data: { status: "NO_ANSWER", endedAt: new Date() } });
      await hangupQuietly(agentCallControlId);
    }
    return;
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
  const isAgent = isCustomer
    ? null
    : await db.callLeg.findUnique({ where: { callControlId }, select: { id: true, call: { select: { internal: true } } } });
  if (!isCustomer && !isAgent) return;
  if (isAgent?.call.internal) return; // teammate calls aren't recorded or transcribed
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
    if (call.internal) {
      // Either side of a teammate call hanging up ends it for both
      const others = await db.callLeg.findMany({ where: { callId: call.id, state: { in: ["ringing", "answered"] } } });
      await Promise.all(others.map((o) => hangupQuietly(o.callControlId)));
      await finishCall(call.id);
      return;
    }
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
