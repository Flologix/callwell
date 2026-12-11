// End-to-end test of the call state machine against a mock Telnyx API.
// Starts its own dev server on :3124 (separate build dir), replays webhook sequences, and checks
// which Telnyx commands the app sent and what it stored. Needs the demo data (`npm run db:seed-demo`).
// Usage: npm run test:call-flow
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";

const APP = "http://localhost:3124";
const MOCK_PORT = 4010;
const db = new PrismaClient();
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });

// ---------- mock Telnyx ----------
const reqs = [];
let ccSeq = 0;
const mock = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const entry = { method: req.method, path: req.url, body: body ? JSON.parse(body) : null, response: null };
  reqs.push(entry);
  let out = { data: { result: "ok" } };
  if (req.method === "POST" && req.url === "/v2/calls") out = { data: { call_control_id: `cc-${++ccSeq}` } };
  else if (req.url === "/v2/telephony_credentials") out = { data: { id: "cred-x", sip_username: "sip-new" } };
  else if (req.url.endsWith("/token")) {
    res.end("mock-jwt");
    return;
  }
  entry.response = out;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(out));
});
await new Promise((r) => mock.listen(MOCK_PORT, r));

const since = (mark) => reqs.slice(mark);
const dials = (mark) => since(mark).filter((r) => r.method === "POST" && r.path === "/v2/calls");
const action = (mark, cc, name) => since(mark).filter((r) => r.path === `/v2/calls/${cc}/actions/${name}`);
const state = (raw) => (raw ? JSON.parse(Buffer.from(raw, "base64").toString()) : null);
const wh = async (event_type, payload) => {
  const r = await fetch(`${APP}/api/webhooks/telnyx`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { event_type, payload } }),
  });
  if (r.status !== 200) throw new Error(`webhook ${event_type} → ${r.status}`);
};
const callBy = (where) => db.call.findFirst({ where, include: { transcript: { orderBy: { createdAt: "asc" } } } });

// ---------- app under test ----------
const server = spawn("npx", ["next", "dev", "-p", "3124"], {
  env: {
    ...process.env,
    NEXT_DIST_DIR: ".next-test",
    TELNYX_API_BASE: `http://127.0.0.1:${MOCK_PORT}/v2`,
    TELNYX_API_KEY: "test-key",
    TELNYX_PUBLIC_KEY: "",
    TELNYX_ALLOW_UNSIGNED_WEBHOOKS: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc-app",
    TELNYX_CREDENTIAL_CONNECTION_ID: "cred-conn",
    TELNYX_MESSAGING_PROFILE_ID: "msg-profile",
    PUBLIC_URL: APP,
    ANTHROPIC_API_KEY: "",
    CALL_RECORDING: "true",
  },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const testStart = new Date();
const demo = await db.user.findUnique({ where: { email: "demo@example.com" }, include: { memberships: true } });
if (!demo) {
  console.error("Run `npm run db:seed-demo` first.");
  process.exit(1);
}
const orgId = demo.memberships[0].orgId;
const members = await db.membership.findMany({ where: { orgId }, include: { user: true } });
const main = await db.phoneNumber.findFirst({ where: { orgId, label: "Main line" } });

try {
  for (const m of members)
    await db.user.update({ where: { id: m.userId }, data: { sipUsername: `sip-${m.userId}`, telnyxCredentialId: `cred-${m.userId}` } });
  const token = await new SignJWT({ userId: demo.id, orgId })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET));

  for (let i = 0; i < 180; i++) {
    try {
      if ((await fetch(`${APP}/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  // Warm up the webhook route so the first scenario doesn't race compilation
  await fetch(`${APP}/api/webhooks/telnyx`, { method: "POST", body: "{}" });

  // ===== 1. Inbound, answered, transcribed, recorded =====
  let m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-1", direction: "incoming", from: "+15551230001", to: main.e164 });
  let legs = dials(m);
  check("inbound: rings every member's softphone", legs.length === members.length, `${legs.length} dials`);
  check("inbound: legs dialed with caller's number + agent state", legs.every((d) => d.body.from === "+15551230001" && state(d.body.client_state).k === "agent" && d.body.to.startsWith("sip:sip-")));
  const [a, b, c] = legs.map((d) => d.response.data.call_control_id);
  const legA = await db.callLeg.findUnique({ where: { callControlId: a } });

  m = reqs.length;
  await wh("call.answered", { call_control_id: a, client_state: legs[0].body.client_state });
  check("inbound: other legs hung up when one answers", action(m, b, "hangup").length && action(m, c, "hangup").length);
  const answer = action(m, "in-1", "answer")[0];
  check("inbound: caller answered with bridge-to-winner state", answer && state(answer.body.client_state).k === "bridge" && state(answer.body.client_state).to === a);
  let call = await callBy({ telnyxCallControlId: "in-1" });
  check("inbound: status IN_PROGRESS, credited to answering user", call.status === "IN_PROGRESS" && call.userId === legA.userId, call.status);

  m = reqs.length;
  await wh("call.answered", { call_control_id: b, client_state: legs[1].body.client_state });
  check("inbound: late second answer is dropped", action(m, b, "hangup").length === 1 && !action(m, "in-1", "answer").length);

  m = reqs.length;
  await wh("call.answered", { call_control_id: "in-1", client_state: answer.body.client_state });
  const notice = action(m, "in-1", "speak")[0];
  check("inbound: recording notice played before connecting", notice && /recorded/i.test(notice.body.payload) && state(notice.body.client_state).k === "notice");
  check("inbound: not bridged until notice ends", !action(m, "in-1", "bridge").length);
  m = reqs.length;
  await wh("call.speak.ended", { call_control_id: "in-1", client_state: notice.body.client_state });
  const bridge = action(m, "in-1", "bridge")[0];
  check("inbound: bridged to answering softphone after notice", bridge?.body.call_control_id === a);

  m = reqs.length;
  await wh("call.hangup", { call_control_id: b });
  await wh("call.hangup", { call_control_id: c });
  check("inbound: losing legs' hangups don't trigger voicemail", !action(m, "in-1", "answer").length);

  m = reqs.length;
  await wh("call.bridged", { call_control_id: "in-1" });
  await wh("call.bridged", { call_control_id: a });
  const tCaller = action(m, "in-1", "transcription_start")[0];
  const tAgent = action(m, a, "transcription_start")[0];
  check("inbound: each side transcribed separately (inbound track)", tCaller?.body.transcription_tracks === "inbound" && tAgent?.body.transcription_tracks === "inbound");
  check("inbound: call recorded once, dual channel", action(m, "in-1", "record_start")[0]?.body.channels === "dual" && !action(m, a, "record_start").length);

  await wh("call.transcription", { call_control_id: "in-1", transcription_data: { transcript: "Hi, I'd like a quote for a kitchen.", is_final: true } });
  await wh("call.transcription", { call_control_id: a, transcription_data: { transcript: "Sure, happy to help.", is_final: false } });
  await wh("call.transcription", { call_control_id: a, transcription_data: { transcript: "Sure, happy to help with that.", is_final: true } });
  call = await callBy({ telnyxCallControlId: "in-1" });
  check("inbound: final transcripts stored with speakers (interim ignored)", call.transcript.length === 2 && call.transcript[0].speaker === "contact" && call.transcript[1].speaker === "agent" && call.transcript[1].userId === legA.userId, JSON.stringify(call.transcript.map((t) => t.speaker)));

  m = reqs.length;
  await wh("call.hangup", { call_control_id: a });
  call = await callBy({ telnyxCallControlId: "in-1" });
  check("inbound: agent hangup ends caller leg + COMPLETED", action(m, "in-1", "hangup").length && call.status === "COMPLETED" && call.endedAt);
  await wh("call.hangup", { call_control_id: "in-1" });
  await wh("call.recording.saved", { call_control_id: "in-1", recording_id: "rec-1", recording_urls: { mp3: "https://example.com/r.mp3" }, client_state: notice.body.client_state });
  call = await callBy({ telnyxCallControlId: "in-1" });
  check("inbound: call recording saved without turning it into voicemail", call.status === "COMPLETED" && call.recordingId === "rec-1");

  // ===== 2. Inbound, nobody answers → voicemail =====
  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-2", direction: "incoming", from: "+15551230002", to: main.e164 });
  legs = dials(m).map((d) => d.response.data.call_control_id);
  for (const leg of legs.slice(0, -1)) await wh("call.hangup", { call_control_id: leg });
  check("voicemail: not triggered while a leg still rings", !action(m, "in-2", "answer").length);
  await wh("call.hangup", { call_control_id: legs.at(-1) });
  const vmAnswer = action(m, "in-2", "answer")[0];
  check("voicemail: caller answered into voicemail after last leg times out", vmAnswer && state(vmAnswer.body.client_state).k === "vm");
  call = await callBy({ telnyxCallControlId: "in-2" });
  check("voicemail: marked MISSED + unread", call.status === "MISSED");
  m = reqs.length;
  await wh("call.answered", { call_control_id: "in-2", client_state: vmAnswer.body.client_state });
  const greet = action(m, "in-2", "speak")[0];
  await wh("call.speak.ended", { call_control_id: "in-2", client_state: greet.body.client_state });
  const vmRec = action(m, "in-2", "record_start")[0];
  check("voicemail: greeting then beep + recording", greet && vmRec?.body.play_beep === true);
  await wh("call.hangup", { call_control_id: "in-2" });
  await wh("call.recording.saved", { call_control_id: "in-2", recording_id: "rec-2", recording_urls: { mp3: "https://example.com/v.mp3" }, client_state: vmRec.body.client_state });
  call = await callBy({ telnyxCallControlId: "in-2" });
  check("voicemail: saved as VOICEMAIL with recording", call.status === "VOICEMAIL" && call.recordingId === "rec-2", call.status);

  // ===== 3. Inbound, nobody answers, AI assistant configured =====
  await db.phoneNumber.update({ where: { id: main.id }, data: { aiAssistantId: "assistant-123" } });
  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-3", direction: "incoming", from: "+15551230003", to: main.e164 });
  for (const leg of dials(m).map((d) => d.response.data.call_control_id)) await wh("call.hangup", { call_control_id: leg });
  const aiAnswer = action(m, "in-3", "answer")[0];
  check("AI: unanswered call handed to the assistant, not voicemail", aiAnswer && state(aiAnswer.body.client_state).k === "ai");
  await wh("call.answered", { call_control_id: "in-3", client_state: aiAnswer.body.client_state });
  check("AI: ai_assistant_start with the configured assistant", action(m, "in-3", "ai_assistant_start")[0]?.body.assistant?.id === "assistant-123");
  check("AI: status AI_HANDLED", (await callBy({ telnyxCallControlId: "in-3" })).status === "AI_HANDLED");
  await db.phoneNumber.update({ where: { id: main.id }, data: { aiAssistantId: null } });

  // ===== 4. Inbound, caller hangs up while ringing =====
  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-4", direction: "incoming", from: "+15551230004", to: main.e164 });
  legs = dials(m).map((d) => d.response.data.call_control_id);
  await wh("call.hangup", { call_control_id: "in-4" });
  check("caller hangup: all ringing softphones stopped", legs.every((l) => action(m, l, "hangup").length));
  for (const leg of legs) await wh("call.hangup", { call_control_id: leg });
  call = await callBy({ telnyxCallControlId: "in-4" });
  check("caller hangup: MISSED, no voicemail attempt", call.status === "MISSED" && !action(m, "in-4", "answer").length);

  // ===== 5. Outbound, answered =====
  const place = (to) =>
    fetch(`${APP}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `cw_session=${token}` },
      body: JSON.stringify({ phoneNumberId: main.id, to }),
    }).then((r) => r.json().then((j) => ({ status: r.status, ...j })));

  m = reqs.length;
  const out = await place("(555) 123-9999");
  check("outbound: API accepts call", out.status === 200 && out.id, JSON.stringify(out));
  const agentDial = dials(m)[0];
  check("outbound: server rings the user's own softphone first", agentDial?.body.to === `sip:sip-${demo.id}@sip.telnyx.com` && state(agentDial.body.client_state).k === "out-agent");
  check("outbound: softphone leg tagged with call id header", agentDial?.body.custom_headers?.[0]?.value === out.id);
  check("outbound: no PSTN dial before the user's leg is up", dials(m).length === 1);
  const agent = agentDial.response.data.call_control_id;

  m = reqs.length;
  await wh("call.answered", { call_control_id: agent, client_state: agentDial.body.client_state });
  const ring = action(m, agent, "playback_start")[0];
  check("outbound: user hears ringback", ring?.body.audio_url === `${APP}/api/ringback` && ring.body.loop === "infinity");
  const pstnDial = dials(m)[0];
  check("outbound: customer dialed FROM the verified business number", pstnDial?.body.to === "+15551239999" && pstnDial.body.from === main.e164 && state(pstnDial.body.client_state).k === "out-pstn");
  const pstn = pstnDial.response.data.call_control_id;

  m = reqs.length;
  await wh("call.answered", { call_control_id: pstn, client_state: pstnDial.body.client_state });
  call = await callBy({ id: out.id });
  check("outbound: IN_PROGRESS once customer answers", call.status === "IN_PROGRESS" && call.telnyxCallControlId === pstn);
  check("outbound: ringback stopped", action(m, agent, "playback_stop").length === 1);
  const outNotice = action(m, pstn, "speak")[0];
  check("outbound: customer hears recording notice", outNotice && state(outNotice.body.client_state).to === agent);
  m = reqs.length;
  await wh("call.speak.ended", { call_control_id: pstn, client_state: outNotice.body.client_state });
  check("outbound: bridged to the user", action(m, pstn, "bridge")[0]?.body.call_control_id === agent);
  await wh("call.bridged", { call_control_id: pstn });
  await wh("call.bridged", { call_control_id: agent });
  check("outbound: both sides transcribed + recorded", action(m, pstn, "transcription_start").length && action(m, agent, "transcription_start").length && action(m, pstn, "record_start").length);

  const status = await fetch(`${APP}/api/calls/${out.id}`, { headers: { Cookie: `cw_session=${token}` } }).then((r) => r.json());
  check("outbound: softphone status poll sees IN_PROGRESS", status.status === "IN_PROGRESS" && status.answeredAt);
  m = reqs.length;
  await wh("call.hangup", { call_control_id: pstn });
  call = await callBy({ id: out.id });
  check("outbound: customer hangup ends user leg + COMPLETED", action(m, agent, "hangup").length && call.status === "COMPLETED");
  await wh("call.hangup", { call_control_id: agent });

  // ===== 6. Outbound, customer never answers =====
  m = reqs.length;
  const out2 = await place("+15551238888");
  const a2 = dials(m)[0];
  await wh("call.answered", { call_control_id: a2.response.data.call_control_id, client_state: a2.body.client_state });
  const p2 = dials(m)[1];
  await wh("call.hangup", { call_control_id: p2.response.data.call_control_id, client_state: p2.body.client_state });
  call = await callBy({ id: out2.id });
  check("no answer: NO_ANSWER and user leg released", call.status === "NO_ANSWER" && action(m, a2.response.data.call_control_id, "hangup").length);

  // ===== 7. Outbound, user cancels before their own leg connects =====
  m = reqs.length;
  const out3 = await place("+15551237777");
  const a3 = dials(m)[0];
  await wh("call.hangup", { call_control_id: a3.response.data.call_control_id, client_state: a3.body.client_state });
  call = await callBy({ id: out3.id });
  check("cancel: NO_ANSWER, customer never dialed", call.status === "NO_ANSWER" && dials(m).length === 1);

  // ===== 8. PSTN leg fails before its id is stored (race) =====
  m = reqs.length;
  const out4 = await place("+15551236666");
  const a4 = dials(m)[0];
  await wh("call.hangup", { call_control_id: "unknown-pstn", client_state: Buffer.from(JSON.stringify({ k: "out-pstn", callId: out4.id })).toString("base64") });
  call = await callBy({ id: out4.id });
  check("race: early PSTN failure still releases the user", call.status === "NO_ANSWER" && action(m, a4.response.data.call_control_id, "hangup").length);

  // ===== 9. Phone menu: option, extension, timeout, voicemail =====
  const byEmail = Object.fromEntries(members.map((mm) => [mm.user.email, mm.userId]));
  const sam = byEmail["sam@example.com"], priya = byEmail["priya@example.com"];
  const exts = { [demo.id]: "101", [sam]: "102", [priya]: "103" };
  for (const [userId, extension] of Object.entries(exts)) await db.membership.update({ where: { userId_orgId: { userId, orgId } }, data: { extension } });
  await db.phoneNumber.update({ where: { id: main.id }, data: { menuEnabled: true, menuGreeting: null, menuOptions: [{ digit: "1", label: "Sales", userIds: [sam] }] } });

  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-5", direction: "incoming", from: "+15551230005", to: main.e164 });
  const menuAnswer = action(m, "in-5", "answer")[0];
  check("menu: caller answered straight away with menu state", menuAnswer && state(menuAnswer.body.client_state).k === "menu");
  check("menu: nobody rings before the caller chooses", dials(m).length === 0);
  check("menu: call marked as answered-by-us", (await callBy({ telnyxCallControlId: "in-5" })).customerAnswered === true);
  m = reqs.length;
  await wh("call.answered", { call_control_id: "in-5", client_state: menuAnswer.body.client_state });
  const gather = action(m, "in-5", "gather_using_speak")[0];
  check("menu: greeting lists options and invites extensions", /For Sales, press 1/.test(gather?.body.payload ?? "") && /extension/i.test(gather.body.payload) && gather.body.maximum_digits === 4 && gather.body.voice);
  m = reqs.length;
  await wh("call.gather.ended", { call_control_id: "in-5", digits: "1", status: "valid", client_state: gather.body.client_state });
  check("menu: option 1 rings only its people (Sam)", dials(m).length === 1 && dials(m)[0].body.to === `sip:sip-${sam}@sip.telnyx.com`, dials(m).map((d) => d.body.to).join(","));
  check("menu: caller hears ringback while it rings", action(m, "in-5", "playback_start")[0]?.body.audio_url?.endsWith("/api/ringback"));
  const samLeg = dials(m)[0];
  m = reqs.length;
  await wh("call.answered", { call_control_id: samLeg.response.data.call_control_id, client_state: samLeg.body.client_state });
  check("menu: answered → ringback stops, notice plays, no second answer", action(m, "in-5", "playback_stop").length === 1 && action(m, "in-5", "speak").length === 1 && !action(m, "in-5", "answer").length);
  await wh("call.hangup", { call_control_id: "in-5" });

  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-6", direction: "incoming", from: "+15551230006", to: main.e164 });
  await wh("call.gather.ended", { call_control_id: "in-6", digits: "103", status: "valid", client_state: action(m, "in-6", "answer")[0].body.client_state });
  check("menu: dialing extension 103 rings Priya only", dials(m).length === 1 && dials(m)[0].body.to === `sip:sip-${priya}@sip.telnyx.com`);
  check("menu: extension shown in the caller label", /ext 103/.test(dials(m)[0]?.body.from_display_name ?? ""));
  await wh("call.hangup", { call_control_id: "in-6" });

  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-7", direction: "incoming", from: "+15551230007", to: main.e164 });
  await wh("call.gather.ended", { call_control_id: "in-7", digits: "", status: "timeout", client_state: action(m, "in-7", "answer")[0].body.client_state });
  check("menu: pressing nothing rings the usual group (everyone)", dials(m).length === members.length, `${dials(m).length} dials`);
  await wh("call.hangup", { call_control_id: "in-7" });

  m = reqs.length;
  await wh("call.initiated", { call_control_id: "in-8", direction: "incoming", from: "+15551230008", to: main.e164 });
  await wh("call.gather.ended", { call_control_id: "in-8", digits: "1", status: "valid", client_state: action(m, "in-8", "answer")[0].body.client_state });
  const n0 = reqs.length;
  await wh("call.hangup", { call_control_id: dials(m)[0].response.data.call_control_id, client_state: dials(m)[0].body.client_state });
  const vmSpeak = action(n0, "in-8", "speak")[0];
  check("menu: no answer → voicemail greeting without re-answering", vmSpeak && state(vmSpeak.body.client_state).k === "vm" && !action(n0, "in-8", "answer").length);
  check("menu: missed call recorded", (await callBy({ telnyxCallControlId: "in-8" })).status === "MISSED");
  await wh("call.hangup", { call_control_id: "in-8" });
  await db.phoneNumber.update({ where: { id: main.id }, data: { menuEnabled: false, menuOptions: null } });

  // ===== 10. Teammate call by extension =====
  m = reqs.length;
  const internal = await place("103");
  check("internal: dialing an extension starts an internal call", internal.status === 200 && internal.internal === true, JSON.stringify(internal));
  const callerDial = dials(m)[0];
  check("internal: caller's own softphone rung first", callerDial?.body.to === `sip:sip-${demo.id}@sip.telnyx.com` && state(callerDial.body.client_state).k === "out-agent");
  const callerLeg = callerDial.response.data.call_control_id;
  m = reqs.length;
  await wh("call.answered", { call_control_id: callerLeg, client_state: callerDial.body.client_state });
  const calleeDial = dials(m)[0];
  check("internal: teammate's softphone rung (never the phone network)", dials(m).length === 1 && calleeDial.body.to === `sip:sip-${priya}@sip.telnyx.com` && state(calleeDial.body.client_state).k === "int-callee");
  check("internal: callee sees who's calling with extension", /ext 101/.test(calleeDial.body.from_display_name));
  check("internal: caller hears ringback", action(m, callerLeg, "playback_start").length === 1);
  const calleeLeg = calleeDial.response.data.call_control_id;
  m = reqs.length;
  await wh("call.answered", { call_control_id: calleeLeg, client_state: calleeDial.body.client_state });
  check("internal: answered → ringback stops and browsers are bridged", action(m, callerLeg, "playback_stop").length === 1 && action(m, calleeLeg, "bridge")[0]?.body.call_control_id === callerLeg);
  check("internal: status IN_PROGRESS", (await callBy({ id: internal.id })).status === "IN_PROGRESS");
  m = reqs.length;
  await wh("call.bridged", { call_control_id: callerLeg });
  await wh("call.bridged", { call_control_id: calleeLeg });
  check("internal: teammate calls aren't recorded or transcribed", !since(m).some((r) => /transcription_start|record_start/.test(r.path)));
  await wh("call.hangup", { call_control_id: calleeLeg });
  check("internal: one side hanging up ends both + COMPLETED", action(m, callerLeg, "hangup").length === 1 && (await callBy({ id: internal.id })).status === "COMPLETED");
  await wh("call.hangup", { call_control_id: callerLeg });

  const unknownExt = await place("999");
  check("internal: unknown extension rejected", unknownExt.status === 400 && /999/.test(unknownExt.error));
  const ownExt = await place("101");
  check("internal: calling your own extension rejected", ownExt.status === 400);

  // ===== misc =====
  const badNames = reqs.filter((r) => r.path === "/v2/calls" && r.body?.from_display_name !== undefined && !/^[A-Za-z0-9 \-_~!.+]{1,128}$/.test(r.body.from_display_name));
  check("every dial uses a from_display_name Telnyx accepts", !badNames.length, badNames.map((r) => r.body.from_display_name).join(" | "));
  const rb = await fetch(`${APP}/api/ringback`);
  check("ringback tone served to Telnyx without auth", rb.status === 200 && rb.headers.get("content-type") === "audio/wav");
} catch (e) {
  check("test run completed", false, e.stack);
  console.error(serverLog.slice(-3000));
} finally {
  await db.call.deleteMany({ where: { orgId, startedAt: { gte: testStart } } });
  await db.conversation.deleteMany({ where: { orgId, contactPhone: { startsWith: "+1555123" } } });
  for (const mem of members) await db.user.update({ where: { id: mem.userId }, data: { sipUsername: null, telnyxCredentialId: null } });
  await db.phoneNumber.update({ where: { id: main.id }, data: { aiAssistantId: null, menuEnabled: false, menuOptions: null } });
  await db.membership.updateMany({ where: { orgId }, data: { extension: null } });
  await db.$disconnect();
  try {
    process.kill(-server.pid);
  } catch {}
  mock.close();
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${!r.ok && r.detail ? `  — ${r.detail}` : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
