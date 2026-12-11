"use server";

import bcrypt from "bcryptjs";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { endSession, startSession } from "@/lib/auth";
import { clear, hit, isLimited } from "@/lib/rate-limit";
import { ensureExtensions } from "@/lib/extensions";

export type FormState = { error?: string } | undefined;

const WINDOW = 15 * 60_000;
const TOO_MANY = { error: "Too many attempts. Please wait 15 minutes and try again." };
// Compared against when the email doesn't exist, so response time doesn't reveal which emails have accounts
const DUMMY_HASH = bcrypt.hashSync("timing-equalizer", 10);

async function clientIp() {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown";
}

/** Open sign-up is off unless ALLOW_SIGNUP=true; the very first account can always be created. */
async function signupAllowed() {
  return process.env.ALLOW_SIGNUP === "true" || (await db.user.count()) === 0;
}

export async function signup(_: FormState, form: FormData): Promise<FormState> {
  const ipKey = `signup:ip:${await clientIp()}`;
  if (isLimited(ipKey, 5)) return TOO_MANY;
  if (!(await signupAllowed())) return { error: "Sign-ups are closed. Ask your workspace admin to add you." };

  const name = String(form.get("name") ?? "").trim();
  const orgName = String(form.get("orgName") ?? "").trim();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  if (!name || !orgName || !email) return { error: "All fields are required" };
  if (name.length > 100 || orgName.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email))
    return { error: "Please check your details" };
  if (password.length < 8 || password.length > 200) return { error: "Password must be 8–200 characters" };
  hit(ipKey, WINDOW);
  if (await db.user.findUnique({ where: { email } })) return { error: "An account with that email already exists" };

  const user = await db.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      memberships: { create: { role: "OWNER", org: { create: { name: orgName } } } },
    },
    include: { memberships: true },
  });
  await ensureExtensions(user.memberships[0].orgId);
  await startSession({ userId: user.id, orgId: user.memberships[0].orgId });
  redirect("/inbox");
}

export async function login(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  const password = String(form.get("password") ?? "").slice(0, 200);
  const emailKey = `login:email:${email}`;
  const ipKey = `login:ip:${await clientIp()}`;
  if (isLimited(emailKey, 5) || isLimited(ipKey, 20)) return TOO_MANY;

  const user = await db.user.findUnique({
    where: { email },
    include: { memberships: { orderBy: { createdAt: "asc" }, take: 1 } },
  });
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid) {
    hit(emailKey, WINDOW);
    hit(ipKey, WINDOW);
    return { error: "Invalid email or password" };
  }
  if (!user.memberships.length) return { error: "You are not a member of any organization" };
  clear(emailKey);
  await startSession({ userId: user.id, orgId: user.memberships[0].orgId });
  redirect("/inbox");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
