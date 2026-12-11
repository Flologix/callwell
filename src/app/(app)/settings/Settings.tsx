"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Check, KeyRound, Link2, Phone, Search, ShoppingCart, UserPlus } from "lucide-react";
import { useSoftphone } from "@/components/Softphone";
import { Avatar, Badge, Button, Card, Input, PageHeader, Select } from "@/components/ui";
import { api, usePolling } from "@/lib/fetcher";
import { formatPhone } from "@/lib/phone";

type NumberRow = { id: string; e164: string; label: string; aiAssistantId: string | null; userIds: string[] };
type Member = { userId: string; name: string; email: string; role: string; softphoneReady: boolean };
type Available = { phoneNumber: string; region: string; monthlyCost?: string };

export function Settings({ admin }: { admin: boolean }) {
  const router = useRouter();
  const { status, error } = useSoftphone();
  const numbers = usePolling<NumberRow[]>("/api/numbers", 60000);
  const members = usePolling<Member[]>("/api/members", 60000);

  // Server-rendered layout passes numbers to the softphone; refresh it after changes
  const changed = () => {
    numbers.refresh();
    members.refresh();
    router.refresh();
  };

  return (
    <div className="h-full overflow-y-auto px-8 py-8">
      <div className="mx-auto max-w-4xl space-y-10">
        <PageHeader title="Settings" description="Numbers, routing, and your team." />

        <Section title="Your softphone" description="Calls ring in this browser while the app is open.">
          <Card className="flex items-center gap-4 p-5">
            <span
              className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                status === "ready" ? "bg-success/12 text-success" : "bg-danger/12 text-danger"
              }`}
            >
              <Phone size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">{status === "ready" ? "Connected and ready" : status === "connecting" ? "Connecting…" : "Not connected"}</p>
              <p className="truncate text-sm text-muted">{error ?? "Allow microphone access when your browser asks."}</p>
            </div>
          </Card>
        </Section>

        <Section title="Your account" description="Use a long, unique password — the app is reachable from the internet.">
          <ChangePassword />
        </Section>

        <Section title="Phone numbers" description="Pick who each number rings. Leave everyone unchecked and it rings the whole team.">
          <div className="space-y-3">
            {numbers.data?.map((n) => (
              <NumberCard key={n.id} number={n} members={members.data ?? []} admin={admin} onSaved={changed} />
            ))}
            {numbers.data?.length === 0 && (
              <Card className="p-5 text-sm text-muted">No numbers yet{admin ? " — add one below." : ". Ask an admin to add one."}</Card>
            )}
          </div>
          {admin && <AddNumber onAdded={changed} />}
        </Section>

        <Section title="Team" description="Everyone here can see shared numbers and contacts.">
          <Card>
            <div className="divide-y">
              {members.data?.map((m) => (
                <div key={m.userId} className="flex items-center gap-4 px-5 py-3.5">
                  <Avatar name={m.name} size={38} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{m.name}</p>
                    <p className="truncate text-sm text-muted">{m.email}</p>
                  </div>
                  {m.softphoneReady ? <Badge tone="success">Phone set up</Badge> : <Badge>Not signed in yet</Badge>}
                  <Badge tone={m.role === "MEMBER" ? "neutral" : "brand"}>{m.role.charAt(0) + m.role.slice(1).toLowerCase()}</Badge>
                </div>
              ))}
            </div>
          </Card>
          {admin && <AddMember onAdded={changed} />}
        </Section>
      </div>
    </div>
  );
}

function ChangePassword() {
  const empty = { currentPassword: "", newPassword: "", confirm: "" };
  const [form, setForm] = useState(empty);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (form.newPassword !== form.confirm) return setMsg({ ok: false, text: "New passwords don't match" });
    setBusy(true);
    try {
      await api("/api/account/password", { body: { currentPassword: form.currentPassword, newPassword: form.newPassword } });
      setForm(empty);
      setMsg({ ok: true, text: "Password updated" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <p className="mb-3 flex items-center gap-2 text-sm font-medium">
        <KeyRound size={16} className="text-brand" /> Change password
      </p>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
        <Input type="password" autoComplete="current-password" placeholder="Current password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
        <Input type="password" autoComplete="new-password" placeholder="New password (12+ characters)" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
        <Input type="password" autoComplete="new-password" placeholder="Confirm new password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
        <Button onClick={save} disabled={busy || !form.currentPassword || !form.newPassword}>
          Update
        </Button>
      </div>
      {msg && <p className={`mt-3 text-sm ${msg.ok ? "text-success" : "text-danger"}`}>{msg.text}</p>}
    </Card>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="font-semibold">{title}</h2>
      <p className="mt-0.5 mb-4 text-sm text-muted">{description}</p>
      {children}
    </section>
  );
}

function NumberCard({ number, members, admin, onSaved }: { number: NumberRow; members: Member[]; admin: boolean; onSaved: () => void }) {
  const [label, setLabel] = useState(number.label);
  const [userIds, setUserIds] = useState(number.userIds);
  const [assistant, setAssistant] = useState(number.aiAssistantId ?? "");
  const [saving, setSaving] = useState(false);
  const dirty =
    label !== number.label ||
    assistant !== (number.aiAssistantId ?? "") ||
    userIds.slice().sort().join() !== number.userIds.slice().sort().join();

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/numbers/${number.id}`, { method: "PATCH", body: { label, userIds, aiAssistantId: assistant } });
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string) => setUserIds(userIds.includes(id) ? userIds.filter((u) => u !== id) : [...userIds, id]);

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
          <Phone size={18} />
        </span>
        <div className="min-w-0 flex-1">
          {admin ? (
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="-ml-1 rounded-md bg-transparent px-1 font-medium outline-none hover:bg-surface-2 focus:bg-surface-2"
            />
          ) : (
            <p className="font-medium">{label}</p>
          )}
          <p className="text-sm text-muted">{formatPhone(number.e164)}</p>
        </div>
        {admin && dirty && (
          <Button size="sm" onClick={save} disabled={saving}>
            Save changes
          </Button>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium tracking-wide text-subtle uppercase">Rings</span>
        {members.map((m) => {
          const on = userIds.includes(m.userId);
          return (
            <button
              key={m.userId}
              disabled={!admin}
              onClick={() => toggle(m.userId)}
              className={`flex items-center gap-1.5 rounded-full border py-1 pr-3 pl-1 text-sm transition disabled:cursor-default ${
                on ? "border-brand bg-brand-soft text-brand" : "text-muted hover:border-subtle"
              }`}
            >
              <Avatar name={m.name} size={22} />
              {m.name}
              {on && <Check size={14} />}
            </button>
          );
        })}
        {!userIds.length && <Badge tone="brand">Everyone</Badge>}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="mr-1 flex items-center gap-1 text-xs font-medium tracking-wide text-subtle uppercase">
          <Bot size={13} /> If unanswered
        </span>
        {admin ? (
          <Input
            value={assistant}
            onChange={(e) => setAssistant(e.target.value)}
            placeholder="Voicemail — or paste a Telnyx AI Assistant ID"
            className="h-8 w-80 text-xs"
          />
        ) : (
          <span className="text-sm text-muted">{assistant ? "AI assistant answers" : "Voicemail"}</span>
        )}
      </div>
    </Card>
  );
}

function AddNumber({ onAdded }: { onAdded: () => void }) {
  const [mode, setMode] = useState<"order" | "claim">("order");
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("Main line");
  const [areaCode, setAreaCode] = useState("");
  const [results, setResults] = useState<Available[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const search = () =>
    areaCode.length === 3 && run(async () => setResults(await api<Available[]>(`/api/numbers/search?areaCode=${areaCode}`)));

  const add = (phoneNumber: string, how: "claim" | "order") =>
    run(async () => {
      if (how === "order" && !confirm(`Buy ${formatPhone(phoneNumber)} on your Telnyx account?`)) return;
      await api("/api/numbers", { body: { mode: how, phoneNumber, label } });
      setPhone("");
      setResults(undefined);
      onAdded();
    });

  return (
    <Card className="mt-4 p-5">
      <div className="mb-4 flex w-fit rounded-lg bg-surface-2 p-1">
        {(
          [
            ["order", "Buy a new number", ShoppingCart],
            ["claim", "Use one I own on Telnyx", Link2],
          ] as const
        ).map(([key, text, Icon]) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${
              mode === key ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg"
            }`}
          >
            <Icon size={14} /> {text}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label, e.g. Sales" className="w-44" />
        {mode === "claim" ? (
          <>
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 555 123 4567" className="w-52" />
            <Button disabled={busy || !phone} onClick={() => add(phone, "claim")}>
              Add number
            </Button>
          </>
        ) : (
          <>
            <Input
              value={areaCode}
              onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && search()}
              placeholder="Area code"
              maxLength={3}
              className="w-32"
            />
            <Button disabled={busy || areaCode.length !== 3} onClick={search}>
              <Search size={15} /> Search
            </Button>
          </>
        )}
      </div>
      {error && <p className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
      {mode === "order" && results && (
        <div className="mt-4 divide-y rounded-xl border">
          {results.length === 0 && <p className="p-4 text-sm text-muted">No numbers available in that area code.</p>}
          {results.map((r) => (
            <div key={r.phoneNumber} className="flex items-center justify-between px-4 py-2.5">
              <span>
                <span className="font-medium">{formatPhone(r.phoneNumber)}</span>
                <span className="ml-2 text-sm text-subtle">{r.region}</span>
              </span>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => add(r.phoneNumber, "order")}>
                Buy{r.monthlyCost && ` · $${r.monthlyCost}/mo`}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function AddMember({ onAdded }: { onAdded: () => void }) {
  const empty = { name: "", email: "", password: "", role: "MEMBER" };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string>();

  const add = async () => {
    setError(undefined);
    try {
      await api("/api/members", { body: form });
      setForm(empty);
      onAdded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Card className="mt-4 p-5">
      <p className="mb-3 flex items-center gap-2 text-sm font-medium">
        <UserPlus size={16} className="text-brand" /> Add a teammate
      </p>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
        <Input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Input placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Input placeholder="Temporary password" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className="w-28">
          <option value="MEMBER">Member</option>
          <option value="ADMIN">Admin</option>
        </Select>
        <Button onClick={add}>Add</Button>
      </div>
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
    </Card>
  );
}
