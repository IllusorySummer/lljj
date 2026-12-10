"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { NavArrowDown, NavArrowUp, Xmark } from "iconoir-react";

import { ActivityDialog } from "@/components/public/activity-dialog";
import type { ActivityConfig } from "@/lib/types";

import {
  ALL_PAY,
  EMPTY_FILTERS,
  SORT_OPTIONS,
  selectedTags,
  type Facets,
  type Filters,
  type Option,
  type SelectedTag,
} from "@/lib/use-songlist";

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

interface Props {
  facets: Facets;
  filters: Filters;
  onChange: (updater: (prev: Filters) => Filters) => void;
  activity?: ActivityConfig | null;
}

export function VsSearchFilter({ facets, filters, onChange, activity }: Props) {
  const activityReady = Boolean(activity?.enabled && activity.link && activity.content);
  const activityImmediate = activityReady && (activity?.show_delay_seconds ?? 3) === 0;
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [mode, setMode] = useState<"filter" | "activity">(activityImmediate ? "activity" : "filter");
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityWidth, setActivityWidth] = useState(124);
  const [activityInstant, setActivityInstant] = useState(activityImmediate);
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!activityReady) {
      setMode("filter");
      setActivityOpen(false);
      return;
    }
    const delay = activity?.show_delay_seconds ?? 3;
    if (delay === 0) {
      setMode("activity");
      return;
    }
    const timer = window.setTimeout(() => setMode("activity"), delay * 1000);
    return () => window.clearTimeout(timer);
  }, [activityReady, activity?.show_delay_seconds]);

  useLayoutEffect(() => {
    setActivityInstant(activityImmediate);
  }, [activityImmediate]);

  useEffect(() => {
    if (!activityInstant) return;
    const frame = requestAnimationFrame(() => setActivityInstant(false));
    return () => cancelAnimationFrame(frame);
  }, [activityInstant]);

  useEffect(() => {
    if (mode === "activity") setOpen(false);
  }, [mode]);

  useLayoutEffect(() => {
    if (!activity?.button_text) return;
    const probe = document.createElement("span");
    probe.style.cssText = "position:fixed;visibility:hidden;white-space:nowrap;font-family:var(--font-sans);font-size:16px;font-weight:700;";
    probe.textContent = activity.button_text;
    document.body.appendChild(probe);
    const width = Math.min(280, Math.max(88, Math.ceil(probe.offsetWidth + 60)));
    probe.remove();
    setActivityWidth(width);
  }, [activity?.button_text]);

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
  const togglePanel = () => {
    setOpen((value) => !value);
    setEverOpened(true);
  };

  return (
    <div
      className="sf-root"
      ref={rootRef}
      data-mode={mode}
      data-activity-immediate={activityImmediate ? "true" : undefined}
      data-activity-instant={activityInstant ? "true" : undefined}
    >
      <div className={`sf-box${open ? " is-open" : ""}`}>
        {tags.map((tag) => (
          <button
            key={`${tag.group}:${tag.value}`}
            type="button"
            className="sf-tag is-on" data-mark="×"
            title={`取消「${tag.label}」`}
            onClick={() => remove(tag)}
          >
            <span className="sf-tag-label">{tag.label}</span>
          </button>
        ))}

        <input
          className="sf-input"
          type="search"
          value={filters.search}
          onChange={(event) => onChange((prev) => ({ ...prev, search: event.target.value }))}
          placeholder="搜索歌名、歌手或拼音"
        />

        <div className="sf-actions">
          {tags.length || filters.search ? (
            <button
              type="button"
              className="sf-clear"
              title="清空搜索框"
              aria-label="清空搜索框"
              onClick={() => onChange(() => EMPTY_FILTERS)}
            >
              <Xmark aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            className={`sf-expand${open ? " is-open" : ""}`}
            aria-expanded={open}
            aria-controls="song-filters"
            title={open ? "收起筛选" : "展开筛选"}
            onClick={togglePanel}
          >
            <span className="t-icon-swap" data-state={open ? "b" : "a"}>
              <NavArrowDown className="t-icon" data-icon="a" aria-hidden="true" />
              <NavArrowUp className="t-icon" data-icon="b" aria-hidden="true" />
            </span>
          </button>
        </div>
      </div>

      {activity !== undefined ? (
        <button
          type="button"
          className={`sidebar-action sf-filter-toggle${open ? " is-open" : ""}${mode === "activity" ? " is-activity" : ""}`}
          style={{ "--activity-width": `${activityWidth}px` } as CSSProperties}
          data-mode={mode}
          aria-label={mode === "activity" ? activity?.button_text : open ? "关闭筛选面板" : "打开筛选面板"}
          aria-expanded={mode === "activity" ? undefined : open}
          aria-haspopup={mode === "activity" ? "dialog" : undefined}
          aria-controls={mode === "activity" ? "activity-dialog" : "song-filters"}
          title={mode === "activity" ? activity?.button_text : open ? "关闭筛选面板" : "打开筛选面板"}
          onClick={() => {
            if (mode === "activity" && activityReady) {
              setActivityOpen(true);
              if (activity?.restore_filter_on_open ?? true) setMode("filter");
            } else {
              togglePanel();
            }
          }}
        >
          <span className="sf-mode-label" key={mode}>
            {mode === "activity" ? activity?.button_text : "筛"}
          </span>
        </button>
      ) : null}

      <ActivityDialog activity={activity ?? null} open={activityOpen} onOpenChange={setActivityOpen} />

      {everOpened ? (
        <div
          className="sf-panel t-panel-slide"
          id="song-filters"
          data-open={open}
          aria-hidden={!open}
        >
          <div className="sf-group">
            <div className="sf-group-head">
              <span className="sf-group-label">排序</span>
            </div>
            <div className="sf-group-tags">
              {SORT_OPTIONS.map((option) => {
                const on = filters.sort === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`sf-tag${on ? " is-on" : ""}`}
                    data-mark={on ? "×" : "+"}
                    aria-pressed={on}
                    onClick={() => {
                      const next: Filters = {
                        ...filters,
                        sort: on ? "default" : option.value,
                      };
                      if (!on && selectedTags(next).length === 0) setOpen(false);
                      onChange(() => next);
                    }}
                  >
                    <span className="sf-tag-label">{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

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
    <div className="sf-group">
      <div className="sf-group-head">
        <span className="sf-group-label">{label}</span>
        {selected.length ? (
          <span className="sf-group-count">已选 {selected.length}</span>
        ) : null}
      </div>

      <div
        ref={tagsRef}
        className={`sf-group-tags${scrollable ? " is-scrollable" : ""}`}
      >
        {options.length === 0 ? (
          <span className="sf-group-empty">没有匹配项</span>
        ) : (
          options.map((option) => {
            const on = selected.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                className={`sf-tag${on ? " is-on" : ""}`}
                data-mark={on ? "×" : "+"}
                aria-pressed={on}
                onClick={() => onToggle(option.value)}
              >
                <span className="sf-tag-label">{labelOf(groupKey, option.value)}</span>
                <span className="sf-tag-count">{option.count}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
