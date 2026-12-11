import bcrypt from "bcryptjs";
import { badRequest, forbidden, getContext, isAdmin, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureExtensions } from "@/lib/extensions";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  await ensureExtensions(ctx.orgId);
  const members = await db.membership.findMany({
    where: { orgId: ctx.orgId },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { id: true, name: true, email: true, sipUsername: true } } },
  });
  return json(
    members.map((m) => ({
      userId: m.user.id,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      extension: m.extension,
      softphoneReady: Boolean(m.user.sipUsername),
    })),
  );
}

/** Add a teammate. Creates the user with a temporary password if they don't exist yet. */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!isAdmin(ctx.role)) return forbidden();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const body = input;
  const email = String(body.email ?? "").trim().toLowerCase();
  const name = String(body.name ?? "").trim();
  const role = body.role === "ADMIN" ? "ADMIN" : "MEMBER";
  if (!email || !name) return badRequest("Name and email are required");
  if (name.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return badRequest("Invalid name or email");

  let user = await db.user.findUnique({ where: { email } });
  if (!user) {
    const password = String(body.password ?? "");
    if (password.length < 8) return badRequest("Temporary password must be at least 8 characters");
    user = await db.user.create({ data: { email, name, passwordHash: await bcrypt.hash(password, 10) } });
  }
  await db.membership.upsert({
    where: { userId_orgId: { userId: user.id, orgId: ctx.orgId } },
    create: { userId: user.id, orgId: ctx.orgId, role },
    update: {},
  });
  await ensureExtensions(ctx.orgId);
  return json({ ok: true });
}
