import { accessibleNumberIds, badRequest, forbidden, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { toE164 } from "@/lib/phone";
import { touchConversation } from "@/lib/conversations";
import { callLabel } from "@/lib/labels";

export async function GET(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const ids = await accessibleNumberIds(ctx);
  const numberId = new URL(req.url).searchParams.get("numberId");
  const conversations = await db.conversation.findMany({
    where: { orgId: ctx.orgId, phoneNumberId: numberId && ids.includes(numberId) ? numberId : { in: ids } },
    orderBy: { lastActivityAt: "desc" },
    take: 100,
    include: {
      phoneNumber: { select: { id: true, label: true, e164: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1 },
      calls: { orderBy: { startedAt: "desc" }, take: 1 },
    },
  });
  const contacts = await db.contact.findMany({
    where: { orgId: ctx.orgId, phone: { in: conversations.map((c) => c.contactPhone) } },
  });
  const names = new Map(contacts.map((c) => [c.phone, c.name]));

  return json(
    conversations.map((c) => {
      const msg = c.messages[0];
      const call = c.calls[0];
      const preview =
        call && (!msg || call.startedAt > msg.createdAt)
          ? callLabel(call)
          : msg
            ? `${msg.direction === "OUTBOUND" ? "You: " : ""}${msg.body || "📎 Attachment"}`
            : "";
      return {
        id: c.id,
        contactPhone: c.contactPhone,
        contactName: names.get(c.contactPhone) ?? null,
        phoneNumber: c.phoneNumber,
        unreadCount: c.unreadCount,
        lastActivityAt: c.lastActivityAt,
        preview,
      };
    }),
  );
}

/** Start (or reopen) a thread with a number. */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { phoneNumberId, to } = input;
  const contactPhone = toE164(String(to ?? ""));
  if (!contactPhone) return badRequest("Invalid phone number");
  if (!(await accessibleNumberIds(ctx)).includes(phoneNumberId)) return forbidden();
  const conversation = await touchConversation(ctx.orgId, phoneNumberId, contactPhone);
  return json({ id: conversation.id });
}
