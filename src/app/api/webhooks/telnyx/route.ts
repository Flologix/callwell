import { NextResponse } from "next/server";
import { verifyWebhook } from "@/lib/telnyx";
import { handleVoiceEvent } from "@/lib/routing";
import { handleMessagingEvent } from "@/lib/messaging";

// Point both the Call Control app and the messaging profile at this URL.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhook(raw, req.headers.get("telnyx-signature-ed25519"), req.headers.get("telnyx-timestamp"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event;
  try {
    event = JSON.parse(raw)?.data;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const type: string = event?.event_type ?? "";
  try {
    if (type.startsWith("call.")) await handleVoiceEvent(type, event.payload);
    else if (type.startsWith("message.")) await handleMessagingEvent(type, event.payload);
  } catch (e) {
    // Log and still 200 so Telnyx doesn't retry into the same failure
    console.error(`Webhook ${type} failed`, e);
  }
  return NextResponse.json({ ok: true });
}
