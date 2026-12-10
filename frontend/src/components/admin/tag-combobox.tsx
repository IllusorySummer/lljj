"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Xmark } from "iconoir-react";

import { cn } from "@/lib/utils";

export function TagCombobox({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string[];
  options: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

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
      options.filter(
        (option) => !value.includes(option) && option.includes(typed),
      ),
    [options, value, typed],
  );

  const isNew = typed.length > 0 && !options.includes(typed) && !value.includes(typed);

  const add = (raw: string) => {
    const tag = raw.trim();
    if (!tag || value.includes(tag)) {
      setText("");
      return;
    }
    onChange([...value, tag]);
    setText("");
    inputRef.current?.focus();
  };

  const remove = (tag: string) => onChange(value.filter((item) => item !== tag));

  return (
    <div className="relative" ref={rootRef}>
      <div
        className={cn(
          "t-input flex min-h-9.5 flex-wrap items-center gap-1 rounded-xl border bg-white px-2 py-1",
          open ? "border-brand/50" : "border-border",
        )}
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
          inputRef.current?.focus();
        }}
      >
        {value.map((tag) => (
          <span
            key={tag}
            className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-md bg-tint-green px-1.5 py-0.5 text-xs text-brand-ink"
          >
            <span className="truncate">{tag}</span>
            <button
              type="button"
              title={`移除「${tag}」`}
              aria-label={`移除「${tag}」`}
              onClick={(event) => {
                event.stopPropagation();
                remove(tag);
              }}
              className="shrink-0 rounded-sm opacity-60 transition-opacity hover:opacity-100"
            >
              <Xmark className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add(available[0] ?? typed);
            } else if (event.key === "Backspace" && !text && value.length) {
              remove(value[value.length - 1]);
            } else if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder={value.length ? "" : placeholder}
          aria-label={ariaLabel}
          className="h-6 min-w-20 flex-1 border-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
        />
      </div>

      {open ? (
        <div className="t-panel-slide absolute inset-x-0 top-[calc(100%+6px)] z-40 max-h-56 overflow-y-auto rounded-xl border border-border/70 bg-white/95 p-1 shadow-xl backdrop-blur-xl" data-open="true">
          {isNew ? (
            <button
              type="button"
              onClick={() => add(typed)}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-tint-green"
            >
              <Plus className="size-3.5 shrink-0 text-brand-ink" aria-hidden="true" />
              新增「<span className="font-medium">{typed}</span>」
            </button>
          ) : null}

          {available.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => add(option)}
              className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-tint-green"
            >
              {option}
            </button>
          ))}

          {!isNew && available.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {options.length ? "没有匹配的标签" : "还没有任何标签，直接输入回车即可新建"}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
