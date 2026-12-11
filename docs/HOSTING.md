# Hosting Callwell for your company

This guide takes a company from nothing to a working business phone system on Callwell: calls ringing your team's
browsers, texts, voicemail, recordings, transcripts and AI summaries, all on your own server and your own Telnyx
account.

> **Prefer to let an AI agent do it?** Open this repo in Claude Code (or any MCP-capable agent) and say
> *"Set up Callwell for my company."* The bundled `callwell` MCP server (`.mcp.json`) gives the agent setup and
> admin tools, and the playbook it follows is [`agent-setup.md`](agent-setup.md). It will still ask you for your
> keys and for a yes before anything that costs money.

**Time:** about an hour of hands-on work. Separately, carriers take a few days to approve texting, and moving an
existing number takes 1–3 weeks.
**Running cost:** a ~$5–10/month server plus Telnyx usage (about $1/number/month, roughly a cent a minute for calls,
and fractions of a cent per text). See the estimate in the README.

---

## 1. What you need

| | |
|---|---|
| **Telnyx account** | [telnyx.com](https://telnyx.com). Complete business verification and add ~$20 of credit. |
| **A server** | Any Linux VPS with 1 vCPU / 2 GB RAM (Hetzner, DigitalOcean, Linode, AWS Lightsail). Docker installed. |
| **A domain** | A subdomain such as `phone.yourcompany.com`, with an **A record** pointing at the server's IP. |
| **Anthropic API key** *(optional)* | [console.anthropic.com](https://console.anthropic.com), for Claude call summaries. |

Why a domain with HTTPS: browsers only allow microphone access on secure sites, and Telnyx must be able to reach
your server to deliver calls and texts.

Just want to try it first? See [Option B](#option-b-try-it-on-your-own-computer) below.

---

## 2. Get your Telnyx keys

In the Telnyx portal, under **Account → Keys & Credentials**:

1. Create an **API key** → this is `TELNYX_API_KEY`.
2. Copy the **Public Key** → this is `TELNYX_PUBLIC_KEY`. Callwell uses it to check that incoming webhooks really
   come from Telnyx; without it, every call and text is rejected.

---

## Option A: your own server (recommended)

### A1. Get the code onto the server

```bash
ssh you@your-server
sudo mkdir -p /opt/callwell && sudo chown $USER /opt/callwell
git clone https://github.com/<your-account>/callwell.git /opt/callwell
cd /opt/callwell
cp .env.example .env
```

### A2. Fill in `.env`

```bash
# Generate the two random secrets
openssl rand -base64 32   # → SESSION_SECRET
openssl rand -base64 24   # → POSTGRES_PASSWORD
nano .env
```

| Setting | Value |
|---|---|
| `DOMAIN` | `phone.yourcompany.com` |
| `PUBLIC_URL` | `https://phone.yourcompany.com` |
| `SESSION_SECRET` | from `openssl` above |
| `POSTGRES_PASSWORD` | from `openssl` above |
| `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY` | from step 2 |
| `ANTHROPIC_API_KEY` | optional, for summaries |
| `CALL_RECORDING_NOTICE` | the sentence callers hear before a connected call (see [Compliance](#7-compliance-checklist)) |

Leave `DATABASE_URL` as is; the production stack sets it for you.

### A3. Create the Telnyx resources

Run the setup script inside the app image (no Node needed on the server):

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps app node scripts/telnyx-setup.mjs
```

(Or, with Node 22+ installed: `npm ci && npm run telnyx:setup`.)

This creates four things on your Telnyx account and prints their IDs; paste the three IDs into `.env`:
- an **outbound voice profile** limited to US/Canada with a **$25/day spend cap** (set `TELNYX_DAILY_SPEND_LIMIT`
  to change it),
- a **Call Control app** that sends every call event to your server,
- a **receive-only credential connection** for browsers (they can't dial out directly; the server places every call,
  which keeps caller ID honest),
- a **messaging profile** for texts.

### A4. Start it

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Caddy obtains an HTTPS certificate for your domain automatically (ports 80 and 443 must be open). Open
`https://phone.yourcompany.com`. The first person to sign up becomes the owner, and sign-up then closes.

### A5. Nightly backups

```bash
crontab -e
# add:
0 3 * * *  cd /opt/callwell && ./scripts/backup.sh >> backups/backup.log 2>&1
```

Copy `backups/` off the server regularly (e.g. `rclone` to S3/B2). To restore:
`gunzip -c backups/callwell-DATE.sql.gz | docker compose -f docker-compose.prod.yml exec -T db psql -U callwell callwell`.

### A6. Updating

```bash
cd /opt/callwell && git pull && docker compose -f docker-compose.prod.yml up -d --build
```

The database schema is applied automatically when the app starts.

---

## Option B: try it on your own computer

Good for a test drive; phones only work while the computer and tunnel are running.

```bash
cp .env.example .env              # fill in SESSION_SECRET and the Telnyx keys
docker compose up -d              # Postgres on localhost:5433
npm install && npm run db:push
npm run build && npm start        # http://localhost:3000
cloudflared tunnel --url http://localhost:3000   # copy the https URL into PUBLIC_URL
npm run telnyx:setup              # paste the three IDs into .env, then restart npm start
```

Teammates must use the **https tunnel URL**, not a `192.168…` address; browsers block the microphone on plain http.

---

## 3. Your phone numbers

In the app: **Settings → Phone numbers**.

- **A new number:** *Buy a new number* → search an area code → Buy (about $1/month).
- **Keep your existing number:** move it to Telnyx with **Number Porting** in the Telnyx portal. You'll need a signed
  authorization letter (LOA) and a recent bill from your current provider. US ports usually take 1–3 weeks. Keep the
  old service active until the port completes, then use *Use one I own on Telnyx*.

## 4. Your team

**Settings → Team → Add a teammate.** Members see the numbers they're assigned to (plus shared ones); admins can also
manage numbers and people. Each person signs in once and allows the microphone.

## 5. Who rings

Under each number, choose who it rings. If nobody is selected, it rings everyone. The first person to answer gets the
call; if nobody answers within `RING_TIMEOUT_SECS` (default 25), the caller reaches voicemail.

**Extensions and phone menu (optional):** every teammate gets an extension (101, 102, …), editable under
*Settings → Team*. Turn on **Phone menu** under a number to have callers hear "press 1 for sales, 2 for support, or
dial an extension". Each option rings the people you pick, and pressing nothing rings the number's usual group.
Teammates can call each other by typing an extension in the dialer (browser to browser, free).

**AI receptionist (optional):** create an assistant under **AI → Assistants** in the Telnyx portal and paste its ID
into the number's *If unanswered* field. It answers instead of voicemail.

## 6. Test before you announce it

1. Call the number from your cell phone. Your browser rings.
2. Let it ring out. You get the voicemail greeting and beep.
3. Place an outbound call from the app. The person sees your business number.
4. Text the number, and reply from the inbox.

If something fails: `docker compose -f docker-compose.prod.yml logs app --tail 200`.

## 7. Compliance checklist

- [ ] **Texting registration (10DLC).** US carriers block texts from local business numbers until your company is
      registered: Telnyx portal → *Messaging → 10DLC* (brand, then campaign). Takes days to ~2 weeks; start on day one.
      Toll-free numbers use toll-free verification instead.
- [ ] **Emergency address (E911)** on every number, in the Telnyx portal.
- [ ] **Recording consent.** Connected calls are recorded and transcribed, and `CALL_RECORDING_NOTICE` is played to
      the other party first. Some US states and many countries require everyone's consent; check yours. To turn
      recording off entirely, set `CALL_RECORDING="false"`.
- [ ] **Retention.** Recordings live in your Telnyx storage; transcripts and summaries in your database. Decide how long
      to keep them.

## 8. Security checklist

- [ ] `TELNYX_PUBLIC_KEY` set (webhook signatures verified).
- [ ] `ALLOW_SIGNUP` left `"false"`; teammates are added by an admin.
- [ ] Strong, unique `SESSION_SECRET` and `POSTGRES_PASSWORD`; `.env` never committed.
- [ ] Server firewall allows only 22, 80, 443. Postgres is not exposed (the production stack keeps it internal).
- [ ] Backups running and copied off the server.
- [ ] Telnyx daily spend cap set to a level you're comfortable with.

## Administering with an AI agent later

The same MCP server works for day-to-day admin: *"add Jordan as a member and have the Support line ring Jordan and
Priya"*, *"what's our setup status?"*. On the production server, point your agent at the server inside the app
container:

```json
{
  "mcpServers": {
    "callwell": {
      "command": "docker",
      "args": ["compose", "-f", "/opt/callwell/docker-compose.prod.yml", "exec", "-T", "app", "node", "mcp/server.mjs"]
    }
  }
}
```

Inside the container, `provision_telnyx` can't write your host's `.env`. Run it with `write_env: false` and paste
the IDs it returns.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Phone not connected" in the sidebar | Telnyx keys or `TELNYX_CREDENTIAL_CONNECTION_ID` missing; check `setup_status` or the app logs |
| Calls to your number don't ring anyone | Number not attached to the Call Control app (re-add it in Settings), wrong webhook URL, or `TELNYX_PUBLIC_KEY` missing |
| Microphone blocked | Not on https; use your domain or the tunnel URL |
| Outbound texts not delivered | 10DLC registration not approved yet |
| HTTPS certificate not issued | DNS A record not pointing at the server yet, or ports 80/443 closed |
