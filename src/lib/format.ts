// Client-side display helpers.

export function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function duration(from: string, to: string) {
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type CallLike = {
  direction: "INBOUND" | "OUTBOUND";
  status: string;
  answeredAt: string | null;
  endedAt: string | null;
  by: string | null;
};

export function callSummary(c: CallLike) {
  const dir = c.direction === "INBOUND" ? "Incoming" : "Outgoing";
  switch (c.status) {
    case "MISSED":
      return "Missed call";
    case "VOICEMAIL":
      return "Voicemail";
    case "AI_HANDLED":
      return "Answered by AI assistant";
    case "NO_ANSWER":
      return `${dir} call · no answer`;
    case "RINGING":
      return `${dir} call · ringing`;
    case "IN_PROGRESS":
      return `${dir} call · in progress${c.by ? ` with ${c.by}` : ""}`;
    default:
      return `${dir} call${c.answeredAt && c.endedAt ? ` · ${duration(c.answeredAt, c.endedAt)}` : ""}${c.by ? ` · ${c.by}` : ""}`;
  }
}
