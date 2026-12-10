"use client";

import { RefreshDouble, WarningCircle } from "iconoir-react";

import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {description ? (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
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
    <div
      className={cn(
        "rounded-2xl border border-border/70 bg-white p-4 shadow-sm sm:p-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

function AnimatedNumber({ value }: { value: number }) {
  const text = String(value);
  return (
    <span className="t-digit-group is-animating" key={text}>
      {[...text].map((char, index) => (
        <span className="t-digit" key={index} data-stagger={Math.min(index, 2)}>
          {char}
        </span>
      ))}
    </span>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = "green",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "green" | "deep" | "amber" | "rose" | "slate";
}) {
  const tones = {
    green: "bg-tint-green text-green-900",
    deep: "bg-tint-green-deep text-brand-ink",
    amber: "bg-tint-amber text-amber-900",
    rose: "bg-tint-rose text-red-900",
    slate: "bg-tint-slate text-slate-800",
  };
  return (
    <div className="rounded-2xl border border-border/70 bg-white p-4 shadow-sm">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tabular-nums">
        {typeof value === "number" ? <AnimatedNumber value={value} /> : value}
      </p>
      {hint ? (
        <span
          className={cn(
            "mt-2 inline-block rounded-md px-1.5 py-0.5 text-xs",
            tones[tone],
          )}
        >
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Loading({ label = "加载中…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
      <RefreshDouble className="size-4 animate-spin" />
      <span className="t-shimmer" data-text={label}>
        {label}
      </span>
    </div>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-tint-rose px-4 py-3 text-sm text-red-900">
      <WarningCircle className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}
