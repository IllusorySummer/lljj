"use client";

import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { zhCN } from "react-day-picker/locale";
import { Calendar as CalendarIcon } from "iconoir-react";

import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";

function parseDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function DateField({
  value,
  onChange,
  className,
  disabled = false,
}: {
  value: string;
  onChange: (next: string) => void;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = parseDate(value);

  return (
    <Popover.Root open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <Popover.Trigger
        disabled={disabled}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:cursor-not-allowed disabled:bg-tint-slate/50 disabled:text-muted-foreground",
          !selected && "text-muted-foreground",
          className,
        )}
      >
        {value || "选择日期"}
        <CalendarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} className="z-50">
          <Popover.Popup className="rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
            <Calendar
              mode="single"
              locale={zhCN}
              selected={selected}
              defaultMonth={selected}
              onSelect={(date) => {
                if (date) onChange(formatDate(date));
                setOpen(false);
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
