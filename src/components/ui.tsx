import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { BRAND } from "@/lib/brand";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

const BUTTON = {
  primary: "bg-brand text-brand-fg hover:bg-brand-hover shadow-sm",
  secondary: "bg-surface-2 text-fg hover:bg-line",
  ghost: "text-muted hover:bg-surface-2 hover:text-fg",
  success: "bg-success text-white hover:brightness-110 shadow-sm",
  danger: "bg-danger text-white hover:brightness-110 shadow-sm",
};

export function Button({
  variant = "primary",
  size = "md",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON; size?: "sm" | "md" }) {
  return (
    <button
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:pointer-events-none disabled:opacity-40",
        size === "sm" ? "h-8 px-3 text-sm" : "h-10 px-4 text-sm",
        BUTTON[variant],
        className,
      )}
      {...props}
    />
  );
}

export const fieldClass =
  "h-10 rounded-lg border bg-surface px-3 text-sm text-fg placeholder:text-subtle outline-none transition focus:border-brand focus:ring-3 focus:ring-brand/15 disabled:opacity-60";

// Fields fill their container unless the caller sets a width
const field = (className?: string) => cx(fieldClass, !/(^|\s)w-/.test(className ?? "") && "w-full", className);

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={field(className)} {...props} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx(field(className), "pr-8")} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(field(className), "h-auto py-2.5")} {...props} />;
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("rounded-2xl border bg-surface shadow-card", className)}>{children}</div>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">{icon}</div>
      <p className="font-medium">{title}</p>
      {description && <p className="mt-1 max-w-xs text-sm text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "brand" | "success" | "danger"; children: ReactNode }) {
  const tones = {
    neutral: "bg-surface-2 text-muted",
    brand: "bg-brand-soft text-brand",
    success: "bg-success/12 text-success",
    danger: "bg-danger/12 text-danger",
  };
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tones[tone])}>{children}</span>;
}

/** Initials on a color derived from the name, so the same person always gets the same color. */
export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const initials =
    name
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase() || "#";
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = [250, 200, 160, 20, 330, 280, 45][Math.abs(hash) % 7];
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `hsl(${hue} 58% 52%)` }}
    >
      {initials}
    </span>
  );
}

export function Logo({ size = 28, withName = true }: { size?: number; withName?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
        <rect width="32" height="32" rx="9" className="fill-brand" />
        <path
          d="M11.2 8.5c.5 0 .9.3 1.1.7l1.3 3.1c.2.5.1 1-.3 1.4l-1.4 1.2a11 11 0 0 0 5.2 5.2l1.2-1.4c.4-.4.9-.5 1.4-.3l3.1 1.3c.4.2.7.6.7 1.1v2.4c0 .7-.6 1.3-1.3 1.3A14.2 14.2 0 0 1 8.5 10.8c0-.7.6-1.3 1.3-1.3z"
          fill="#fff"
        />
        <path d="M18 8.5a6 6 0 0 1 5.5 5.5M18 11.6a3 3 0 0 1 2.4 2.4" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      </svg>
      {withName && <span className="text-[17px] font-semibold tracking-tight">{BRAND.name}</span>}
    </span>
  );
}
