#!/usr/bin/env node
// Callwell MCP server: lets an AI agent (Claude Code, Cursor, etc.) set up and administer a Callwell install.
// It ships the setup playbook as an MCP prompt + server instructions, and exposes admin tools that talk to
// the Callwell database and the Telnyx API directly.
//
// Run from the repo root (see .mcp.json):  node --env-file-if-exists=.env mcp/server.mjs
// In production with Docker:               docker compose -f docker-compose.prod.yml exec -T app node mcp/server.mjs
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const ENV_PATH = fileURLToPath(new URL("../.env", import.meta.url));
const PLAYBOOK_PATH = fileURLToPath(new URL("../docs/agent-setup.md", import.meta.url));
const TELNYX = process.env.TELNYX_API_BASE ?? "https://api.telnyx.com/v2";
const db = new PrismaClient();

// ---------- helpers ----------

const text = (s) => ({ content: [{ type: "text", text: s }] });
const fail = (s) => ({ content: [{ type: "text", text: s }], isError: true });
const json = (o) => text(JSON.stringify(o, null, 2));

function toE164(input) {
  const s = String(input ?? "").trim();
  const d = s.replace(/\D/g, "");
  if (s.startsWith("+")) return d.length >= 8 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return null;
}

async function telnyx(path, { method, body } = {}) {
  if (!process.env.TELNYX_API_KEY) throw new Error("TELNYX_API_KEY is not set in .env");
  const res = await fetch(TELNYX + path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = out.errors?.map((e) => e.detail ?? e.title).join("; ") ?? res.statusText;
    throw new Error(`Telnyx ${method ?? (body ? "POST" : "GET")} ${path} failed (${res.status}): ${detail}`);
  }
  return out.data;
}

/** Set KEY="value" in .env (replacing an existing line) and in this process. */
function writeEnv(values) {
  let src = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
  for (const [k, v] of Object.entries(values)) {
    const line = `${k}="${v}"`;
    const re = new RegExp(`^${k}=.*$`, "m");
    src = re.test(src) ? src.replace(re, line) : `${src.trimEnd()}\n${line}\n`;
    process.env[k] = v;
  }
  writeFileSync(ENV_PATH, src);
}

async function findWorkspace(ref) {
  const org =
    (await db.organization.findUnique({ where: { id: ref } }).catch(() => null)) ??
    (await db.organization.findFirst({ where: { name: { equals: ref, mode: "insensitive" } } }));
  if (!org) throw new Error(`No workspace with id or name "${ref}". Use list_workspaces.`);
  return org;
}

const newPassword = () => randomBytes(12).toString("base64url");

/** Same rule as the app: every member gets the next free extension from 101. */
async function ensureExtensions(orgId) {
  const members = await db.membership.findMany({ where: { orgId }, orderBy: { createdAt: "asc" } });
  const taken = new Set(members.map((m) => m.extension).filter(Boolean));
  let next = 101;
  for (const m of members) {
    if (m.extension) continue;
    while (taken.has(String(next))) next++;
    await db.membership.update({ where: { id: m.id }, data: { extension: String(next) } });
    taken.add(String(next));
  }
}

// North American area codes that belong to Canada; everything else in +1 is treated as US
const CANADA = new Set("204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942".split(" "));

/** Re-read .env so keys the user adds mid-session are picked up without restarting the server. */
function refreshEnv() {
  if (!existsSync(ENV_PATH)) return;
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) process.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
  }
}


// ---------- server ----------

const server = new McpServer(
  { name: "callwell", version: "1.0.0" },
  {
    instructions: [
      "Callwell is a self-hosted team business phone (calls, texts, voicemail, transcripts, AI summaries) on Telnyx.",
      "To set it up for a company, first get the `setup_callwell` prompt (or read docs/agent-setup.md) and follow it.",
      "Always start with `setup_status`. Never buy phone numbers or overwrite existing Telnyx config without the user's explicit yes.",
      "Never repeat API keys or secrets back in chat.",
    ].join(" "),
  },
);

// Every tool sees the current .env
const registerTool = server.registerTool.bind(server);
server.registerTool = (name, config, cb) => registerTool(name, config, (...args) => (refreshEnv(), cb(...args)));

server.registerPrompt(
  "setup_callwell",
  {
    title: "Set up Callwell for a company",
    description: "Step-by-step playbook an agent follows to take a company from zero to a working Callwell phone system.",
    argsSchema: { company: z.string().optional().describe("Company name, if known") },
  },
  ({ company }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `${company ? `Set up Callwell for ${company}.\n\n` : ""}${readFileSync(PLAYBOOK_PATH, "utf8")}`,
        },
      },
    ],
  }),
);

server.registerTool(
  "setup_status",
  {
    title: "Check setup status",
    description:
      "Checks every piece of a Callwell install (env vars, database, Telnyx credentials and resources, webhook URLs, public reachability, workspaces) and returns what's done and the next steps. Call this first and after each setup step.",
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const checks = [];
    const next = [];
    const ok = (name, detail = "") => checks.push(`✅ ${name}${detail ? ` — ${detail}` : ""}`);
    const bad = (name, detail, step) => {
      checks.push(`❌ ${name} — ${detail}`);
      if (step) next.push(step);
    };
    const warn = (name, detail) => checks.push(`⚠️ ${name} — ${detail}`);
    const env = process.env;

    // Secrets & URLs
    if ((env.SESSION_SECRET ?? "").length >= 32) ok("SESSION_SECRET");
    else bad("SESSION_SECRET", "missing or shorter than 32 characters", "Generate one: `openssl rand -base64 32` → SESSION_SECRET in .env");
    if (/^https:\/\//.test(env.PUBLIC_URL ?? "")) ok("PUBLIC_URL", env.PUBLIC_URL);
    else bad("PUBLIC_URL", "must be the app's public https:// URL", "Set PUBLIC_URL to your domain or tunnel URL (https)");

    // Database
    try {
      const [orgs, users, numbers] = await Promise.all([db.organization.count(), db.user.count(), db.phoneNumber.count()]);
      ok("Database", `${orgs} workspace(s), ${users} user(s), ${numbers} number(s)`);
      if (!orgs) next.push("Create the company workspace with `create_workspace`");
      else if (!numbers) next.push("Add a phone number: `search_numbers` + `add_number` (or port an existing one)");
    } catch (e) {
      bad("Database", e.message.split("\n")[0], "Start Postgres and run `npm run db:push` (or start the Docker stack)");
    }

    // Telnyx
    if (!env.TELNYX_API_KEY) bad("TELNYX_API_KEY", "not set", "Ask the user to create a Telnyx API key and add TELNYX_API_KEY to .env");
    else {
      try {
        const bal = await telnyx("/balance");
        ok("Telnyx API key", `balance ${bal.balance} ${bal.currency}`);
        if (Number(bal.balance) < 5) warn("Telnyx balance", "low — add credit before going live");
      } catch (e) {
        bad("Telnyx API key", e.message, "Check TELNYX_API_KEY");
      }
    }
    if (env.TELNYX_PUBLIC_KEY) ok("TELNYX_PUBLIC_KEY (webhook signatures)");
    else bad("TELNYX_PUBLIC_KEY", "not set — every webhook will be rejected", "Copy the Public Key from Telnyx (Keys & Credentials) into TELNYX_PUBLIC_KEY");

    const webhook = env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/telnyx` : null;
    const ids = ["TELNYX_CALL_CONTROL_APP_ID", "TELNYX_CREDENTIAL_CONNECTION_ID", "TELNYX_MESSAGING_PROFILE_ID"];
    if (ids.some((k) => !env[k])) {
      bad("Telnyx resources", `missing ${ids.filter((k) => !env[k]).join(", ")}`, "Run `provision_telnyx` (needs TELNYX_API_KEY + PUBLIC_URL)");
    } else if (env.TELNYX_API_KEY) {
      try {
        const app = await telnyx(`/call_control_applications/${env.TELNYX_CALL_CONTROL_APP_ID}`);
        if (app.webhook_event_url === webhook) ok("Call Control app", "webhook points at this install");
        else bad("Call Control app webhook", `points at ${app.webhook_event_url}`, `Update the Call Control app webhook to ${webhook}`);
        const mp = await telnyx(`/messaging_profiles/${env.TELNYX_MESSAGING_PROFILE_ID}`);
        if (mp.webhook_url === webhook) ok("Messaging profile", "webhook points at this install");
        else bad("Messaging profile webhook", `points at ${mp.webhook_url}`, `Update the messaging profile webhook to ${webhook}`);
        const cc = await telnyx(`/credential_connections/${env.TELNYX_CREDENTIAL_CONNECTION_ID}`);
        if (cc.outbound?.outbound_voice_profile_id)
          warn("Credential connection", "has an outbound voice profile — browsers could dial out directly and bypass caller-ID checks; remove it");
        else ok("Credential connection", "receive-only (outbound goes through the server)");
      } catch (e) {
        bad("Telnyx resources", e.message, "Fix the IDs in .env or re-run `provision_telnyx` with replace_existing");
      }
    }

    // Reachability
    if (env.PUBLIC_URL) {
      try {
        const r = await fetch(`${env.PUBLIC_URL.replace(/\/$/, "")}/api/ringback`, { signal: AbortSignal.timeout(8000) });
        if (r.ok) ok("App reachable at PUBLIC_URL");
        else bad("App reachable at PUBLIC_URL", `HTTP ${r.status}`, "Make sure the app is running and PUBLIC_URL routes to it");
      } catch (e) {
        bad("App reachable at PUBLIC_URL", e.message, "Start the app / tunnel / reverse proxy so PUBLIC_URL serves it");
      }
    }

    if (env.ANTHROPIC_API_KEY) ok("Claude call summaries enabled");
    else warn("Claude call summaries", "off (optional: set ANTHROPIC_API_KEY)");
    next.push("Remind the user: 10DLC registration for texting, an E911 address per number, and the recording-consent notice");

    return text(`## Callwell setup status\n\n${checks.join("\n")}\n\n## Next steps\n${next.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
  },
);

server.registerTool(
  "provision_telnyx",
  {
    title: "Provision Telnyx resources",
    description:
      "Creates the four Telnyx resources Callwell needs (outbound voice profile limited to US/Canada with a daily spend cap, Call Control app, receive-only credential connection for browsers, messaging profile), points their webhooks at PUBLIC_URL, and saves the IDs to .env. Creating them is free. Requires TELNYX_API_KEY and an https PUBLIC_URL. Restart the app afterwards.",
    inputSchema: {
      daily_spend_limit_usd: z.number().min(1).max(10000).default(25).describe("Hard daily cap on outbound call spend"),
      replace_existing: z.boolean().default(false).describe("Create new resources even if IDs are already set in .env"),
      write_env: z.boolean().default(true).describe("Save the new IDs into .env (turn off when .env lives elsewhere, e.g. inside a container)"),
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  },
  async ({ daily_spend_limit_usd, replace_existing, write_env }) => {
    const env = process.env;
    if (!/^https:\/\//.test(env.PUBLIC_URL ?? "")) return fail("PUBLIC_URL must be set to the app's public https:// URL first.");
    const existing = ["TELNYX_CALL_CONTROL_APP_ID", "TELNYX_CREDENTIAL_CONNECTION_ID", "TELNYX_MESSAGING_PROFILE_ID"].filter((k) => env[k]);
    if (existing.length && !replace_existing)
      return fail(`Already configured (${existing.join(", ")}). Ask the user before re-running with replace_existing: true.`);

    const webhook = `${env.PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/telnyx`;
    const suffix = randomBytes(3).toString("hex");
    try {
      const guardrails = {
        whitelisted_destinations: ["US", "CA"],
        daily_spend_limit_enabled: true,
        daily_spend_limit: daily_spend_limit_usd.toFixed(2),
      };
      let ovp;
      let reusedProfile = null;
      try {
        ovp = await telnyx("/outbound_voice_profiles", { body: { name: `callwell-${suffix}`, ...guardrails } });
      } catch (e) {
        // Trial/starter accounts allow a single outbound voice profile: reuse it with the same guardrails
        const [existing] = (await telnyx("/outbound_voice_profiles")) ?? [];
        if (!/403/.test(e.message) || !existing) throw e;
        ovp = await telnyx(`/outbound_voice_profiles/${existing.id}`, { method: "PATCH", body: guardrails });
        reusedProfile = existing.name;
      }
      const app = await telnyx("/call_control_applications", {
        body: { application_name: `callwell-${suffix}`, webhook_event_url: webhook, webhook_api_version: "2", outbound: { outbound_voice_profile_id: ovp.id } },
      });
      const creds = await telnyx("/credential_connections", {
        body: { connection_name: `callwell-webrtc-${suffix}`, user_name: `callwell${suffix}`, password: randomBytes(16).toString("hex"), sip_uri_calling_preference: "internal" },
      });
      const mp = await telnyx("/messaging_profiles", {
        body: { name: `callwell-${suffix}`, webhook_url: webhook, webhook_api_version: "2", whitelisted_destinations: ["US", "CA"] },
      });
      const values = {
        TELNYX_CALL_CONTROL_APP_ID: app.id,
        TELNYX_CREDENTIAL_CONNECTION_ID: creds.id,
        TELNYX_MESSAGING_PROFILE_ID: mp.id,
      };
      if (write_env) writeEnv(values);
      return text(
        `Created Telnyx resources (webhooks → ${webhook}).\n` +
          (reusedProfile
            ? `Your account allows only one outbound voice profile, so the existing "${reusedProfile}" profile is used, now limited to US/Canada with a $${daily_spend_limit_usd}/day cap.\n`
            : "") +
          (write_env ? "Saved to .env. " : `Add to .env:\n${Object.entries(values).map(([k, v]) => `${k}="${v}"`).join("\n")}\n`) +
          "Restart the Callwell app so it picks them up, then run setup_status.",
      );
    } catch (e) {
      return fail(`${e.message}\nSome resources may have been created; check the Telnyx portal before retrying.`);
    }
  },
);

server.registerTool(
  "list_workspaces",
  {
    title: "List workspaces",
    description: "Lists every workspace (company) with its members, roles and phone numbers.",
    annotations: { readOnlyHint: true },
  },
  async () => {
    const orgs = await db.organization.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        members: { include: { user: { select: { name: true, email: true, sipUsername: true } } } },
        phoneNumbers: { include: { assignments: { include: { user: { select: { email: true } } } } } },
      },
    });
    return json(
      orgs.map((o) => ({
        id: o.id,
        name: o.name,
        members: o.members.map((m) => ({ name: m.user.name, email: m.user.email, role: m.role, extension: m.extension, signedIn: Boolean(m.user.sipUsername) })),
        numbers: o.phoneNumbers.map((n) => ({
          number: n.e164,
          label: n.label,
          rings: n.assignments.length ? n.assignments.map((a) => a.user.email) : "everyone",
          ifUnanswered: n.aiAssistantId ? `AI assistant ${n.aiAssistantId}` : "voicemail",
          phoneMenu: n.menuEnabled ? { greeting: n.menuGreeting, options: n.menuOptions } : "off",
        })),
      })),
    );
  },
);

server.registerTool(
  "create_workspace",
  {
    title: "Create a company workspace",
    description:
      "Creates a workspace for a company and its owner account. If no password is given a strong one is generated and returned once — hand it to the user privately.",
    inputSchema: {
      company: z.string().min(1).max(100),
      owner_name: z.string().min(1).max(100),
      owner_email: z.string().email(),
      password: z.string().min(8).max(200).optional(),
    },
  },
  async ({ company, owner_name, owner_email, password }) => {
    const email = owner_email.toLowerCase();
    if (await db.user.findUnique({ where: { email } })) return fail(`A user with ${email} already exists. Use add_member to add them to a workspace.`);
    const pw = password ?? newPassword();
    const user = await db.user.create({
      data: {
        name: owner_name,
        email,
        passwordHash: await bcrypt.hash(pw, 10),
        memberships: { create: { role: "OWNER", org: { create: { name: company } } } },
      },
      include: { memberships: true },
    });
    await ensureExtensions(user.memberships[0].orgId);
    return text(
      `Created workspace "${company}" (id ${user.memberships[0].orgId}) with owner ${email} (extension 101).` +
        (password ? "" : `\nGenerated password (shown once): ${pw}`) +
        `\nThey sign in at ${process.env.PUBLIC_URL ?? "the app URL"}/login.`,
    );
  },
);

server.registerTool(
  "add_member",
  {
    title: "Add a teammate",
    description: "Adds a person to a workspace, creating their account if needed (with a generated password unless one is given).",
    inputSchema: {
      workspace: z.string().describe("Workspace id or exact name"),
      name: z.string().min(1).max(100),
      email: z.string().email(),
      role: z.enum(["MEMBER", "ADMIN"]).default("MEMBER"),
      password: z.string().min(8).max(200).optional(),
      extension: z.string().regex(/^\d{2,4}$/).optional().describe("Internal extension; auto-assigned from 101 if omitted"),
    },
  },
  async ({ workspace, name, email, role, password, extension }) => {
    try {
      const org = await findWorkspace(workspace);
      const addr = email.toLowerCase();
      let user = await db.user.findUnique({ where: { email: addr } });
      let pw = null;
      if (!user) {
        pw = password ?? newPassword();
        user = await db.user.create({ data: { name, email: addr, passwordHash: await bcrypt.hash(pw, 10) } });
      }
      if (extension && (await db.membership.findFirst({ where: { orgId: org.id, extension, NOT: { userId: user.id } } })))
        return fail(`Extension ${extension} is already taken in "${org.name}".`);
      const m = await db.membership.upsert({
        where: { userId_orgId: { userId: user.id, orgId: org.id } },
        create: { userId: user.id, orgId: org.id, role, extension: extension ?? null },
        update: { role, ...(extension ? { extension } : {}) },
      });
      await ensureExtensions(org.id);
      const ext = (await db.membership.findUnique({ where: { id: m.id } })).extension;
      return text(
        `${addr} is now ${role.toLowerCase()} of "${org.name}" (extension ${ext}).${pw && !password ? `\nGenerated password (shown once): ${pw}` : ""}`,
      );
    } catch (e) {
      return fail(e.message);
    }
  },
);

server.registerTool(
  "search_numbers",
  {
    title: "Search available phone numbers",
    description: "Finds US or Canadian numbers (detected from the area code) with voice + SMS available to buy, with monthly cost. Read-only.",
    inputSchema: { area_code: z.string().regex(/^\d{3}$/) },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ area_code }) => {
    try {
      const country = CANADA.has(area_code) ? "CA" : "US";
      const q = new URLSearchParams({ "filter[country_code]": country, "filter[national_destination_code]": area_code, "filter[limit]": "10" });
      q.append("filter[features][]", "voice");
      q.append("filter[features][]", "sms");
      const data = await telnyx(`/available_phone_numbers?${q}`).catch((e) => {
        if (/No numbers found/i.test(e.message)) return [];
        throw e;
      });
      if (!data?.length) return text(`No numbers with voice + SMS available in ${area_code} right now. Try a neighbouring area code.`);
      if (data.every((n) => /-{4}$/.test(n.phone_number)))
        return text(
          `Numbers exist in ${area_code} ($${Number(data[0].cost_information?.monthly_cost ?? 1).toFixed(2)}/mo), but Telnyx hides the digits ` +
            "on trial accounts. The user needs to upgrade their Telnyx account (add a payment method / complete verification) before a number can be chosen and bought.",
        );
      return json(
        data.map((n) => ({
          number: n.phone_number,
          region: (n.region_information ?? []).map((r) => r.region_name).join(", "),
          monthly: n.cost_information?.monthly_cost,
          upfront: n.cost_information?.upfront_cost,
        })),
      );
    } catch (e) {
      return fail(e.message);
    }
  },
);

server.registerTool(
  "add_number",
  {
    title: "Add a phone number to a workspace",
    description:
      "mode 'order' BUYS a number on the Telnyx account (costs money — only call with confirm_purchase: true after the user explicitly agreed to that number and price). mode 'claim' attaches a number already on the Telnyx account (e.g. after porting). Either way the number is wired to Callwell's call routing and texting.",
    inputSchema: {
      workspace: z.string().describe("Workspace id or exact name"),
      phone_number: z.string(),
      label: z.string().min(1).max(60).default("Main line"),
      mode: z.enum(["order", "claim"]),
      confirm_purchase: z.boolean().default(false),
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  },
  async ({ workspace, phone_number, label, mode, confirm_purchase }) => {
    try {
      if (mode === "order" && !confirm_purchase)
        return fail("Buying a number costs money. Confirm the number and price with the user, then call again with confirm_purchase: true.");
      const org = await findWorkspace(workspace);
      const e164 = toE164(phone_number);
      if (!e164) return fail("Invalid phone number.");
      if (await db.phoneNumber.findUnique({ where: { e164 } })) return fail(`${e164} is already in use by a workspace.`);
      const { TELNYX_CALL_CONTROL_APP_ID: app, TELNYX_MESSAGING_PROFILE_ID: mp } = process.env;
      if (!app || !mp) return fail("Telnyx isn't provisioned yet — run provision_telnyx first.");

      let telnyxId = null;
      if (mode === "order") {
        await telnyx("/number_orders", { body: { phone_numbers: [{ phone_number: e164 }], connection_id: app, messaging_profile_id: mp } });
      } else {
        const found = await telnyx(`/phone_numbers?filter[phone_number]=${encodeURIComponent(e164)}`);
        if (!found?.[0]) return fail(`${e164} is not on this Telnyx account (if it's being ported, wait for the port to complete).`);
        telnyxId = found[0].id;
        await telnyx(`/phone_numbers/${telnyxId}`, { method: "PATCH", body: { connection_id: app } });
        await telnyx(`/phone_numbers/${telnyxId}/messaging`, { method: "PATCH", body: { messaging_profile_id: mp } });
      }
      await db.phoneNumber.create({ data: { orgId: org.id, e164, label, telnyxId } });
      return text(
        `${mode === "order" ? "Ordered" : "Attached"} ${e164} ("${label}") to "${org.name}". It rings everyone until you set routing.\n` +
          "Remind the user to set an E911 address for it in the Telnyx portal, and that texting needs 10DLC registration.",
      );
    } catch (e) {
      return fail(e.message);
    }
  },
);

server.registerTool(
  "set_number_routing",
  {
    title: "Set who a number rings",
    description:
      "Sets which members a number rings (empty list = the whole workspace) and optionally the Telnyx AI Assistant that answers when nobody picks up (empty string = back to voicemail).",
    inputSchema: {
      phone_number: z.string(),
      member_emails: z.array(z.string().email()).describe("Members to ring; [] rings everyone"),
      ai_assistant_id: z.string().max(100).optional(),
    },
  },
  async ({ phone_number, member_emails, ai_assistant_id }) => {
    const e164 = toE164(phone_number);
    const number = e164 && (await db.phoneNumber.findUnique({ where: { e164 } }));
    if (!number) return fail(`No workspace number ${phone_number}.`);
    const members = await db.membership.findMany({
      where: { orgId: number.orgId, user: { email: { in: member_emails.map((e) => e.toLowerCase()) } } },
      include: { user: true },
    });
    const missing = member_emails.filter((e) => !members.some((m) => m.user.email === e.toLowerCase()));
    if (missing.length) return fail(`Not members of this workspace: ${missing.join(", ")} (add them with add_member).`);
    await db.$transaction([
      db.numberAssignment.deleteMany({ where: { phoneNumberId: number.id } }),
      db.numberAssignment.createMany({ data: members.map((m) => ({ phoneNumberId: number.id, userId: m.userId })) }),
      ...(ai_assistant_id !== undefined
        ? [db.phoneNumber.update({ where: { id: number.id }, data: { aiAssistantId: ai_assistant_id.trim() || null } })]
        : []),
    ]);
    return text(
      `${e164} now rings ${members.length ? members.map((m) => m.user.name).join(", ") : "everyone in the workspace"}` +
        (ai_assistant_id !== undefined ? `; if unanswered: ${ai_assistant_id.trim() ? `AI assistant ${ai_assistant_id.trim()}` : "voicemail"}` : "") +
        ".",
    );
  },
);

server.registerTool(
  "set_phone_menu",
  {
    title: "Set a number's phone menu",
    description:
      "Turns the phone menu on/off for a number. Callers hear the greeting (auto-generated from the options if omitted), then press an option digit to ring that option's members, dial a teammate's extension, or press nothing to ring the number's usual group.",
    inputSchema: {
      phone_number: z.string(),
      enabled: z.boolean(),
      greeting: z.string().max(500).optional(),
      options: z
        .array(
          z.object({
            digit: z.string().regex(/^[1-9]$/),
            label: z.string().min(1).max(40),
            member_emails: z.array(z.string().email()).describe("Members to ring; [] = the number's usual group"),
          }),
        )
        .max(9)
        .default([]),
    },
  },
  async ({ phone_number, enabled, greeting, options }) => {
    const e164 = toE164(phone_number);
    const number = e164 && (await db.phoneNumber.findUnique({ where: { e164 } }));
    if (!number) return fail(`No workspace number ${phone_number}.`);
    if (new Set(options.map((o) => o.digit)).size !== options.length) return fail("Each option needs a different digit.");
    const members = await db.membership.findMany({ where: { orgId: number.orgId }, include: { user: true } });
    const byEmail = new Map(members.map((m) => [m.user.email, m.userId]));
    const missing = options.flatMap((o) => o.member_emails.filter((e) => !byEmail.has(e.toLowerCase())));
    if (missing.length) return fail(`Not members of this workspace: ${[...new Set(missing)].join(", ")}`);
    const menuOptions = options.map((o) => ({ digit: o.digit, label: o.label, userIds: o.member_emails.map((e) => byEmail.get(e.toLowerCase())) }));
    await db.phoneNumber.update({
      where: { id: number.id },
      data: { menuEnabled: enabled, menuGreeting: greeting?.trim() || null, menuOptions },
    });
    await ensureExtensions(number.orgId);
    const exts = members.map((m) => `${m.user.name} ${m.extension ?? "(assigned now)"}`).join(", ");
    return text(
      enabled
        ? `Phone menu on for ${e164}: ${options.map((o) => `${o.digit} = ${o.label}`).join(", ") || "extensions only"}. Extensions: ${exts}.`
        : `Phone menu off for ${e164}; calls ring the usual group directly.`,
    );
  },
);

await server.connect(new StdioServerTransport());
