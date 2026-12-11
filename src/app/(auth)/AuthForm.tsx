"use client";

import Link from "next/link";
import { useActionState } from "react";
import { MessageSquare, PhoneIncoming, Users } from "lucide-react";
import { BRAND } from "@/lib/brand";
import { Button, Input, Logo } from "@/components/ui";
import type { FormState } from "./actions";

type Field = { name: string; label: string; type?: string; placeholder?: string };

const FEATURES = [
  { icon: PhoneIncoming, text: "Calls ring your whole team at once, from any browser" },
  { icon: MessageSquare, text: "Texts and calls in one shared inbox" },
  { icon: Users, text: "Shared numbers, voicemail, and contacts for every teammate" },
];

export function AuthForm({
  title,
  subtitle,
  fields,
  action,
  submit,
  footer,
}: {
  title: string;
  subtitle: string;
  fields: Field[];
  action: (state: FormState, form: FormData) => Promise<FormState>;
  submit: string;
  footer: { text: string; href: string; link: string };
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-[#17133a] p-12 text-white lg:flex lg:flex-col">
        <div className="pointer-events-none absolute -top-40 -right-40 h-[520px] w-[520px] rounded-full bg-[#5b4fe0] opacity-40 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-48 -left-24 h-[420px] w-[420px] rounded-full bg-[#2bb5a0] opacity-20 blur-3xl" />
        <div className="relative">
          <Logo />
        </div>
        <div className="relative mt-auto max-w-md">
          <h2 className="text-4xl leading-tight font-semibold tracking-tight">{BRAND.tagline}</h2>
          <ul className="mt-8 space-y-4">
            {FEATURES.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-white/80">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10">
                  <Icon size={18} />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative mt-12 text-sm text-white/40">© {new Date().getFullYear()} {BRAND.name}</p>
      </section>

      <section className="flex items-center justify-center p-6">
        <form action={formAction} className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Logo />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 mb-8 text-sm text-muted">{subtitle}</p>
          <div className="space-y-4">
            {fields.map((f) => (
              <label key={f.name} className="block">
                <span className="mb-1.5 block text-sm font-medium">{f.label}</span>
                <Input name={f.name} type={f.type ?? "text"} placeholder={f.placeholder} required />
              </label>
            ))}
          </div>
          {state?.error && <p className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
          <Button disabled={pending} className="mt-6 w-full">
            {pending ? "One moment…" : submit}
          </Button>
          <p className="mt-6 text-center text-sm text-muted">
            {footer.text}{" "}
            <Link href={footer.href} className="font-medium text-brand hover:underline">
              {footer.link}
            </Link>
          </p>
        </form>
      </section>
    </main>
  );
}
