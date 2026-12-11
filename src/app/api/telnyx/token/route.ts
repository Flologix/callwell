import { getContext, json, unauthorized } from "@/lib/auth";
import { createLoginToken, ensureCredential } from "@/lib/telnyx";

/** Short-lived JWT the browser uses to register its softphone with Telnyx. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!process.env.TELNYX_API_KEY || !process.env.TELNYX_CREDENTIAL_CONNECTION_ID) {
    return json({ token: null, error: "Telnyx isn't connected yet. Add your keys to .env (see README)." });
  }
  try {
    const user = await ensureCredential(ctx.user);
    const token = await createLoginToken(user.telnyxCredentialId!);
    return json({ token, sipUsername: user.sipUsername });
  } catch (e) {
    console.error("Failed to create softphone token", e);
    return json({ error: e instanceof Error ? e.message : "Failed to create token" }, { status: 502 });
  }
}
