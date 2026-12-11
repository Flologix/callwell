"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { BookUser, Grid3x3, Inbox, Loader2, LogOut, Phone, Settings } from "lucide-react";
import { logout } from "@/app/(auth)/actions";
import { Avatar, Logo } from "./ui";
import { Elapsed, useSoftphone } from "./Softphone";

const NAV = [
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/calls", label: "Calls", icon: Phone },
  { href: "/contacts", label: "Contacts", icon: BookUser },
  { href: "/settings", label: "Settings", icon: Settings },
];

const STATUS = {
  ready: { dot: "bg-success", label: "Available" },
  connecting: { dot: "bg-warning", label: "Connecting…" },
  offline: { dot: "bg-subtle", label: "Offline" },
  error: { dot: "bg-danger", label: "Phone not connected" },
};

export function Sidebar({ orgName, userName, userEmail }: { orgName: string; userName: string; userEmail: string }) {
  const pathname = usePathname();
  const { status, call, open, setOpen } = useSoftphone();
  return (
    <aside className="flex w-60 shrink-0 flex-col border-r bg-surface">
      <div className="px-5 pt-5 pb-4">
        <Logo />
      </div>
      <div className="mx-3 mb-4 flex items-center gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5">
        <Avatar name={orgName} size={28} />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{orgName}</p>
          <p className="text-xs text-muted">Workspace</p>
        </div>
      </div>
      <div className="mx-3 mb-4">
        {call ? (
          <button
            onClick={() => setOpen(true)}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-success text-sm font-medium text-white shadow-sm transition hover:brightness-110"
          >
            <Phone size={16} className="animate-pulse" />
            {call.activeSince ? <Elapsed since={call.activeSince} /> : call.direction === "inbound" ? "Incoming call" : "Calling…"}
          </button>
        ) : (
          <button
            onClick={() => setOpen(!open)}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand text-sm font-medium text-brand-fg shadow-sm transition hover:bg-brand-hover"
          >
            <Grid3x3 size={16} /> {open ? "Hide dialer" : "Make a call"}
          </button>
        )}
      </div>
      <nav className="flex-1 space-y-0.5 px-3">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                active ? "bg-brand-soft font-medium text-brand" : "text-muted hover:bg-surface-2 hover:text-fg"
              }`}
            >
              <Icon size={18} strokeWidth={active ? 2.2 : 1.8} />
              {label}
              <PendingSpinner />
            </Link>
          );
        })}
      </nav>
      <div className="border-t p-3">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <span className="relative">
            <Avatar name={userName} size={32} />
            <span className={`absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-surface ${STATUS[status].dot}`} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{userName}</p>
            <p className="truncate text-xs text-muted" title={userEmail}>
              {STATUS[status].label}
            </p>
          </div>
          <form action={logout}>
            <button className="rounded-lg p-2 text-subtle transition hover:bg-surface-2 hover:text-fg" title="Sign out">
              <LogOut size={16} />
            </button>
          </form>
        </div>
      </div>
    </aside>
  );
}

/** Spins on the clicked nav item until its page is ready. */
function PendingSpinner() {
  const { pending } = useLinkStatus();
  return pending ? <Loader2 size={14} className="ml-auto animate-spin text-subtle" /> : null;
}
