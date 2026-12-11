import { accessibleNumberIds, badRequest, forbidden, getContext, json, readJson, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { toE164 } from "@/lib/phone";
import { startInternalCall, startOutboundCall } from "@/lib/routing";
import { EXTENSION_RE } from "@/lib/extensions";
import { ensureCredential } from "@/lib/telnyx";

export async function GET() {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const calls = await db.call.findMany({
    where: { orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
    orderBy: { startedAt: "desc" },
    take: 200,
    include: {
      phoneNumber: { select: { id: true, label: true } },
      user: { select: { name: true } },
      _count: { select: { transcript: true } },
    },
  });
  const remote = calls.map((c) => (c.direction === "INBOUND" ? c.fromNumber : c.toNumber));
  const contacts = await db.contact.findMany({ where: { orgId: ctx.orgId, phone: { in: remote } } });
  const names = new Map(contacts.map((c) => [c.phone, c.name]));
  // Internal calls show the other teammate's name
  const teammateIds = calls.filter((c) => c.internal).flatMap((c) => [c.userId, c.toUserId]).filter((x): x is string => Boolean(x));
  const teammates = new Map((await db.user.findMany({ where: { id: { in: teammateIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return json(
    calls.map((c, i) => ({
      id: c.id,
      conversationId: c.conversationId,
      direction: c.direction,
      status: c.status,
      remote: remote[i],
      remoteName: c.internal
        ? `${teammates.get((c.userId === ctx.userId ? c.toUserId : c.userId) ?? "") ?? "Teammate"} (internal)`
        : (names.get(remote[i]) ?? null),
      internal: c.internal,
      phoneNumber: c.phoneNumber,
      by: c.user?.name ?? null,
      startedAt: c.startedAt,
      answeredAt: c.answeredAt,
      endedAt: c.endedAt,
      hasRecording: Boolean(c.recordingId || c.recordingUrl),
      hasTranscript: c._count.transcript > 0,
      summary: c.summary || null,
    })),
  );
}

/**
 * Place an outbound call. The server rings the user's softphone, then dials the customer
 * from the chosen business number — the browser never picks its own caller ID.
 */
export async function POST(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const input = await readJson(req);
  if (!input) return badRequest("Invalid JSON body");
  const { phoneNumberId, to } = input;
  const raw = String(to ?? "").trim();
  if (!(await accessibleNumberIds(ctx)).includes(phoneNumberId)) return forbidden();
  const number = await db.phoneNumber.findUniqueOrThrow({ where: { id: phoneNumberId } });

  // A short number is a teammate's extension: browser-to-browser call inside the workspace
  if (EXTENSION_RE.test(raw)) {
    const callee = await db.membership.findFirst({ where: { orgId: ctx.orgId, extension: raw }, include: { user: true } });
    if (!callee) return badRequest(`No teammate has extension ${raw}`);
    if (callee.userId === ctx.userId) return badRequest("That's your own extension");
    if (!callee.user.sipUsername) return badRequest(`${callee.user.name} hasn't set up their phone yet`);
    try {
      const user = await ensureCredential(ctx.user);
      const call = await startInternalCall({
        orgId: ctx.orgId,
        userId: ctx.userId,
        sipUsername: user.sipUsername!,
        number,
        callee: { userId: callee.userId, name: callee.user.name, extension: raw },
      });
      return json({ id: call.id, from: number.e164, to: `ext ${raw}`, internal: true });
    } catch (e) {
      console.error("Could not start internal call", e);
      return json({ error: e instanceof Error ? e.message : "Could not start call" }, { status: 502 });
    }
  }

  const toNumber = toE164(raw);
  if (!toNumber) return badRequest("Invalid phone number");

  try {
    const user = await ensureCredential(ctx.user);
    const call = await startOutboundCall({
      orgId: ctx.orgId,
      userId: ctx.userId,
      sipUsername: user.sipUsername!,
      number,
      to: toNumber,
    });
    return json({ id: call.id, from: number.e164, to: toNumber });
  } catch (e) {
    console.error("Could not start call", e);
    return json({ error: e instanceof Error ? e.message : "Could not start call" }, { status: 502 });
  }
}
