"use client";

import { useState } from "react";
import { Trash } from "iconoir-react";

import { EggImageField } from "@/components/admin/egg-image-field";
import { EggVideoFields } from "@/components/admin/egg-video-fields";
import { EGG_SIZE_MAX, EGG_SIZE_MIN, MAX_EGG_TEXT, clamp01, clampEggSize } from "@/lib/eggs";
import type { EggKind, EggPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

const KINDS: { kind: EggKind; label: string }[] = [
  { kind: "note", label: "图文" },
  { kind: "bilibili", label: "B站卡片" },
];

const inputClass =
  "t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15";

export function EggInspector({
  egg,
  onPatch,
  onRemove,
}: {
  egg: EggPoint | null;
  onPatch: (patch: Partial<EggPoint>) => void;
  onRemove: () => void;
}) {
  if (!egg) {
    return (
      <div
        data-egg-inspector="empty"
        className="flex h-full min-h-40 items-center justify-center rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground"
      >
        点击画布空白处添加彩蛋，或从左侧列表里选一个来编辑
      </div>
    );
  }

  const setPercent = (key: "x" | "y", raw: string) => {
    if (!raw.trim()) return;
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const next = clamp01(value / 100);
    onPatch(key === "x" ? { x: next } : { y: next });
  };

  return (
    <div data-egg-inspector="form" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">编辑彩蛋</h3>
        <button
          type="button"
          onClick={onRemove}
          className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-tint-rose"
        >
          <Trash className="size-3.5" aria-hidden="true" />
          删除
        </button>
      </div>

      <div className="flex gap-1 rounded-xl border border-border bg-white p-1">
        {KINDS.map((item) => (
          <button
            key={item.kind}
            type="button"
            aria-pressed={egg.kind === item.kind}
            onClick={() => onPatch({ kind: item.kind })}
            className={cn(
              "flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              egg.kind === item.kind
                ? "bg-brand-strong text-white"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">X（%）</span>
          <input
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={Math.round(egg.x * 1000) / 10}
            onChange={(event) => setPercent("x", event.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Y（%）</span>
          <input
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={Math.round(egg.y * 1000) / 10}
            onChange={(event) => setPercent("y", event.target.value)}
            className={inputClass}
          />
        </label>
        <EggSizeField
          key={egg.id}
          value={egg.size}
          onChange={(next) => onPatch({ size: next })}
        />
      </div>

      {egg.kind === "note" ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              文字
              <span className="ml-1.5 font-normal text-muted-foreground/70">每行一段</span>
            </span>
            <textarea
              rows={4}
              maxLength={MAX_EGG_TEXT}
              value={egg.text}
              onChange={(event) => onPatch({ text: event.target.value })}
              placeholder="找到我啦"
              className={`${inputClass} resize-y leading-relaxed`}
            />
          </label>
          <EggImageField
            label="配图"
            value={egg.image}
            onChange={(next) => onPatch({ image: next })}
          />
        </>
      ) : (
        <EggVideoFields key={egg.id} egg={egg} onPatch={onPatch} />
      )}

    </div>
  );
}

function EggSizeField({
  value,
  onChange,
}: {
  value: number;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(() => String(value));

  const commit = (raw: string) => {
    setDraft(raw);
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) onChange(clampEggSize(parsed));
  };

  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">大小（px）</span>
      <input
        type="number"
        min={EGG_SIZE_MIN}
        max={EGG_SIZE_MAX}
        step={1}
        value={draft}
        onChange={(event) => commit(event.target.value)}
        onBlur={() => setDraft(String(value))}
        className={inputClass}
      />
    </label>
  );
}
