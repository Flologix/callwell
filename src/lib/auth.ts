import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { Role } from "@prisma/client";
import { db } from "./db";
import { SESSION_COOKIE, SESSION_MAX_AGE, signSession, verifySession, type Session } from "./jwt";

export async function startSession(session: Session) {
  (await cookies()).set(SESSION_COOKIE, await signSession(session), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** The signed-in user, their current organization and role — or null. */
export async function getContext() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;
  if (!session) return null;
  const membership = await db.membership.findUnique({
    where: { userId_orgId: { userId: session.userId, orgId: session.orgId } },
    include: { user: true, org: true },
  });
  if (!membership) return null;
  return {
    userId: membership.userId,
    orgId: membership.orgId,
    role: membership.role,
    user: membership.user,
    org: membership.org,
  };
}

export type Context = NonNullable<Awaited<ReturnType<typeof getContext>>>;

export const isAdmin = (role: Role) => role === "OWNER" || role === "ADMIN";

/** Numbers the user may see: admins see all; members see numbers assigned to them or shared with everyone. */
export async function accessibleNumbers(ctx: Context) {
  return db.phoneNumber.findMany({
    where: isAdmin(ctx.role)
      ? { orgId: ctx.orgId }
      : {
          orgId: ctx.orgId,
          OR: [{ assignments: { none: {} } }, { assignments: { some: { userId: ctx.userId } } }],
        },
    orderBy: { createdAt: "asc" },
  });
}

export async function accessibleNumberIds(ctx: Context) {
  return (await accessibleNumbers(ctx)).map((n) => n.id);
}

/** Parse a JSON object body; null if it's missing or malformed. */
export async function readJson(req: Request): Promise<Record<string, any> | null> {
  try {
    const value = await req.json();
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Buying/claiming numbers spends money on the shared Telnyx account. When PLATFORM_ADMIN_EMAILS
 * is set (SaaS mode), only those people may do it; otherwise any workspace admin can.
 */
export function canManageTelephony(ctx: Context) {
  const allow = process.env.PLATFORM_ADMIN_EMAILS?.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return isAdmin(ctx.role) && (!allow?.length || allow.includes(ctx.user.email.toLowerCase()));
}

export const json = (data: unknown, init?: ResponseInit) => NextResponse.json(data, init);
export const unauthorized = () => json({ error: "Unauthorized" }, { status: 401 });
export const forbidden = () => json({ error: "Forbidden" }, { status: 403 });
export const notFound = () => json({ error: "Not found" }, { status: 404 });
export const badRequest = (error: string) => json({ error }, { status: 400 });
