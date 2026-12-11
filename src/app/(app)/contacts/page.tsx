"use client";

import { useState } from "react";
import { BookUser, Phone, Plus, Search } from "lucide-react";
import { useSoftphone } from "@/components/Softphone";
import { Avatar, Button, Card, EmptyState, Input, PageHeader } from "@/components/ui";
import { api, usePolling } from "@/lib/fetcher";
import { formatPhone } from "@/lib/phone";

type Contact = { id: string; name: string; phone: string; notes: string | null };

const EMPTY = { name: "", phone: "", notes: "" };

export default function ContactsPage() {
  const { dial } = useSoftphone();
  const { data, refresh } = usePolling<Contact[]>("/api/contacts", 30000);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string>();

  const save = async () => {
    setError(undefined);
    try {
      await api("/api/contacts", { body: form });
      setForm(EMPTY);
      setEditing(false);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const q = query.trim().toLowerCase();
  const rows = data?.filter((c) => !q || c.name.toLowerCase().includes(q) || c.phone.includes(q.replace(/\D/g, "") || q));

  return (
    <div className="h-full overflow-y-auto px-8 py-8">
      <div className="mx-auto max-w-4xl">
        <PageHeader
          title="Contacts"
          description="Shared with everyone in your workspace."
          actions={
            <Button onClick={() => (setForm(EMPTY), setEditing(true))}>
              <Plus size={16} /> New contact
            </Button>
          }
        />

        {editing && (
          <Card className="mb-6 p-5">
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1.5fr]">
              <Input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />
              <Input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <Input placeholder="Notes (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
            {error && <p className="mt-3 text-sm text-danger">{error}</p>}
            <div className="mt-4 flex gap-2">
              <Button onClick={save}>Save contact</Button>
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </Card>
        )}

        <div className="relative mb-4 max-w-xs">
          <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search contacts" className="pl-9" />
        </div>

        <Card>
          {rows?.length === 0 ? (
            <EmptyState icon={<BookUser size={22} />} title={q ? "No matches" : "No contacts yet"} description={q ? undefined : "Add contacts so calls and texts show names instead of numbers."} />
          ) : (
            <div className="divide-y">
              {rows?.map((c) => (
                <div key={c.id} className="group flex items-center gap-4 px-5 py-3.5">
                  <Avatar name={c.name} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{c.name}</p>
                    <p className="truncate text-sm text-muted">
                      {formatPhone(c.phone)}
                      {c.notes && <span className="text-subtle"> · {c.notes}</span>}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="opacity-0 group-hover:opacity-100"
                    onClick={() => (setForm({ name: c.name, phone: c.phone, notes: c.notes ?? "" }), setEditing(true))}
                  >
                    Edit
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => dial(c.phone).catch((e) => alert(e.message))}>
                    <Phone size={14} /> Call
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
