import "server-only";
import { createPublicKey, verify } from "node:crypto";
import type { User } from "@prisma/client";
import { db } from "./db";
import { countryForAreaCode } from "./area-codes";

// Overridable so the call-flow test can point at a local mock
const BASE = process.env.TELNYX_API_BASE ?? "https://api.telnyx.com/v2";

export class TelnyxError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`Telnyx API ${status}: ${describe(body)}`);
  }
}

function describe(body: unknown) {
  const errors = (body as { errors?: { title?: string; detail?: string }[] })?.errors;
  if (errors?.length) return errors.map((e) => e.detail ?? e.title).join("; ");
  return typeof body === "string" ? body : JSON.stringify(body);
}

function env(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function telnyx<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; raw?: boolean } = {},
): Promise<T> {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: {
      Authorization: `Bearer ${env("TELNYX_API_KEY")}`,
      "Content-Type": "application/json",
      Accept: opts.raw ? "*/*" : "application/json",
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) {
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {}
    throw new TelnyxError(res.status, body);
  }
  if (opts.raw) return text as T;
  return text ? JSON.parse(text) : (undefined as T);
}

// ---------- Call Control ----------

/** State we attach to call legs; Telnyx echoes it back on every webhook for that leg. */
export type ClientState =
  | { k: "agent"; callId: string } // softphone leg we dialed for an inbound call
  | { k: "out-agent"; callId: string } // softphone leg we dialed to start an outbound call
  | { k: "out-pstn"; callId: string } // customer leg of an outbound call
  | { k: "bridge"; callId: string; to: string } // customer leg answered; connect it to softphone leg `to`
  | { k: "notice"; callId: string; to: string } // recording notice playing; bridge to `to` when it ends
  | { k: "vm"; callId: string } // customer leg sent to voicemail
  | { k: "ai"; callId: string; assistantId: string } // customer leg handed to a Telnyx AI Assistant
  | { k: "menu"; callId: string } // customer leg answered to hear the phone menu
  | { k: "int-callee"; callId: string }; // teammate's softphone leg for an internal (extension) call

export const encodeState = (s: ClientState) => Buffer.from(JSON.stringify(s)).toString("base64");

export function decodeState(raw?: string | null): ClientState | null {
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export function callAction(callControlId: string, action: string, body: Record<string, unknown> = {}) {
  return telnyx(`/calls/${encodeURIComponent(callControlId)}/actions/${action}`, { body });
}

/** Hang up, ignoring "call already ended" errors. */
export async function hangupQuietly(callControlId: string) {
  try {
    await callAction(callControlId, "hangup");
  } catch (e) {
    if (!(e instanceof TelnyxError) || e.status >= 500) console.error("hangup failed", e);
  }
}

/** Telnyx only accepts letters, digits, spaces and -_~!.+ in from_display_name (max 128). */
export function toDisplayName(text: string) {
  return (
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9 \-_~!.+]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 128) || "Callwell"
  );
}

export async function dialSoftphone(opts: {
  sipUsername: string;
  from: string;
  fromDisplayName: string;
  state: ClientState;
  timeoutSecs?: number;
}): Promise<string> {
  const { data } = await telnyx("/calls", {
    body: {
      connection_id: env("TELNYX_CALL_CONTROL_APP_ID"),
      to: `sip:${opts.sipUsername}@sip.telnyx.com`,
      from: opts.from,
      from_display_name: toDisplayName(opts.fromDisplayName),
      timeout_secs: opts.timeoutSecs ?? Number(process.env.RING_TIMEOUT_SECS ?? 25),
      client_state: encodeState(opts.state),
      // Lets the browser recognise the leg for its own outbound call and auto-answer it
      custom_headers: [{ name: "X-Callwell-Call-Id", value: opts.state.callId }],
    },
  });
  return data.call_control_id;
}

/** Dial a customer on the PSTN. Caller ID is always a number the server has verified the user may use. */
export async function dialPstn(opts: { to: string; from: string; state: ClientState }): Promise<string> {
  const { data } = await telnyx("/calls", {
    body: {
      connection_id: env("TELNYX_CALL_CONTROL_APP_ID"),
      to: opts.to,
      from: opts.from,
      timeout_secs: 45,
      client_state: encodeState(opts.state),
    },
  });
  return data.call_control_id;
}

/**
 * Live transcription of what this leg's party says ("inbound" = the audio coming from this leg), so each
 * side is transcribed separately and we always know who spoke. Only final results are sent.
 */
export async function startTranscription(callControlId: string) {
  const res = await callAction(callControlId, "transcription_start", {
    transcription_engine: "Google",
    transcription_engine_config: { transcription_engine: "Google", language: "en", model: "phone_call", interim_results: false },
    transcription_tracks: "inbound",
  });
  console.log(`[telnyx] transcription_start cc=${callControlId.slice(-8)} → ${JSON.stringify(res?.data ?? res)}`);
  return res;
}

/** Record both sides of a bridged call, one per stereo channel. */
export function startCallRecording(callControlId: string) {
  return callAction(callControlId, "record_start", { format: "mp3", channels: "dual" });
}

export const ringbackUrl = () => `${env("PUBLIC_URL").replace(/\/$/, "")}/api/ringback`;

export async function recordingDownloadUrl(recordingId: string): Promise<string | null> {
  const { data } = await telnyx(`/recordings/${encodeURIComponent(recordingId)}`);
  return data?.download_urls?.mp3 ?? null;
}

// ---------- WebRTC credentials ----------

/** Make sure the user has a Telnyx telephony credential so their browser can register. */
export async function ensureCredential(user: User) {
  if (user.telnyxCredentialId && user.sipUsername) return user;
  const { data } = await telnyx("/telephony_credentials", {
    body: { connection_id: env("TELNYX_CREDENTIAL_CONNECTION_ID"), name: `callwell-${user.id}` },
  });
  return db.user.update({
    where: { id: user.id },
    data: { telnyxCredentialId: data.id, sipUsername: data.sip_username },
  });
}

export function createLoginToken(credentialId: string) {
  return telnyx<string>(`/telephony_credentials/${encodeURIComponent(credentialId)}/token`, {
    method: "POST",
    raw: true,
  });
}

// ---------- Messaging ----------

export async function sendSms(from: string, to: string, text: string): Promise<{ id: string }> {
  const { data } = await telnyx("/messages", {
    body: { from, to, text, messaging_profile_id: process.env.TELNYX_MESSAGING_PROFILE_ID || undefined },
  });
  return { id: data.id };
}

// ---------- Numbers ----------

/** Point a number already on the Telnyx account at our Call Control app and messaging profile. */
export async function claimNumber(e164: string): Promise<string> {
  const { data } = await telnyx(`/phone_numbers?filter[phone_number]=${encodeURIComponent(e164)}`);
  const number = data?.[0];
  if (!number) throw new Error(`${e164} is not on this Telnyx account`);
  await telnyx(`/phone_numbers/${number.id}`, {
    method: "PATCH",
    body: { connection_id: env("TELNYX_CALL_CONTROL_APP_ID") },
  });
  await telnyx(`/phone_numbers/${number.id}/messaging`, {
    method: "PATCH",
    body: { messaging_profile_id: env("TELNYX_MESSAGING_PROFILE_ID") },
  });
  return number.id;
}

export async function searchNumbers(areaCode: string) {
  const q = new URLSearchParams({
    "filter[country_code]": countryForAreaCode(areaCode),
    "filter[national_destination_code]": areaCode,
    "filter[limit]": "10",
  });
  q.append("filter[features][]", "voice");
  q.append("filter[features][]", "sms");
  const { data } = await telnyx(`/available_phone_numbers?${q}`);
  return (data ?? []).map((n: Record<string, any>) => ({
    phoneNumber: n.phone_number as string,
    region: (n.region_information ?? []).map((r: { region_name: string }) => r.region_name).join(", "),
    monthlyCost: n.cost_information?.monthly_cost as string | undefined,
  }));
}

export async function orderNumber(e164: string) {
  const { data } = await telnyx("/number_orders", {
    body: {
      phone_numbers: [{ phone_number: e164 }],
      connection_id: env("TELNYX_CALL_CONTROL_APP_ID"),
      messaging_profile_id: env("TELNYX_MESSAGING_PROFILE_ID"),
    },
  });
  return data;
}

// ---------- Webhooks ----------

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Verify Telnyx's ed25519 webhook signature. Fails closed: without TELNYX_PUBLIC_KEY every webhook
 * is rejected, unless TELNYX_ALLOW_UNSIGNED_WEBHOOKS=true outside production (local testing only).
 */
export function verifyWebhook(rawBody: string, signature: string | null, timestamp: string | null) {
  const publicKey = process.env.TELNYX_PUBLIC_KEY;
  if (!publicKey) {
    const allowUnsigned = process.env.TELNYX_ALLOW_UNSIGNED_WEBHOOKS === "true" && process.env.NODE_ENV !== "production";
    console.warn(`TELNYX_PUBLIC_KEY not set — ${allowUnsigned ? "accepting UNSIGNED" : "rejecting"} webhook`);
    return allowUnsigned;
  }
  if (!signature || !timestamp) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKey, "base64")]),
      format: "der",
      type: "spki",
    });
    return verify(null, Buffer.from(`${timestamp}|${rawBody}`), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
