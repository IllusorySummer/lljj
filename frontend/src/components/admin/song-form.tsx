"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { NavArrowDown, RefreshDouble } from "iconoir-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TagCombobox } from "@/components/admin/tag-combobox";
import { api, ApiError } from "@/lib/api";
import { similarLabel, similarSongs } from "@/lib/similar";
import { PAY_OPTIONS, splitTags, type SongAdmin } from "@/lib/types";
import { cn } from "@/lib/utils";

const DAY_MS = 86_400_000;

function remainingOf(song: SongAdmin | null, newDays: number): number | null {
  if (!song?.new_at) return null;
  const remaining = Math.ceil(
    (new Date(song.new_at).getTime() + newDays * DAY_MS - Date.now()) / DAY_MS,
  );
  return remaining > 0 ? remaining : null;
}

interface FormState {
  name: string;
  singer: string;
  language: string[];
  style: string[];
  pay: string;
  remark: string;
  remarkIcon: boolean;
  remarkIconUrl: string;
  hidden: boolean;
  pinned: boolean;
  isNew: boolean;
}

const EMPTY: FormState = {
  name: "",
  singer: "",
  language: [],
  style: [],
  pay: "",
  remark: "",
  remarkIcon: false,
  remarkIconUrl: "",
  hidden: false,
  pinned: false,
  isNew: false,
};

function toForm(song: SongAdmin): FormState {
  return {
    name: song.name,
    singer: song.singer,
    language: splitTags(song.language),
    style: splitTags(song.style),
    pay: song.pay == null ? "" : String(song.pay),
    remark: song.remark ?? "",
    remarkIcon: song.remark_icon?.kind === "bilibili",
    remarkIconUrl: song.remark_icon?.url ?? "",
    hidden: !song.visible,
    pinned: song.pinned,
    isNew: song.is_new,
  };
}

function SingerCombobox({
  value,
  options,
  onChange,
}: {
  value: string;
  options: string[];
  onChange: (next: string) => void;
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => setText(value), [value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const typed = text.trim();
  const available = useMemo(
    () =>
      picking
        ? options.filter((option) => option.includes(typed))
        : options.slice(),
    [options, typed, picking],
  );

  const pick = (next: string) => {
    setText(next);
    setPicking(false);
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="relative" ref={rootRef}>
      <div className="relative">
        <input
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setPicking(true);
            onChange(event.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            setPicking(false);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && open && available.length) {
              event.preventDefault();
              pick(available[0]);
            } else if (event.key === "ArrowDown" && open && available.length) {
              event.preventDefault();
              pick(available[0]);
            } else if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder="选择或直接输入"
          aria-label="歌手"
          className={cn(inputClass, "pr-8")}
        />
        <NavArrowDown
          className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
      </div>

      {open && available.length ? (
        <div
          className="absolute inset-x-0 top-[calc(100%+6px)] z-40 max-h-56 overflow-y-auto rounded-xl border border-border/70 bg-white/95 p-1 shadow-xl backdrop-blur-xl"
          data-open="true"
        >
          {available.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => pick(option)}
              className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-tint-green"
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SongFormDialog({
  open,
  onOpenChange,
  song,
  songs,
  languages,
  styles,
  singers,
  newDays,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  song: SongAdmin | null;
  songs: SongAdmin[];
  languages: string[];
  styles: string[];
  singers: string[];
  newDays: number;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => (song ? toForm(song) : EMPTY));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(() => remainingOf(song, newDays));
  const [syncedId, setSyncedId] = useState(song?.id ?? null);
  const [wasOpen, setWasOpen] = useState(open);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const songId = song?.id ?? null;
  if (songId !== syncedId || open !== wasOpen) {
    setSyncedId(songId);
    setWasOpen(open);
    if (songId !== syncedId) setForm(song ? toForm(song) : EMPTY);
    if (open) setRemaining(remainingOf(song, newDays));
  }

  const payOptions =
    form.pay === "" || PAY_OPTIONS.some((option) => option.value === form.pay)
      ? PAY_OPTIONS
      : [...PAY_OPTIONS, { value: form.pay, label: `${form.pay}SC` }];

  const similar = useMemo(
    () => (song ? [] : similarSongs(form.name, songs)),
    [song, form.name, songs],
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!form.name.trim()) {
      setError("歌名不能为空");
      return;
    }
    const remarkIconUrl = form.remarkIconUrl.trim();
    if (form.remarkIcon && !remarkIconUrl) {
      setError("显示 Bilibili 图标时，跳转链接不能为空");
      return;
    }

    setBusy(true);
    setError(null);

    const payload = {
      name: form.name.trim(),
      singer: form.singer.trim(),
      language: form.language.join("/"),
      style: form.style.join("/"),
      pay: form.pay === "" ? null : Number(form.pay),
      remark: form.remark.trim() || null,
      remark_icon: form.remarkIcon
        ? { kind: "bilibili", url: remarkIconUrl }
        : null,
      visible: !form.hidden,
      pinned: form.pinned,
      is_new: form.isNew,
    };

    try {
      if (song) {
        await api(`/admin/songs/${song.id}`, {
          method: "PATCH",
          body: { ...payload, rev: song.rev },
        });
        toast.success("已保存");
      } else {
        await api("/admin/songs", { method: "POST", body: payload });
        toast.success("已添加");
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError("这首歌刚被其他人修改过，请关闭后刷新列表再改一次。");
      } else {
        setError(err instanceof Error ? err.message : "保存失败");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{song ? "编辑歌曲" : "新增歌曲"}</DialogTitle>
          {song ? (
            <DialogDescription>ID：{song.id}</DialogDescription>
          ) : null}
        </DialogHeader>

        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <Field label="歌名" required>
                <input
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  className={inputClass}
                  autoFocus
                />
              </Field>
            </div>

            <div className="col-span-2 grid grid-cols-2 gap-3">
              <Field label="歌手" plain>
                <SingerCombobox
                  value={form.singer}
                  options={singers}
                  onChange={(next) => set("singer", next)}
                />
              </Field>
              <Field label="语言" plain>
                <TagCombobox
                  value={form.language}
                  options={languages}
                  onChange={(next) => set("language", next)}
                  placeholder="选择或输入新标签"
                  ariaLabel="语言"
                />
              </Field>
            </div>

            <div className="col-span-2 grid grid-cols-2 gap-3">
              <Field label="曲风" plain>
                <TagCombobox
                  value={form.style}
                  options={styles}
                  onChange={(next) => set("style", next)}
                  placeholder="选择或输入新标签"
                  ariaLabel="曲风"
                />
              </Field>
              <Field label="付费">
                <select
                  value={form.pay}
                  onChange={(e) => set("pay", e.target.value)}
                  className={inputClass}
                >
                  {payOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="col-span-2">
              <Field label="备注" plain>
                <input
                  value={form.remark}
                  onChange={(e) => set("remark", e.target.value)}
                  placeholder="会显示在歌单的备注列"
                  className={inputClass}
                />
                <label className="mt-1 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.remarkIcon}
                    onChange={(e) => set("remarkIcon", e.target.checked)}
                    aria-label="备注展示B站图标"
                    className="size-4 accent-[var(--brand-strong)]"
                  />
                  备注展示B站图标
                </label>
                {form.remarkIcon ? (
                  <input
                    type="url"
                    required
                    value={form.remarkIconUrl}
                    onChange={(e) => set("remarkIconUrl", e.target.value)}
                    aria-label="Bilibili 备注图标跳转链接"
                    placeholder="https://www.bilibili.com/video/BV…"
                    autoComplete="url"
                    spellCheck={false}
                    className={inputClass}
                  />
                ) : null}
              </Field>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.hidden}
              onChange={(e) => set("hidden", e.target.checked)}
              aria-label="是否隐藏"
              className="size-4 accent-[var(--brand-strong)]"
            />
            是否隐藏
          </label>

          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.isNew}
                onChange={(e) => set("isNew", e.target.checked)}
                className="size-4 accent-[var(--brand-strong)]"
              />
              标记为NEW
            </label>
            {remaining ? (
              <span className="pl-6 text-muted-foreground">
                剩余 {remaining} 天自动取消
              </span>
            ) : null}
            <label className="mt-1.5 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.pinned}
                onChange={(e) => set("pinned", e.target.checked)}
                className="size-4 accent-[var(--brand-strong)]"
              />
              标记为置顶
            </label>
          </div>

          <div className="min-h-20">
            {similar.length ? (
              <p
                aria-live="polite"
                className="rounded-xl bg-tint-amber px-3 py-2 text-amber-900 break-words"
              >
                请注意，当前歌单已有相似歌曲：
                {similar.map(similarLabel).join("、")}
              </p>
            ) : null}
          </div>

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
