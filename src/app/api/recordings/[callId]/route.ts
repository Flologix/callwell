import { NextResponse } from "next/server";
import { accessibleNumberIds, getContext, notFound, unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { recordingDownloadUrl } from "@/lib/telnyx";

/** Telnyx download links expire after a few minutes, so fetch a fresh one on every play. */
export async function GET(_: Request, { params }: { params: Promise<{ callId: string }> }) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  const { callId } = await params;
  const call = await db.call.findFirst({
    where: { id: callId, orgId: ctx.orgId, phoneNumberId: { in: await accessibleNumberIds(ctx) } },
  });
  if (!call) return notFound();
  const url = (call.recordingId && (await recordingDownloadUrl(call.recordingId))) || call.recordingUrl;
  return url?.startsWith("https://") ? NextResponse.redirect(url) : notFound();
}
