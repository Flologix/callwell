"use client";

import Link from "next/link";
import { useState } from "react";
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Voicemail } from "lucide-react";
import { CallDetails } from "@/components/CallDetails";
import { useSoftphone } from "@/components/Softphone";
import { Avatar, Badge, Button, Card, EmptyState, PageHeader } from "@/components/ui";
import { usePolling } from "@/lib/fetcher";
import { formatPhone } from "@/lib/phone";
import { callSummary } from "@/lib/format";

type CallRow = {
  id: string;
  conversationId: string | null;
  internal: boolean;
  direction: "INBOUND" | "OUTBOUND";
  status: string;
  remote: string;
  remoteName: string | null;
  phoneNumber: { id: string; label: string };
  by: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  hasRecording: boolean;
  hasTranscript: boolean;
  summary: string | null;
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "missed", label: "Missed" },
  { key: "voicemail", label: "Voicemail" },
] as const;

export default function CallsPage() {
  const { dial } = useSoftphone();
  const { data, error } = usePolling<CallRow[]>("/api/calls", 5000);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");

  const rows = data?.filter((c) =>
    filter === "missed" ? c.status === "MISSED" || c.status === "VOICEMAIL" : filter === "voicemail" ? c.status === "VOICEMAIL" : true,
  );

  return (
    <div className="h-full overflow-y-auto px-8 py-8">
      <div className="mx-auto max-w-4xl">
        <PageHeader
          title="Calls"
          description="Every call across your team's numbers."
          actions={
            <div className="flex rounded-lg bg-surface-2 p-1">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    filter === f.key ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          }
        />
        {error && <p className="mb-4 text-sm text-danger">{error}</p>}
        <Card>
          {rows?.length === 0 ? (
            <EmptyState icon={<Phone size={22} />} title="No calls yet" description="Calls you make and receive will show up here." />
          ) : (
            <div className="divide-y">
              {rows?.map((c) => {
                const missed = c.status === "MISSED" || c.status === "VOICEMAIL";
                const Icon = c.status === "VOICEMAIL" ? Voicemail : missed ? PhoneMissed : c.direction === "INBOUND" ? PhoneIncoming : PhoneOutgoing;
                return (
                  <div key={c.id} className="flex items-start gap-4 px-5 py-4">
                    <Avatar name={c.remoteName ?? "#"} size={40} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {c.conversationId ? (
                          <Link href={`/inbox?c=${c.conversationId}`} className="truncate font-medium hover:underline">
                            {c.remoteName ?? formatPhone(c.remote)}
                          </Link>
                        ) : (
                          <span className="truncate font-medium">{c.remoteName ?? c.remote}</span>
                        )}
                        <Badge>{c.phoneNumber.label}</Badge>
                      </div>
                      <p className={`mt-0.5 flex items-center gap-1.5 text-sm ${missed ? "text-danger" : "text-muted"}`}>
                        <Icon size={14} /> {callSummary(c)}
                      </p>
                      {c.hasRecording && <audio controls preload="none" src={`/api/recordings/${c.id}`} className="mt-2 h-9 w-full max-w-sm" />}
                      <CallDetails callId={c.id} summary={c.summary} hasTranscript={c.hasTranscript} />
                    </div>
                    <span className="hidden text-sm text-subtle sm:block">
                      {new Date(c.startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    </span>
                    <Button variant="secondary" size="sm" onClick={() => dial(c.internal ? c.remote.replace(/\D/g, "") : c.remote, c.phoneNumber.id).catch((e) => alert(e.message))}>
                      <Phone size={14} /> Call
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
