import { accessibleNumberIds, badRequest, getContext, json, notFound, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { touchConversation } from "@/lib/conversations";
import { sendSms } from "@/lib/telnyx";

export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { conversationId, body } = input;
  const text = String(body ?? "").trim();
  if (!text) return badRequest("Message is empty");
  if (text.length > 1600) return badRequest("Message is too long (1600 characters max)");

  const conversation = await db.conversation.findFirst({
    where: { id: conversationId, orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
    include: { phoneNumber: true },
  });
  if (!conversation) return notFound();

  let telnyxId: string | null = null;
  let error: string | null = null;
  try {
    telnyxId = (await sendSms(conversation.phoneNumber.e164, conversation.contactPhone, text)).id;
  } catch (e) {
    error = e instanceof Error ? e.message : "Send failed";
  }

  const message = await db.message.create({
    data: {
      conversationId,
      direction: "OUTBOUND",
      body: text,
      mediaUrls: [],
      status: error ? "failed" : "queued",
      telnyxId,
      sentByUserId: ctx.userId,
    },
  });
  await touchConversation(ctx.orgId, conversation.phoneNumberId, conversation.contactPhone);
  return json({ message, error }, { status: error ? 502 : 200 });
}
