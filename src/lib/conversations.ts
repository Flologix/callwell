import "server-only";
import { db } from "./db";

/** Find-or-create the thread for (business number, outside party) and bump its activity. */
export function touchConversation(
  orgId: string,
  phoneNumberId: string,
  contactPhone: string,
  opts: { unread?: boolean } = {},
) {
  return db.conversation.upsert({
    where: { phoneNumberId_contactPhone: { phoneNumberId, contactPhone } },
    create: { orgId, phoneNumberId, contactPhone, unreadCount: opts.unread ? 1 : 0 },
    update: {
      lastActivityAt: new Date(),
      ...(opts.unread ? { unreadCount: { increment: 1 } } : {}),
    },
  });
}
