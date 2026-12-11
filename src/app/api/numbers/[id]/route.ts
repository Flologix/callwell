import type { Prisma } from "@prisma/client";
import { badRequest, forbidden, getContext, isAdmin, json, notFound, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { parseMenuOptions } from "@/lib/extensions";

/**
 * Rename a number, set who it rings (empty userIds = everyone), and/or set the Telnyx AI Assistant
 * that answers when nobody picks up (empty string = back to voicemail).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!isAdmin(ctx.role)) return forbidden();
  const { id } = await params;
  const number = await db.phoneNumber.findFirst({ where: { id, orgId: ctx.orgId } });
  if (!number) return notFound();

  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { label, userIds, aiAssistantId, menu } = input as {
    label?: string;
    userIds?: string[];
    aiAssistantId?: string;
    menu?: { enabled?: unknown; greeting?: unknown; options?: unknown };
  };
  if ((label?.length ?? 0) > 60) return badRequest("Label is too long");
  if (aiAssistantId !== undefined && (typeof aiAssistantId !== "string" || !/^[\w.:-]{0,100}$/.test(aiAssistantId)))
    return badRequest("Invalid AI assistant id");
  if (userIds !== undefined && (!Array.isArray(userIds) || userIds.length > 500 || !userIds.every((u) => typeof u === "string")))
    return badRequest("Invalid userIds");
  let menuData: { menuEnabled: boolean; menuGreeting: string | null; menuOptions: Prisma.InputJsonValue } | null = null;
  if (menu !== undefined) {
    const options = parseMenuOptions(menu?.options ?? []);
    const greeting = typeof menu?.greeting === "string" ? menu.greeting.trim() : "";
    if (!options || greeting.length > 500 || typeof menu?.enabled !== "boolean") return badRequest("Invalid phone menu");
    // Only people in this workspace can be rung from its menu
    const allowed = new Set(
      (await db.membership.findMany({ where: { orgId: ctx.orgId }, select: { userId: true } })).map((m) => m.userId),
    );
    const cleaned = options.map((o) => ({ ...o, userIds: o.userIds.filter((u) => allowed.has(u)) }));
    menuData = { menuEnabled: menu.enabled, menuGreeting: greeting || null, menuOptions: cleaned };
  }
  await db.$transaction(async (tx) => {
    if (menuData) await tx.phoneNumber.update({ where: { id }, data: menuData });
    if (label?.trim()) await tx.phoneNumber.update({ where: { id }, data: { label: label.trim() } });
    if (aiAssistantId !== undefined)
      await tx.phoneNumber.update({ where: { id }, data: { aiAssistantId: aiAssistantId.trim() || null } });
    if (Array.isArray(userIds)) {
      const members = await tx.membership.findMany({ where: { orgId: ctx.orgId, userId: { in: userIds } } });
      await tx.numberAssignment.deleteMany({ where: { phoneNumberId: id } });
      await tx.numberAssignment.createMany({ data: members.map((m) => ({ phoneNumberId: id, userId: m.userId })) });
    }
  });
  return json({ ok: true });
}
