"use client";

import { useState } from "react";
import { RefreshDouble } from "iconoir-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DateField } from "@/components/admin/date-field";
import { api } from "@/lib/api";
import { CAL_CAT_LABEL } from "@/lib/calendar";
import type { CalendarCat, CalendarSessionAdmin } from "@/lib/types";

interface FormState {
  date: string;
  time: string;
  cat: CalendarCat;
  special: boolean;
  title: string;
  bvid: string;
}

const EMPTY: FormState = {
  date: "",
  time: "20:00",
  cat: "sing",
  special: false,
  title: "",
  bvid: "",
};

function toForm(session: CalendarSessionAdmin): FormState {
  return {
    date: session.date,
    time: session.time,
    cat: session.cat,
    special: session.special,
    title: session.title ?? "",
    bvid: session.bvid ?? "",
  };
}

export function SessionFormDialog({
  open,
  onOpenChange,
  session,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: CalendarSessionAdmin | null;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() =>
    session ? toForm(session) : EMPTY,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!form.date) {
      setError("请选择日期");
      return;
    }
    setBusy(true);
    setError(null);

    const body = {
      date: form.date,
      time: form.time,
      cat: form.cat,
      special: form.special,
      title: form.title.trim() || null,
      bvid: form.bvid.trim() || null,
    };

    try {
      if (session) {
        await api(`/admin/calendar/${session.id}`, { method: "PATCH", body });
        toast.success("场次已保存");
      } else {
        await api("/admin/calendar", { method: "POST", body });
        toast.success("场次已新增");
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{session ? "编辑场次" : "新增场次"}</DialogTitle>
          <DialogDescription>
            {session
              ? `修改 ${session.date} ${session.time} 的直播场次`
              : "手动添加一场直播到日历"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex flex-col gap-4 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <Field label="日期" required plain>
              <DateField value={form.date} onChange={(next) => set("date", next)} />
            </Field>
            <Field label="时间" required>
              <input
                type="time"
                value={form.time}
                onChange={(e) => set("time", e.target.value)}
                className={inputClass}
                required
              />
            </Field>
          </div>

          <Field label="类型" required>
            <select
              value={form.cat}
              onChange={(e) => set("cat", e.target.value as CalendarCat)}
              className={inputClass}
            >
              {(Object.keys(CAL_CAT_LABEL) as CalendarCat[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CAL_CAT_LABEL[cat]}
                </option>
              ))}
            </select>
          </Field>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.special}
              onChange={(e) => set("special", e.target.checked)}
              className="size-4 accent-[var(--brand-strong)]"
            />
            特别活动
          </label>

          <Field label="直播标题">
            <input
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
              className={inputClass}
            />
          </Field>

          <Field label="直播回放">
            <input
              value={form.bvid}
              onChange={(e) => set("bvid", e.target.value)}
              className={inputClass}
            />
          </Field>

          {error ? (
            <p className="rounded-xl bg-tint-rose px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-xl border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-2 rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
            >
              {busy ? <RefreshDouble className="size-3.5 animate-spin" /> : null}
              保存
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const inputClass =
  "w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-brand focus:ring-4 focus:ring-brand/15";

function Field({
  label,
  required,
  plain,
  children,
}: {
  label: string;
  required?: boolean;
  plain?: boolean;
  children: React.ReactNode;
}) {
  const body = (
    <>
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required ? <span className="ml-0.5 text-red-500">*</span> : null}
      </span>
      {children}
    </>
  );

  if (plain) {
    return <div className="flex flex-col gap-1.5">{body}</div>;
  }

  return <label className="flex flex-col gap-1.5">{body}</label>;
}
