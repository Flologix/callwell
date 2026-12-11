// Creates the Telnyx resources Callwell needs and prints the env vars to paste into .env.
// Usage: set TELNYX_API_KEY and PUBLIC_URL in .env, then `npm run telnyx:setup`.
import { randomBytes } from "node:crypto";

const { TELNYX_API_KEY, PUBLIC_URL } = process.env;
if (!TELNYX_API_KEY || !PUBLIC_URL) {
  console.error("Set TELNYX_API_KEY and PUBLIC_URL in .env first.");
  process.exit(1);
}
const webhookUrl = `${PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/telnyx`;

async function telnyx(path, body, { method = "POST", allowFail = false } = {}) {
  const res = await fetch(`https://api.telnyx.com/v2${path}`, {
    method,
    headers: { Authorization: `Bearer ${TELNYX_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok && allowFail) return null;
  if (!res.ok) {
    console.error(`POST ${path} failed (${res.status}):`, JSON.stringify(json.errors ?? json, null, 2));
    process.exit(1);
  }
  return json.data;
}

const suffix = randomBytes(3).toString("hex");

console.log("Creating outbound voice profile…");
// Toll-fraud guardrails: only US/Canada destinations, and a hard daily spend cap
const guardrails = {
  whitelisted_destinations: ["US", "CA"],
  daily_spend_limit_enabled: true,
  daily_spend_limit: process.env.TELNYX_DAILY_SPEND_LIMIT ?? "25.00",
};
let ovp = await telnyx("/outbound_voice_profiles", { name: `callwell-${suffix}`, ...guardrails }, { allowFail: true });
if (!ovp) {
  // Trial/starter accounts allow a single outbound voice profile: reuse it with the same guardrails
  const res = await fetch("https://api.telnyx.com/v2/outbound_voice_profiles", { headers: { Authorization: `Bearer ${TELNYX_API_KEY}` } });
  const existing = (await res.json()).data?.[0];
  if (!existing) {
    console.error("Could not create or find an outbound voice profile.");
    process.exit(1);
  }
  console.log(`  Reusing existing profile "${existing.name}" (your account allows only one).`);
  ovp = await telnyx(`/outbound_voice_profiles/${existing.id}`, guardrails, { method: "PATCH" });
}

console.log("Creating Call Control application (inbound routing + voicemail)…");
const app = await telnyx("/call_control_applications", {
  application_name: `callwell-${suffix}`,
  webhook_event_url: webhookUrl,
  webhook_api_version: "2",
  outbound: { outbound_voice_profile_id: ovp.id },
});

console.log("Creating credential connection (browser softphones)…");
const creds = await telnyx("/credential_connections", {
  connection_name: `callwell-webrtc-${suffix}`,
  user_name: `callwell${suffix}`,
  password: randomBytes(16).toString("hex"),
  // Lets the Call Control app ring softphones at sip:<user>@sip.telnyx.com
  sip_uri_calling_preference: "internal",
  // Deliberately NO outbound voice profile: browsers can only receive calls. Every outbound call
  // is placed by the server through Call Control, so caller ID and recording are enforced there.
});

console.log("Creating messaging profile…");
const messaging = await telnyx("/messaging_profiles", {
  name: `callwell-${suffix}`,
  webhook_url: webhookUrl,
  webhook_api_version: "2",
  whitelisted_destinations: ["US", "CA"],
});

console.log(`
Done. Add these to .env:

TELNYX_CALL_CONTROL_APP_ID="${app.id}"
TELNYX_CREDENTIAL_CONNECTION_ID="${creds.id}"
TELNYX_MESSAGING_PROFILE_ID="${messaging.id}"

Webhooks point at ${webhookUrl}
(If your tunnel URL changes, update it on the Call Control app and messaging profile in the portal.)
`);
