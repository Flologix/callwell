"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Inbox as InboxIcon, MessageSquare, Paperclip, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Plus, Search, Send, Voicemail, X } from "lucide-react";
import { CallDetails } from "@/components/CallDetails";
import { useSoftphone } from "@/components/Softphone";
import { Avatar, Button, EmptyState, Input, Select } from "@/components/ui";
import { api, usePolling } from "@/lib/fetcher";
import { formatPhone } from "@/lib/phone";
import { callSummary, timeAgo } from "@/lib/format";

type NumberRef = { id: string; label: string; e164: string };

type ConversationRow = {
  id: string;
  contactPhone: string;
  contactName: string | null;
  phoneNumber: NumberRef;
  unreadCount: number;
  lastActivityAt: string;
  preview: string;
};

type TimelineItem =
  | {
      kind: "message";
      id: string;
      at: string;
      direction: "INBOUND" | "OUTBOUND";
      body: string;
      mediaUrls: string[];
      status: string;
      by: string | null;
    }
  | {
      kind: "call";
      id: string;
      at: string;
      direction: "INBOUND" | "OUTBOUND";
      status: string;
      answeredAt: string | null;
      endedAt: string | null;
      hasRecording: boolean;
      hasTranscript: boolean;
      summary: string | null;
      by: string | null;
    };

type Thread = {
  id: string;
  contactPhone: string;
  contactName: string | null;
  phoneNumber: NumberRef;
  timeline: TimelineItem[];
};

export function Inbox() {
  const router = useRouter();
  const selected = useSearchParams().get("c");
  const { numbers } = useSoftphone();
  const [numberFilter, setNumberFilter] = useState("");
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const list = usePolling<ConversationRow[]>(`/api/conversations${numberFilter ? `?numberId=${numberFilter}` : ""}`);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list.data;
    const digits = q.replace(/\D/g, "");
    return list.data?.filter(
      (c) => c.contactName?.toLowerCase().includes(q) || (digits && c.contactPhone.includes(digits)) || c.preview.toLowerCase().includes(q),
    );
  }, [list.data, query]);

  const select = (id: string) => {
    setComposing(false);
    router.push(`/inbox?c=${id}`);
  };

  return (
    <div className="flex h-full">
      <section className="flex w-[340px] shrink-0 flex-col border-r bg-surface">
        <div className="space-y-3 border-b p-4">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold tracking-tight">Inbox</h1>
            <Button size="sm" onClick={() => setComposing(true)} disabled={!numbers.length}>
              <Plus size={16} /> New
            </Button>
          </div>
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="h-9 pl-9" />
          </div>
          {numbers.length > 1 && (
            <Select value={numberFilter} onChange={(e) => setNumberFilter(e.target.value)} className="h-9">
              <option value="">All inboxes</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label} · {formatPhone(n.e164)}
                </option>
              ))}
            </Select>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          {!numbers.length ? (
            <EmptyState icon={<Phone size={22} />} title="No phone numbers yet" description="An admin can add or buy a number in Settings." />
          ) : rows?.length === 0 ? (
            <EmptyState icon={<InboxIcon size={22} />} title={query ? "No matches" : "Inbox zero"} description={query ? undefined : "New texts and calls will show up here."} />
          ) : (
            rows?.map((c) => (
              <button
                key={c.id}
                onClick={() => select(c.id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition ${
                  selected === c.id ? "bg-brand-soft" : "hover:bg-surface-2"
                }`}
              >
                <Avatar name={c.contactName ?? "#"} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`truncate text-sm ${c.unreadCount ? "font-semibold" : "font-medium"}`}>
                      {c.contactName ?? formatPhone(c.contactPhone)}
                    </span>
                    <span className="shrink-0 text-xs text-subtle">{timeAgo(c.lastActivityAt)}</span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <span className={`truncate text-sm ${c.unreadCount ? "text-fg" : "text-muted"}`}>{c.preview}</span>
                    {c.unreadCount > 0 && (
                      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-fg">
                        {c.unreadCount}
                      </span>
                    )}
                  </div>
                  {numbers.length > 1 && <span className="mt-1 block text-[11px] text-subtle">{c.phoneNumber.label}</span>}
                </div>
              </button>
            ))
          )}
        </div>
      </section>

      <section className="flex min-w-0 flex-1 flex-col">
        {composing ? (
          <NewConversation
            numbers={numbers}
            onCancel={() => setComposing(false)}
            onCreated={(id) => {
              list.refresh();
              select(id);
            }}
          />
        ) : selected ? (
          <ThreadView key={selected} id={selected} onActivity={list.refresh} />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState icon={<MessageSquare size={22} />} title="Select a conversation" description="Or start a new one to text or call someone." />
          </div>
        )}
      </section>
    </div>
  );
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function ThreadView({ id, onActivity }: { id: string; onActivity: () => void }) {
  const { dial } = useSoftphone();
  const thread = usePolling<Thread>(`/api/conversations/${id}`, 3000);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const bottom = useRef<HTMLDivElement>(null);
  const t = thread.data;

  // Braces matter: scrollIntoView() returns a Promise in newer browsers, and effects may only return a cleanup
  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [t?.timeline.length]);

  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    setError(undefined);
    try {
      await api("/api/messages", { body: { conversationId: id, body: text } });
      setText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
      thread.refresh();
      onActivity();
    }
  };

  const call = () => t && dial(t.contactPhone, t.phoneNumber.id).catch((e) => setError(e.message));

  if (!t) return <div className="p-8 text-sm text-muted">{thread.error ?? "Loading…"}</div>;

  const title = t.contactName ?? formatPhone(t.contactPhone);

  return (
    <>
      <header className="flex items-center gap-3 border-b bg-surface px-6 py-3.5">
        <Avatar name={t.contactName ?? "#"} size={38} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{title}</p>
          <p className="truncate text-xs text-muted">
            {t.contactName && `${formatPhone(t.contactPhone)} · `}via {t.phoneNumber.label} {formatPhone(t.phoneNumber.e164)}
          </p>
        </div>
        <Button variant="success" size="sm" onClick={call}>
          <Phone size={15} /> Call
        </Button>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-1.5">
          {t.timeline.length === 0 && (
            <EmptyState icon={<MessageSquare size={22} />} title={`Start the conversation with ${title}`} description="Send a text below or give them a call." />
          )}
          {t.timeline.map((item, i) => {
            const prev = t.timeline[i - 1];
            const newDay = !prev || new Date(prev.at).toDateString() !== new Date(item.at).toDateString();
            return (
              <div key={item.id}>
                {newDay && (
                  <div className="my-5 flex items-center gap-3 text-xs font-medium text-subtle">
                    <span className="h-px flex-1 bg-line" />
                    {dayLabel(item.at)}
                    <span className="h-px flex-1 bg-line" />
                  </div>
                )}
                {item.kind === "message" ? <MessageBubble item={item} /> : <CallEvent item={item} />}
              </div>
            );
          })}
          <div ref={bottom} />
        </div>
      </div>

      <footer className="border-t bg-surface px-6 py-4">
        <div className="mx-auto max-w-3xl">
          {error && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
          <div className="flex items-end gap-2 rounded-2xl border bg-surface p-2 transition focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/15">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              placeholder={`Message ${title}`}
              className="max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-subtle"
            />
            <Button size="sm" onClick={send} disabled={sending || !text.trim()} className="h-9 w-9 px-0" aria-label="Send">
              <Send size={16} />
            </Button>
          </div>
          <p className="mt-1.5 text-[11px] text-subtle">Enter to send · Shift+Enter for a new line</p>
        </div>
      </footer>
    </>
  );
}

function MessageBubble({ item }: { item: Extract<TimelineItem, { kind: "message" }> }) {
  const out = item.direction === "OUTBOUND";
  const failed = item.status === "failed" || item.status.includes("fail");
  return (
    <div className={`flex ${out ? "justify-end" : ""}`}>
      <div className={`max-w-[70%] ${out ? "items-end" : "items-start"} flex flex-col`}>
        <div
          className={`rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap ${
            out ? "rounded-br-md bg-brand text-brand-fg" : "rounded-bl-md border bg-surface"
          } ${failed ? "opacity-60" : ""}`}
        >
          {item.body}
          {item.mediaUrls.map((url) => (
            <a key={url} href={url} target="_blank" rel="noreferrer" className="mt-1 flex items-center gap-1 text-sm underline">
              <Paperclip size={13} /> Attachment
            </a>
          ))}
        </div>
        <p className={`mt-1 px-1 text-[11px] ${failed ? "text-danger" : "text-subtle"}`}>
          {out && item.by && `${item.by} · `}
          {time(item.at)}
          {out && ` · ${failed ? "Failed to send" : item.status}`}
        </p>
      </div>
    </div>
  );
}

function CallEvent({ item }: { item: Extract<TimelineItem, { kind: "call" }> }) {
  const missed = item.status === "MISSED" || item.status === "VOICEMAIL";
  const Icon = item.status === "VOICEMAIL" ? Voicemail : missed ? PhoneMissed : item.direction === "INBOUND" ? PhoneIncoming : PhoneOutgoing;
  return (
    <div className="my-3 flex justify-center">
      <div className={`w-full rounded-2xl border bg-surface px-4 py-3 ${item.summary || item.hasTranscript ? "max-w-lg" : "max-w-sm"}`}>
        <div className="flex items-center gap-3">
          <span className={`flex h-9 w-9 items-center justify-center rounded-full ${missed ? "bg-danger/12 text-danger" : "bg-surface-2 text-muted"}`}>
            <Icon size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{callSummary(item)}</p>
            <p className="text-xs text-subtle">{time(item.at)}</p>
          </div>
        </div>
        {item.hasRecording && <audio controls preload="none" src={`/api/recordings/${item.id}`} className="mt-3 h-9 w-full" />}
        <CallDetails callId={item.id} summary={item.summary} hasTranscript={item.hasTranscript} />
      </div>
    </div>
  );
}

function NewConversation({
  numbers,
  onCancel,
  onCreated,
}: {
  numbers: NumberRef[];
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const [to, setTo] = useState("");
  const [fromId, setFromId] = useState(numbers[0]?.id ?? "");
  const [error, setError] = useState<string>();

  const create = async () => {
    try {
      const { id } = await api<{ id: string }>("/api/conversations", { body: { phoneNumberId: fromId, to } });
      onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <header className="flex items-center justify-between border-b bg-surface px-6 py-4">
        <h2 className="font-semibold">New conversation</h2>
        <button onClick={onCancel} className="rounded-lg p-1.5 text-subtle hover:bg-surface-2 hover:text-fg" aria-label="Close">
          <X size={18} />
        </button>
      </header>
      <div className="max-w-md space-y-4 p-6">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">From</span>
          <Select value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label} · {formatPhone(n.e164)}
              </option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">To</span>
          <Input value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} placeholder="(555) 123-4567" autoFocus />
        </label>
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex gap-2">
          <Button onClick={create}>Start conversation</Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </>
  );
}
