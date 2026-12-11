import { accessibleNumberIds, getContext, json, notFound, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";

/** A call's live status (polled by the softphone during outbound calls), summary and transcript. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const { id } = await params;
  const call = await db.call.findFirst({
    where: { id, orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
    include: {
      user: { select: { name: true } },
      transcript: { orderBy: { createdAt: "asc" }, select: { id: true, speaker: true, text: true, createdAt: true } },
    },
  });
  if (!call) return notFound();
  const remote = call.direction === "INBOUND" ? call.fromNumber : call.toNumber;
  const contact = await db.contact.findUnique({ where: { orgId_phone: { orgId: ctx.orgId, phone: remote } } });
  return json({
    id: call.id,
    status: call.status,
    direction: call.direction,
    answeredAt: call.answeredAt,
    endedAt: call.endedAt,
    summary: call.summary || null,
    agentName: call.user?.name ?? null,
    contactName: contact?.name ?? null,
    remote,
    transcript: call.transcript,
  });
}
