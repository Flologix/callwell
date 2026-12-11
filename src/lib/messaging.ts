import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { toE164 } from "./phone";
import { touchConversation } from "./conversations";

type MessagePayload = {
  id: string;
  text?: string;
  from?: { phone_number?: string };
  to?: { phone_number?: string; status?: string }[];
  media?: { url: string }[];
};

export async function handleMessagingEvent(type: string, p: MessagePayload) {
  if (type === "message.received") return onInboundMessage(p);
  if (type === "message.sent" || type === "message.finalized") {
    const status = p.to?.[0]?.status;
    if (status) await db.message.updateMany({ where: { telnyxId: p.id }, data: { status } });
  }
}

async function onInboundMessage(p: MessagePayload) {
  const to = toE164(p.to?.[0]?.phone_number ?? "");
  const from = toE164(p.from?.phone_number ?? "");
  if (!to || !from) return;
  // Telnyx retries webhooks; skip ones we already stored
  if (await db.message.findUnique({ where: { telnyxId: p.id } })) return;
  const number = await db.phoneNumber.findUnique({ where: { e164: to } });
  if (!number) {
    console.warn(`Inbound SMS to unknown number ${to}`);
    return;
  }
  const conversation = await touchConversation(number.orgId, number.id, from, { unread: true });
  try {
    await db.message.create({
      data: {
        conversationId: conversation.id,
        direction: "INBOUND",
        body: (p.text ?? "").slice(0, 5000),
        // Only https links ever reach an <a href>; anything else (e.g. javascript:) is dropped
        mediaUrls: (p.media ?? []).map((m) => m.url).filter((u) => typeof u === "string" && u.startsWith("https://")),
        status: "received",
        telnyxId: p.id,
      },
    });
  } catch (e) {
    // Telnyx retried a webhook we already stored
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
  }
}
