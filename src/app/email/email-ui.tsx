import React from "react";
import { cn } from "@/lib/utils";

export const STATUS_STYLE: Record<string, string> = {
  QUEUED: "bg-zinc-800/80 text-zinc-300 border-zinc-700",
  ACTIVE: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  PAUSED: "bg-amber-500/10 text-amber-300 border-amber-500/25",
  PAUSED_REPLIED: "bg-sky-500/10 text-sky-300 border-sky-500/25",
  BOOKED: "bg-emerald-500/15 text-emerald-200 border-emerald-400/35",
  BOUNCED: "bg-rose-500/10 text-rose-300 border-rose-500/25",
  UNSUBSCRIBED: "bg-rose-500/15 text-rose-200 border-rose-500/35",
  COMPLETED: "bg-indigo-500/10 text-indigo-300 border-indigo-500/25",
  ARCHIVED: "bg-zinc-800/80 text-zinc-400 border-zinc-700",
};

export const SENTIMENT_STYLE: Record<string, string> = {
  POSITIVE: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  QUESTION: "bg-amber-500/10 text-amber-300 border-amber-500/25",
  NOT_NOW: "bg-zinc-800/80 text-zinc-300 border-zinc-700",
  UNSUBSCRIBE: "bg-rose-500/10 text-rose-300 border-rose-500/25",
  BOUNCE: "bg-rose-500/10 text-rose-300 border-rose-500/25",
  NONE: "bg-zinc-900 text-zinc-500 border-zinc-800",
};

export function prettyStatus(s: string): string {
  return s.replace(/_/g, " ").toLowerCase().replace(/^\w|\s\w/g, (c) => c.toUpperCase());
}

export function pct(n: number, d: number): string {
  if (!d || d <= 0) return "—";
  return `${((n / d) * 100).toFixed(n / d >= 0.1 ? 0 : 1)}%`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function Pill({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide",
        className
      )}
    >
      {children}
    </span>
  );
}

export function Card({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("rounded-xl border border-[#1f1f23] bg-[#0c0c0e]", className)}>{children}</div>
  );
}

export function CardHeader({
  title,
  subtitle,
  icon,
  right,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-[#1f1f23] px-4 py-3">
      <div className="flex items-start gap-2.5 min-w-0">
        {icon && <div className="mt-0.5 text-zinc-400 shrink-0">{icon}</div>}
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white truncate">{title}</div>
          {subtitle && <div className="mt-0.5 text-xs text-zinc-500">{subtitle}</div>}
        </div>
      </div>
      {right}
    </div>
  );
}

export function StatTile({
  label,
  value,
  hint,
  icon,
  tone = "zinc",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon?: React.ReactNode;
  tone?: "zinc" | "emerald" | "amber" | "sky" | "rose" | "violet";
}) {
  const toneText: Record<string, string> = {
    zinc: "text-white",
    emerald: "text-emerald-300",
    amber: "text-amber-300",
    sky: "text-sky-300",
    rose: "text-rose-300",
    violet: "text-violet-300",
  };
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-500">
        <span>{label}</span>
        {icon && <span className="text-zinc-600">{icon}</span>}
      </div>
      <div className={cn("mt-2 text-2xl font-bold tracking-tight tabular-nums", toneText[tone])}>
        {value}
      </div>
      {hint && <div className="mt-1 text-[11px] text-zinc-500">{hint}</div>}
    </Card>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <Card className="px-6 py-12 text-center">
      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-[#27272a] bg-[#111114] text-zinc-500">
        {icon}
      </div>
      <div className="text-sm font-semibold text-zinc-100">{title}</div>
      <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-zinc-500">{body}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </Card>
  );
}

export function Banner({
  kind,
  children,
}: {
  kind: "ok" | "err" | "warn";
  children: React.ReactNode;
}) {
  const styles = {
    ok: "border-emerald-500/25 bg-emerald-500/10 text-emerald-200",
    err: "border-rose-500/25 bg-rose-500/10 text-rose-200",
    warn: "border-amber-500/25 bg-amber-500/10 text-amber-200",
  } as const;
  return (
    <div className={cn("rounded-lg border px-3.5 py-2.5 text-xs font-medium", styles[kind])}>
      {children}
    </div>
  );
}

export const inputCls =
  "w-full rounded-lg border border-[#27272a] bg-[#111114] px-3 py-2 text-xs text-white placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none focus:ring-1 focus:ring-emerald-500/20 transition";

export const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-black transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer";

export const btnGhost =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#27272a] bg-[#111114] px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-[#18181b] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer";
