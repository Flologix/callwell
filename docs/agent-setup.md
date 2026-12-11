# Agent playbook: set up Callwell for a company

You are helping a company stand up Callwell, a self-hosted team business phone (shared inbox, team ringing,
voicemail, recordings, transcripts, Claude call summaries, optional AI receptionist) running on Telnyx.
The `callwell` MCP server gives you the tools named below. The human guide is `docs/HOSTING.md`.

## Ground rules

- **Start with `setup_status`** and re-run it after every step; it tells you what's left.
- **Ask before anything that costs money or can't be undone.** Buying numbers (`add_number` with `mode: "order"`)
  needs the user's explicit yes to that number and price. Re-provisioning Telnyx (`replace_existing`) needs a yes too.
- **Never echo secrets** (API keys, passwords, SESSION_SECRET) back into chat. Have the user paste keys into `.env`
  themselves, or write them without repeating them. Generated passwords are the exception: hand those to the
  person they belong to, once.
- **Decisions are the user's:** where to host, which numbers, who rings, whether to record. Recommend, don't assume.
- Don't invent features. If the user asks for something Callwell doesn't do yet, say so.

## Steps

### 1. Choose hosting
Ask which they want, and recommend the VPS for anything beyond a trial:
- **VPS (recommended):** any Linux server with Docker + a domain/subdomain (e.g. `phone.company.com`) whose DNS
  A record points at it. Follow `docs/HOSTING.md` → "Option A". Caddy gets HTTPS certificates automatically.
- **This computer + tunnel (trial):** `docker compose up -d`, `npm install`, `npm run db:push`,
  `npm run build && npm start`, then `cloudflared tunnel --url http://localhost:3000`. Phones only work while it runs.

Browsers only allow the microphone over HTTPS, and Telnyx must reach the webhooks, so a public `https://` URL is required.

### 2. Accounts and secrets
1. The user creates a **Telnyx** account (business verification + ~$20 credit), then an **API key** and copies the
   **Public Key** (Account → Keys & Credentials). They go in `.env` as `TELNYX_API_KEY` and `TELNYX_PUBLIC_KEY`.
2. Generate `SESSION_SECRET` with `openssl rand -base64 32`. On a VPS also set `POSTGRES_PASSWORD` (another random
   value) and `DOMAIN`.
3. Set `PUBLIC_URL` to the https URL from step 1.
4. Optional: `ANTHROPIC_API_KEY` for Claude call summaries.

### 3. Provision Telnyx
Call `provision_telnyx` (default daily spend cap $25; ask if they want a different cap). It writes the three IDs into
`.env`. Restart the app (VPS: `docker compose -f docker-compose.prod.yml up -d`). Run `setup_status` until the Telnyx,
webhook and reachability checks are green.

### 4. Create the workspace
Ask for the company name and the owner's name + email, then `create_workspace`. Prefer letting the owner choose their
password; if one is generated, give it to them privately. If a demo workspace exists from development, ask before
removing it (`npm run db:seed-demo -- --remove`).

### 5. Phone numbers
Ask whether they want **a new number** or **to keep their existing one**.
- New: `search_numbers` for their area code → show options with monthly cost → after an explicit yes,
  `add_number` with `mode: "order", confirm_purchase: true`.
- Existing: walk them through **Number Porting** in the Telnyx portal (signed LOA + recent bill; US ports take
  ~1–3 weeks; keep the old provider active until it completes). Once ported, `add_number` with `mode: "claim"`.

### 6. Team and routing
`add_member` for each teammate (role `ADMIN` only for people who should manage numbers and members). Then
`set_number_routing` for each number: who it rings (empty = everyone) and optionally a Telnyx AI Assistant ID
for unanswered calls. Each teammate signs in once and allows the microphone.

Everyone gets an extension automatically (101, 102, …; `add_member` can set a specific one). If the company wants a
phone menu ("press 1 for sales, 2 for support, or dial an extension"), ask which options and who each should ring,
then `set_phone_menu`. Teammates can call each other by typing an extension in the dialer.

### 7. Compliance (the user does these in the Telnyx portal; you explain them)
- **10DLC registration** (Messaging → 10DLC) before US texting works from local numbers; days to ~2 weeks.
  Toll-free numbers use toll-free verification instead.
- **E911 address** on every number.
- **Recording notice:** `CALL_RECORDING_NOTICE` plays before connected calls. Consent laws vary by state/country;
  the user decides the wording, or sets `CALL_RECORDING="false"`.

### 8. Verify with real calls
Ask the user to: call the number from a cell (browser rings) → let one ring out (voicemail) → place an outbound call
(their business number shows as caller ID) → send and receive a text. If something fails, read the app logs
(VPS: `docker compose -f docker-compose.prod.yml logs app --tail 200`) and fix from there.

### 9. Hand over
Summarize: the URL, who has accounts, numbers and routing, what's still pending (porting, 10DLC), and the backup
command from `docs/HOSTING.md`.
