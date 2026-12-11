import { badRequest, canManageTelephony, forbidden, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { toE164 } from "@/lib/phone";
import { claimNumber, orderNumber } from "@/lib/telnyx";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const numbers = await db.phoneNumber.findMany({
    where: { orgId: ctx.orgId },
    orderBy: { createdAt: "asc" },
    include: { assignments: { select: { userId: true } } },
  });
  return json(
    numbers.map((n) => ({
      id: n.id,
      e164: n.e164,
      label: n.label,
      aiAssistantId: n.aiAssistantId,
      menu: { enabled: n.menuEnabled, greeting: n.menuGreeting ?? "", options: n.menuOptions ?? [] },
      userIds: n.assignments.map((a) => a.userId),
    })),
  );
}

/**
 * Add a number to the organization:
 *  - mode "claim": a number already bought on the Telnyx account
 *  - mode "order": buy it now (from /api/numbers/search results)
 */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!canManageTelephony(ctx)) return forbidden();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { mode, phoneNumber, label } = input;
  const e164 = toE164(String(phoneNumber ?? ""));
  if (!e164) return badRequest("Invalid phone number");
  if (String(label ?? "").length > 60) return badRequest("Label is too long");
  if (await db.phoneNumber.findUnique({ where: { e164 } })) return badRequest("That number is already in use");

  try {
    let telnyxId: string | null = null;
    if (mode === "order") await orderNumber(e164);
    else telnyxId = await claimNumber(e164);
    const number = await db.phoneNumber.create({
      data: { orgId: ctx.orgId, e164, label: String(label || "Main line"), telnyxId },
    });
    return json(number);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Failed" }, { status: 502 });
  }
}
