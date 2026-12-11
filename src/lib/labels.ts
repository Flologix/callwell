import type { Call } from "@prisma/client";

export function callLabel(call: Pick<Call, "direction" | "status">) {
  switch (call.status) {
    case "MISSED":
      return "Missed call";
    case "VOICEMAIL":
      return "Voicemail";
    case "AI_HANDLED":
      return "Answered by AI assistant";
    case "NO_ANSWER":
      return "No answer";
    case "RINGING":
      return call.direction === "INBOUND" ? "Incoming call…" : "Calling…";
    case "IN_PROGRESS":
      return "Call in progress";
    default:
      return call.direction === "INBOUND" ? "Incoming call" : "Outgoing call";
  }
}
