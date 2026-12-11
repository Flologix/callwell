import { accessibleNumberIds, badRequest, forbidden, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { toE164 } from "@/lib/phone";
import { startOutboundCall } from "@/lib/routing";
import { ensureCredential } from "@/lib/telnyx";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const calls = await db.call.findMany({
    where: { orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
    orderBy: { startedAt: "desc" },
    take: 200,
    include: {
      phoneNumber: { select: { id: true, label: true } },
      user: { select: { name: true } },
      _count: { select: { transcript: true } },
    },
  });
  const remote = calls.map((c) => (c.direction === "INBOUND" ? c.fromNumber : c.toNumber));
  const contacts = await db.contact.findMany({ where: { orgId: ctx.orgId, phone: { in: remote } } });
  const names = new Map(contacts.map((c) => [c.phone, c.name]));
  return json(
    calls.map((c, i) => ({
      id: c.id,
      conversationId: c.conversationId,
      direction: c.direction,
      status: c.status,
      remote: remote[i],
      remoteName: names.get(remote[i]) ?? null,
      phoneNumber: c.phoneNumber,
      by: c.user?.name ?? null,
      startedAt: c.startedAt,
      answeredAt: c.answeredAt,
      endedAt: c.endedAt,
      hasRecording: Boolean(c.recordingId || c.recordingUrl),
      hasTranscript: c._count.transcript > 0,
      summary: c.summary || null,
    })),
  );
}

/**
 * Place an outbound call. The server rings the user's softphone, then dials the customer
 * from the chosen business number — the browser never picks its own caller ID.
 */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { phoneNumberId, to } = input;
  const toNumber = toE164(String(to ?? ""));
  if (!toNumber) return badRequest("Invalid phone number");
  if (!(await accessibleNumberIds(ctx)).includes(phoneNumberId)) return forbidden();
  const number = await db.phoneNumber.findUniqueOrThrow({ where: { id: phoneNumberId } });

  try {
    const user = await ensureCredential(ctx.user);
    const call = await startOutboundCall({
      orgId: ctx.orgId,
      userId: ctx.userId,
      sipUsername: user.sipUsername!,
      number,
      to: toNumber,
    });
    return json({ id: call.id, from: number.e164, to: toNumber });
  } catch (e) {
    console.error("Could not start call", e);
    return json({ error: e instanceof Error ? e.message : "Could not start call" }, { status: 502 });
  }
}
