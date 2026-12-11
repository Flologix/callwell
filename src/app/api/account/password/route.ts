import bcrypt from "bcryptjs";
import { badRequest, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { hit, isLimited } from "@/lib/rate-limit";

/** Change the signed-in user's password. Requires the current one. */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const key = `password:${ctx.userId}`;
  if (isLimited(key, 5)) return json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });

  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const current = String(input.currentPassword ?? "");
  const next = String(input.newPassword ?? "");
  if (next.length < 12 || next.length > 200) return badRequest("New password must be 12–200 characters");
  if (next === current) return badRequest("New password must be different");

  if (!(await bcrypt.compare(current.slice(0, 200), ctx.user.passwordHash))) {
    hit(key, 15 * 60_000);
    return badRequest("Current password is incorrect");
  }
  await db.user.update({ where: { id: ctx.userId }, data: { passwordHash: await bcrypt.hash(next, 10) } });
  return json({ ok: true });
}
