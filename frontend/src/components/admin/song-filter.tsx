"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NavArrowDown, NavArrowUp, Xmark } from "iconoir-react";

import {
  ALL_PAY,
  EMPTY_FILTERS,
  selectedTags,
  type Facets,
  type Filters,
  type Option,
  type SelectedTag,
} from "@/lib/use-songlist";
import { cn } from "@/lib/utils";

type GroupKey = "singers" | "languages" | "styles" | "pays";

const GROUPS: { key: GroupKey; label: string }[] = [
  { key: "singers", label: "歌手" },
  { key: "languages", label: "语言" },
  { key: "styles", label: "风格" },
  { key: "pays", label: "付费" },
];

function labelOf(group: GroupKey, value: string): string {
  if (group !== "pays") return value;
  return value === ALL_PAY ? "全部" : `SC${value}`;
}

export function AdminSongFilter({
  facets,
  filters,
  onChange,
}: {
  facets: Facets;
  filters: Filters;
  onChange: (updater: (prev: Filters) => Filters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const tags = useMemo(() => selectedTags(filters), [filters]);

  const toggle = (group: GroupKey, value: string) => {
    const on = filters[group].includes(value);
    const next: Filters = {
      ...filters,
      [group]: on
        ? filters[group].filter((v) => v !== value)
        : [...filters[group], value],
    };

    if (!on) {
      const first = selectedTags(next)[0];
      if (first && first.group === group && first.value === value) setOpen(false);
    }

    onChange(() => next);
  };

  const remove = (tag: SelectedTag) => toggle(tag.group, tag.value);
  const dirty = tags.length > 0 || filters.search.length > 0;

  return (
    <div className="relative min-w-56 flex-1" ref={rootRef}>
      <div
        className={cn(
          "flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border bg-white py-1.5 pr-2 pl-2.5 transition-colors",
          open ? "border-brand/50 bg-white" : "border-border",
        )}
      >
        {tags.map((tag) => (
          <button
            key={`${tag.group}:${tag.value}`}
            type="button"
            data-mark="×"
            title={`取消「${tag.label}」`}
            onClick={() => remove(tag)}
            className="group inline-flex max-w-56 shrink-0 items-center gap-1 rounded-full bg-brand-strong px-2 py-0.5 text-xs text-white transition-colors hover:bg-brand-ink"
          >
            <span className="truncate">{tag.label}</span>
            <Xmark className="size-3 shrink-0 opacity-70 transition-opacity group-hover:opacity-100" />
          </button>
        ))}

        <input
          className="h-7 min-w-32 flex-1 border-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
          type="search"
          value={filters.search}
          onChange={(event) =>
            onChange((prev) => ({ ...prev, search: event.target.value }))
          }
          placeholder="搜索歌名、歌手或拼音"
        />

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {dirty ? (
            <button
              type="button"
              title="清空筛选"
              aria-label="清空筛选"
              onClick={() => onChange(() => EMPTY_FILTERS)}
              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Xmark className="size-4" />
            </button>
          ) : null}

          <button
            type="button"
            aria-expanded={open}
            aria-controls="admin-song-filters"
            title={open ? "收起筛选" : "展开筛选"}
            onClick={() => {
              setOpen((v) => !v);
              setEverOpened(true);
            }}
            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <span className="t-icon-swap" data-state={open ? "b" : "a"}>
              <NavArrowDown className="t-icon size-4" data-icon="a" aria-hidden="true" />
              <NavArrowUp className="t-icon size-4" data-icon="b" aria-hidden="true" />
            </span>
          </button>
        </div>
      </div>

      {everOpened ? (
        <div
          className="t-panel-slide absolute inset-x-0 top-[calc(100%+8px)] z-30 max-h-[min(58vh,32rem)] overflow-y-auto rounded-2xl border border-border/70 bg-white/95 shadow-xl backdrop-blur-xl"
          id="admin-song-filters"
          data-open={open}
          aria-hidden={!open}
        >
          {GROUPS.map((group) => (
            <Group
              key={group.key}
              groupKey={group.key}
              label={group.label}
              options={facets[group.key]}
              selected={filters[group.key]}
              onToggle={(value) => toggle(group.key, value)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Group({
  groupKey,
  label,
  options,
  selected,
  onToggle,
}: {
  groupKey: GroupKey;
  label: string;
  options: Option[];
  selected: string[];
  onToggle: (value: string) => void;
}) {
  const tagsRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);

  useLayoutEffect(() => {
    const el = tagsRef.current;
    if (el) setScrollable(el.scrollHeight > el.clientHeight + 1);
  });

  return (
    <div className="border-b border-border/50 px-4 py-2.5 last:border-b-0">
      <div className="mb-2 flex items-center gap-2.5">
        <span className="text-xs font-semibold">{label}</span>
        {selected.length ? (
          <span className="text-xs text-muted-foreground">
            已选 {selected.length}
          </span>
        ) : null}
      </div>

      <div
        ref={tagsRef}
        className={cn(
          "flex max-h-32 flex-wrap gap-1.5 overflow-y-auto",
          scrollable &&
            "[mask-image:linear-gradient(to_bottom,transparent_0,#000_6px,#000_calc(100%-6px),transparent_100%)]",
        )}
      >
        {options.length === 0 ? (
          <span className="text-xs text-muted-foreground">没有匹配项</span>
        ) : (
          options.map((option) => {
            const on = selected.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(option.value)}
                className={cn(
                  "inline-flex max-w-56 shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors",
                  on
                    ? "border-transparent bg-brand-strong text-white hover:bg-brand-ink"
                    : "border-border text-foreground hover:border-muted-foreground/40 hover:bg-muted",
                )}
              >
                <span className="truncate">{labelOf(groupKey, option.value)}</span>
                <span
                  className={cn(
                    "shrink-0 tabular-nums",
                    on ? "text-white/80" : "text-muted-foreground",
                  )}
                >
                  {option.count}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
