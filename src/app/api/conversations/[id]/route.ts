import { accessibleNumberIds, getContext, json, notFound, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";

/** A thread's full timeline: texts and calls interleaved. Opening it marks it read. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const { id } = await params;
  const conversation = await db.conversation.findFirst({
    where: { id, orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
    include: {
      phoneNumber: { select: { id: true, label: true, e164: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 200, include: { sentBy: { select: { name: true } } } },
      calls: {
        orderBy: { startedAt: "desc" },
        take: 100,
        include: { user: { select: { name: true } }, _count: { select: { transcript: true } } },
      },
    },
  });
  if (!conversation) return notFound();
  if (conversation.unreadCount) await db.conversation.update({ where: { id }, data: { unreadCount: 0 } });

  const contact = await db.contact.findUnique({
    where: { orgId_phone: { orgId: ctx.orgId, phone: conversation.contactPhone } },
  });
  const timeline = [
    ...conversation.messages.map((m) => ({
      kind: "message" as const,
      id: m.id,
      at: m.createdAt,
      direction: m.direction,
      body: m.body,
      mediaUrls: m.mediaUrls,
      status: m.status,
      by: m.sentBy?.name ?? null,
    })),
    ...conversation.calls.map((c) => ({
      kind: "call" as const,
      id: c.id,
      at: c.startedAt,
      direction: c.direction,
      status: c.status,
      answeredAt: c.answeredAt,
      endedAt: c.endedAt,
      hasRecording: Boolean(c.recordingId || c.recordingUrl),
      hasTranscript: c._count.transcript > 0,
      summary: c.summary || null,
      by: c.user?.name ?? null,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  return json({
    id: conversation.id,
    contactPhone: conversation.contactPhone,
    contactName: contact?.name ?? null,
    phoneNumber: conversation.phoneNumber,
    timeline,
  });
}
