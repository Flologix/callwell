"use client";

import { useState } from "react";
import { ChevronDown, FileText, Sparkles } from "lucide-react";
import { api } from "@/lib/fetcher";
import { formatPhone } from "@/lib/phone";

type Detail = {
  agentName: string | null;
  contactName: string | null;
  remote: string;
  transcript: { id: string; speaker: string; text: string; createdAt: string }[];
};

/** Claude's summary of a call plus its expandable, speaker-labelled transcript. */
export function CallDetails({ callId, summary, hasTranscript }: { callId: string; summary: string | null; hasTranscript: boolean }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();

  if (!summary && !hasTranscript) return null;

  const toggle = async () => {
    setOpen(!open);
    if (!detail && !open) {
      try {
        setDetail(await api<Detail>(`/api/calls/${callId}`));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  return (
    <div className="mt-3 space-y-2 text-left">
      {summary && (
        <div className="rounded-xl bg-brand-soft/60 px-3 py-2.5">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-brand">
            <Sparkles size={13} /> Summary
          </p>
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{summary}</p>
        </div>
      )}
      {hasTranscript && (
        <button onClick={toggle} className="flex items-center gap-1.5 text-xs font-medium text-muted hover:text-fg">
          <FileText size={13} /> {open ? "Hide transcript" : "Show transcript"}
          <ChevronDown size={13} className={`transition ${open ? "rotate-180" : ""}`} />
        </button>
      )}
      {open && (
        <div className="max-h-72 space-y-2 overflow-y-auto rounded-xl border bg-bg p-3">
          {error && <p className="text-xs text-danger">{error}</p>}
          {!detail && !error && <p className="text-xs text-subtle">Loading…</p>}
          {detail?.transcript.map((s) => {
            const agent = s.speaker === "agent";
            return (
              <p key={s.id} className="text-sm">
                <span className={`mr-1.5 font-semibold ${agent ? "text-brand" : ""}`}>
                  {agent ? detail.agentName ?? "Agent" : detail.contactName ?? formatPhone(detail.remote)}:
                </span>
                {s.text}
              </p>
            );
          })}
        </div>
      )}
    </div>
  );
}
