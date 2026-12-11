<p align="center"><img src="docs/banner.png" alt="Callwell: the open-source business phone your whole team shares" width="100%"></p>

# Callwell

The business phone your whole team shares, self-hosted on your own Telnyx account.

- **Shared inbox:** texts and calls for every business number, threaded per contact.
- **Team ringing:** incoming calls ring everyone assigned to a number at once, and the first to answer gets the call.
- **Browser softphone:** call from any browser, always showing your business number as caller ID.
- **Extensions and a phone menu:** "press 1 for sales, or dial an extension", plus teammate-to-teammate calls by extension.
- **Voicemail, or an AI receptionist** when nobody picks up.
- **Voicemail and call recording**, plus live transcripts and Claude call summaries with action items *(experimental: still being verified on live calls)*.
- **Multi-tenant** workspaces, roles, signed webhooks, rate-limited login, and toll-fraud guardrails.

▶️ **[Watch the live app demo](docs/callwell-live-demo.mp4)** (a real walkthrough, 65 s) · [animated overview](docs/callwell-demo.mp4)

**Stack:** Next.js 15 (App Router) · TypeScript · Postgres + Prisma · Telnyx WebRTC, Call Control, and Messaging · Claude · Tailwind

## Host it for your company

- **Step-by-step guide:** [`docs/HOSTING.md`](docs/HOSTING.md). It covers a VPS with Docker and automatic HTTPS, numbers, team setup, compliance and backups.
- **Or let an AI agent do it:** open the repo in Claude Code (or any MCP client) and say *"Set up Callwell for my company."*
  - The `callwell` MCP server in [`mcp/server.mjs`](mcp/server.mjs) is registered in `.mcp.json`. It gives the agent eight tools:
    - setup status
    - Telnyx provisioning
    - workspaces
    - teammates
    - number search and purchase
    - routing
  - It ships the playbook ([`docs/agent-setup.md`](docs/agent-setup.md)) as the `setup_callwell` prompt.
  - Purchases need an explicit yes.

## Quick start (development)

```bash
docker compose up -d          # Postgres on localhost:5433
cp .env.example .env          # then fill in SESSION_SECRET (openssl rand -base64 32)
npm install
npm run db:push
npm run dev                   # http://localhost:3000 → create a workspace
```

## Connecting Telnyx

1. **Create an account** at portal.telnyx.com and add a balance (about $10 is plenty to test).
2. **Get keys:** create an **API key** (Account → Keys & Credentials) and copy the **Public Key** (for webhook signatures). Put them in `.env` as `TELNYX_API_KEY` and `TELNYX_PUBLIC_KEY`.
3. **Expose the app over HTTPS** so Telnyx can reach the webhooks:
   ```bash
   cloudflared tunnel --url http://localhost:3000   # or: ngrok http 3000
   ```
   Then set `PUBLIC_URL` in `.env` to the tunnel URL.
4. **Create the Telnyx resources:**
   ```bash
   npm run telnyx:setup
   ```
   This creates an outbound voice profile, a Call Control app, a credential connection and a messaging profile, then prints three IDs. Paste them into `.env` and restart `npm run dev`.
5. **Add a number:** in the app, go to **Settings → Phone numbers** and either claim a number you already own on Telnyx or search an area code and buy one. Both options attach the number to the Call Control app and messaging profile for you.
6. **Allow the microphone** when the browser asks. The **Phone** button at the bottom-right turns green when your softphone is registered.

To test, call your number from your cell phone: your browser rings. Let it ring out and you get voicemail. Text the number and the message shows up in Inbox.

> **SMS to US numbers** requires **10DLC registration** (Messaging → 10DLC in the portal). Until it's approved, carriers block or filter outbound texts from local numbers. Inbound SMS works right away. Toll-free numbers need toll-free verification instead, which is often faster.

## How it works

```
Browser softphone ──WebRTC (receive-only)──▶ Telnyx ◀──PSTN──▶ the world
        ▲                                     │  ▲
        │ REST + polling                      │  │ Call Control commands
        ▼                                     ▼  │ (dial, bridge, record, transcribe)
   Next.js app  ◀──── webhooks ───────  /api/webhooks/telnyx
   (Postgres)   ───── Claude API ─────▶ call summaries
```

Every call runs through Telnyx Call Control, so the server decides who rings, which caller ID is used, and what gets recorded (`src/lib/routing.ts`).

**Inbound calls**
1. The server rings every assigned softphone at the same time. The first person to answer wins, and the other legs are hung up.
2. The caller hears the recording notice, then the two legs are bridged.
3. If nobody answers, the number's **AI Assistant** answers (if one is set in Settings). Otherwise the caller gets the greeting, a beep, and voicemail.

**Outbound calls**
1. When you click Call, the server first rings *your* softphone, and the browser answers it automatically.
2. You hear ringback while the server dials the customer **from a business number you're allowed to use**.
3. When the customer answers, they hear the notice and the call is bridged.
4. The browser credential has no outbound voice profile, so it can't call anyone directly.

**Once a call is connected:**
- **Recording:** both sides go into one stereo recording, one channel each.
- **Transcription:** each side is transcribed separately, so every line has the right speaker.
- **Summary:** when the call ends, Claude (`claude-opus-5-5`) writes a recap with action items into the thread, if `ANTHROPIC_API_KEY` is set. Server-side refusal fallback is enabled.

**Other pieces:**
- **SMS** (`src/lib/messaging.ts`): inbound messages are threaded per (business number, contact). Outbound goes through the Messaging API, and delivery status updates arrive by webhook.
- **Multi-tenancy:** organization → members (owner/admin/member) → numbers → conversations, calls and contacts. Every query is scoped to the session's organization.

**Configuration:**
- `CALL_RECORDING=false` turns off recording, transcription and the notice.
- `CALL_RECORDING_NOTICE` sets the announcement. Recording-consent laws differ by state and country, so check yours before changing or removing it.
- For an AI receptionist, create an assistant under AI → Assistants in the Telnyx portal and paste its ID into the number's **If unanswered** field.

## Tests

| Command | What it does |
|---|---|
| `npm run test:call-flow` | Runs the whole call state machine against a mock Telnyx API on its own dev server: inbound answered, voicemail, AI fallback, caller hangup, outbound answered, no answer, cancel, and race conditions |
| `npm run security:test` | Attacks the running dev server: auth, sessions, tenant isolation, roles, webhooks, input handling, login |

Both scripts need the demo data (`npm run db:seed-demo`) and clean up after themselves.

## Project map

| Path | What |
|---|---|
| `prisma/schema.prisma` | Data model |
| `src/lib/telnyx.ts` | Telnyx REST client, credentials, numbers, webhook signature check |
| `src/lib/routing.ts` | Call state machine, both directions (ring, bridge, notice, record, transcribe, voicemail, AI) |
| `src/lib/summarize.ts` | Claude post-call summaries |
| `src/lib/messaging.ts` | Inbound SMS and delivery receipts |
| `src/components/Softphone.tsx` | WebRTC client, dialer, incoming-call UI, ringtone |
| `src/app/(app)/*` | Inbox, Calls, Contacts, Settings |
| `src/app/api/*` | JSON API used by the UI |
| `scripts/telnyx-setup.mjs` | One-shot Telnyx provisioning |

## Security

Run `npm run security:test` against your local dev server (it needs the demo data from `npm run db:seed-demo`). It attacks auth, sessions, tenant isolation, roles, webhooks, input handling and login, then cleans up after itself.

What's enforced:
- **Webhooks** are rejected unless they carry a valid Telnyx ed25519 signature, so `TELNYX_PUBLIC_KEY` is required.
- **Sign-up is closed** after the first account. Teammates are added from Settings. Set `ALLOW_SIGNUP=true` only for real SaaS, with billing in place.
- **Login is rate-limited:** 5 failures per email and 20 per IP within 15 minutes. Response time is the same whether or not the email exists.
- **Every API query is scoped** to the signed-in organization and to the numbers that user may access.
- **Toll-fraud guardrails:** `telnyx:setup` limits outbound calls to US/Canada and sets a daily spend cap.
- `PLATFORM_ADMIN_EMAILS` limits who can buy or claim numbers on your Telnyx account.
- Security headers: no framing, nosniff, a strict referrer policy, and microphone access only for this site.

Known limits:
- **Rate limits live in memory,** so they reset on restart and aren't shared between servers. Use Redis when you scale out.
- **Sessions are stateless 30-day JWTs.** Removing someone from a workspace cuts them off immediately, but there's no "sign out everywhere" yet.
- **Transcripts and recordings sit in your database and Telnyx storage indefinitely.** Add a retention policy before handling sensitive calls.
- **Summaries are written ~5 seconds after hangup by the app server itself.** On serverless hosting, move this to a background job.

## Known gaps / next steps

- **Realtime:** the UI polls every few seconds. Moving to SSE or WebSockets would make it instant.
- **Invites:** admins add teammates with a temporary password. There's no email invite or password reset yet.
- **One organization per user session:** the data model supports multiple orgs per user, but there's no org switcher yet.
- **Voicemail storage:** recordings stay on Telnyx and are fetched fresh on each play. Copy them to S3 or R2 if you need retention control.
- **MMS sending:** inbound MMS links are shown, but outbound is text only.
- **SaaS tenancy for SMS:** each customer business needs its own 10DLC brand, through Telnyx managed accounts or the 10DLC API.
- **Mobile and desktop:** a React Native app with the Telnyx mobile SDKs (push for incoming calls), or wrap this app with Tauri.
- Call transfer, warm handoff from the AI assistant to a person, business hours and IVR, and CRM integrations.

## License

[AGPL-3.0](LICENSE). You can use, modify and self-host Callwell freely. If you run a modified version as a service for other people, you must make your source code available to them under the same license. For a commercial license without those terms (for example, a closed white-label version), open an issue.
