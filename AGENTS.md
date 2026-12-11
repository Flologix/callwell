# AGENTS.md

Guidance for AI coding agents working in this repository.

## Setting Callwell up for a company
Follow **`docs/agent-setup.md`**. The `callwell` MCP server (`mcp/server.mjs`, registered in `.mcp.json`) provides
the tools it uses — `setup_status`, `provision_telnyx`, `create_workspace`, `add_member`, `search_numbers`,
`add_number`, `set_number_routing`, `set_phone_menu`, `list_workspaces` — and serves the same playbook as the `setup_callwell` prompt.

## Project
Next.js 15 (App Router) + TypeScript, Postgres via Prisma, Telnyx (WebRTC, Call Control, Messaging), Claude for call
summaries. Multi-tenant: every query is scoped to the signed-in user's organization (`src/lib/auth.ts`).

| Path | What |
|---|---|
| `src/lib/routing.ts` | Call state machine (inbound + outbound, notice, recording, transcription, voicemail, AI) |
| `src/lib/telnyx.ts` | Telnyx REST client, webhook signature verification |
| `src/lib/summarize.ts` | Claude post-call summaries |
| `src/components/Softphone.tsx` | Browser softphone |
| `src/app/api/*` | JSON API; `src/app/api/webhooks/telnyx` receives all Telnyx events |
| `mcp/server.mjs` | MCP server for agent-driven setup/admin |

## Commands
- `npm run dev` · `npm run build` · `npm run typecheck`
- `npm run db:push` — apply `prisma/schema.prisma` to the database
- `npm run db:seed-demo` (`-- --remove` to delete) — demo workspace, needed by the two test scripts
- `npm run test:call-flow` — call state machine against a mock Telnyx (spins up its own dev server on :3124)
- `npm run security:test` — attacks the running dev server on :3000 (auth, tenancy, roles, webhooks, inputs)

Run both test scripts after changing routing, auth or API code.

## Conventions
- Match the surrounding code: small modules, comments only where the "why" isn't obvious.
- Every API route: `getContext()` → scope by `orgId` (and `accessibleNumberIds` for number-bound data) → `readJson()`
  for bodies → length limits on inputs.
- Webhooks must stay signature-verified; never add an unauthenticated route that changes data.
- UI uses the tokens in `src/app/globals.css` and components in `src/components/ui.tsx`; it must work in light and dark.
