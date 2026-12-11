import { Prisma } from "@prisma/client";
import { badRequest, forbidden, getContext, isAdmin, json, notFound, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { EXTENSION_RE } from "@/lib/extensions";

/** Change a teammate's extension (admins only). */
export async function PATCH(req: Request, { params }: { params: Promise<{ userId: string }> }) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!isAdmin(ctx.role)) return forbidden();
  const { userId } = await params;
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const extension = String(input.extension ?? "").trim();
  if (!EXTENSION_RE.test(extension)) return badRequest("Extensions are 2–4 digits");

  const membership = await db.membership.findUnique({ where: { userId_orgId: { userId, orgId: ctx.orgId } } });
  if (!membership) return notFound();
  try {
    await db.membership.update({ where: { id: membership.id }, data: { extension } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return badRequest(`Extension ${extension} is taken`);
    throw e;
  }
  return json({ ok: true });
}
