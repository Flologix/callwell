import { badRequest, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { toE164 } from "@/lib/phone";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  return json(await db.contact.findMany({ where: { orgId: ctx.orgId }, orderBy: { name: "asc" } }));
}

/** Create or update a contact (matched by phone number). */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const body = input;
  const name = String(body.name ?? "").trim();
  const phone = toE164(String(body.phone ?? ""));
  const notes = body.notes ? String(body.notes) : null;
  if (!name || !phone) return badRequest("Name and a valid phone number are required");
  if (name.length > 100 || (notes?.length ?? 0) > 1000) return badRequest("Name or notes too long");
  const contact = await db.contact.upsert({
    where: { orgId_phone: { orgId: ctx.orgId, phone } },
    create: { orgId: ctx.orgId, name, phone, notes },
    update: { name, notes },
  });
  return json(contact);
}
