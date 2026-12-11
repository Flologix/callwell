import { accessibleNumbers, getContext, json, unauthorized } from "@/lib/auth";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const numbers = await accessibleNumbers(ctx);
  return json({
    user: { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email },
    org: { id: ctx.org.id, name: ctx.org.name },
    role: ctx.role,
    numbers: numbers.map((n) => ({ id: n.id, e164: n.e164, label: n.label })),
  });
}
