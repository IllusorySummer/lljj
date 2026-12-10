"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle, RefreshDouble, Xmark } from "iconoir-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card } from "@/components/admin/shell";
import { api } from "@/lib/api";
import { CAL_CAT_LABEL } from "@/lib/calendar";
import type { CalendarSyncLog, CalendarSyncStatus } from "@/lib/types";

const SYNC_FIELD_LABEL: Record<string, string> = {
  cat: "类型",
  special: "标记",
  bvid: "回放",
  title: "标题",
  tentative: "待定",
};

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function logSummary(entry: CalendarSyncLog): string {
  if (!entry.ok) return `失败：${entry.error || "未知错误"}`;
  const removed = entry.removed ? ` · 删除 ${entry.removed}` : "";
  return `新增 ${entry.added} · 纠正 ${entry.corrected} · 跳过 ${entry.skipped}${removed}`;
}

export function CalendarSyncPanel({ onChanged }: { onChanged: () => void }) {
  const [config, setConfig] = useState<CalendarSyncStatus | null>(null);
  const [running, setRunning] = useState<"schedule" | "replay" | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<CalendarSyncLog[] | null>(null);

  const load = useCallback(async () => {
    try {
      setConfig(await api<CalendarSyncStatus>("/admin/calendar/sync"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载自动更新配置失败");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runNow = async (pipeline: "schedule" | "replay") => {
    if (running) return;
    setRunning(pipeline);
    try {
      const entry = await api<CalendarSyncLog>(`/admin/calendar/sync/run/${pipeline}`, {
        method: "POST",
      });
      if (entry.ok) {
        toast.success(`更新完成：${logSummary(entry)}`);
        onChanged();
      } else {
        toast.error(`更新失败：${entry.error || "未知错误"}`);
      }
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败");
    } finally {
      setRunning(null);
    }
  };

  const openLogs = async () => {
    setLogsOpen(true);
    setLogs(null);
    try {
      const result = await api<{ logs: CalendarSyncLog[] }>("/admin/calendar/sync/logs");
      setLogs(result.logs);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载记录失败");
      setLogs([]);
    }
  };

  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">自动更新</h2>
        {config ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <SyncStatus enabled={config.schedule_enabled} label="日历自动更新" />
            <SyncStatus enabled={config.replay_enabled} label="回放自动更新" />
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Link
            href="/admin/settings/"
            className="rounded-xl border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
          >
            更新配置
          </Link>
          <button
            type="button"
            disabled={running !== null || !config}
            onClick={() => void runNow("schedule")}
            className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
          >
            <RefreshDouble className={running === "schedule" ? "size-3.5 animate-spin" : "size-3.5"} />
            {running === "schedule" ? "正在更新日历…" : "更新日历"}
          </button>
          <button
            type="button"
            disabled={running !== null || !config}
            onClick={() => void runNow("replay")}
            className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
          >
            <RefreshDouble className={running === "replay" ? "size-3.5 animate-spin" : "size-3.5"} />
            {running === "replay" ? "正在更新回放…" : "更新回放"}
          </button>
          <button
            type="button"
            onClick={() => void openLogs()}
            className="rounded-xl border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
          >
            更新记录
          </button>
        </div>
      </div>

      <Dialog open={logsOpen} onOpenChange={setLogsOpen}>
        <DialogContent className="w-[94vw] max-w-[1536px] sm:max-w-[1536px]">
          <DialogHeader>
            <DialogTitle>更新记录</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto text-sm">
            {logs === null ? (
              <p className="py-8 text-center text-muted-foreground">加载中…</p>
            ) : logs.length === 0 ? (
              <p className="py-8 text-center text-muted-foreground">暂无记录</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {logs.map((entry, index) => (
                  <li key={index} className="rounded-xl bg-tint-slate/60 px-4 py-3 text-xs">
                    <div>
                      <span className="font-medium tabular-nums">{formatTime(entry.at)}</span>
                      <span className="text-muted-foreground">
                        {" "}· {entry.trigger === "auto" ? "自动" : "手动"} · {entry.pipeline === "schedule" ? "日历" : entry.pipeline === "replay" ? "回放" : "全部"} ·{" "}
                      </span>
                      <span className={entry.ok ? "" : "text-red-700"}>{logSummary(entry)}</span>
                    </div>
                    {entry.items && entry.items.length > 0 ? (
                      <ul className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2">
                        {entry.items.map((item, itemIndex) => (
                          <li key={itemIndex} className="flex items-baseline gap-2">
                            <span
                              className={
                                item.action === "added"
                                  ? "shrink-0 text-green-700"
                                  : item.action === "removed"
                                    ? "shrink-0 text-red-700"
                                    : "shrink-0 text-amber-700"
                              }
                            >
                              {item.action === "added" ? "新增" : item.action === "removed" ? "删除" : "纠正"}
                            </span>
                            <span className="shrink-0 tabular-nums">{item.date} {item.time}</span>
                            <span>
                              {CAL_CAT_LABEL[item.cat]}{item.special ? "/特别活动" : ""}
                            </span>
                            {item.title ? <span className="truncate text-muted-foreground">{item.title}</span> : null}
                            {item.fields && item.fields.length > 0 ? (
                              <span className="shrink-0 text-muted-foreground">
                                （改了 {item.fields.map((f) => SYNC_FIELD_LABEL[f] ?? f).join("、")}）
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function SyncStatus({ enabled, label }: { enabled: boolean; label: string }) {
  const Icon = enabled ? CheckCircle : Xmark;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className={enabled ? "size-3.5 text-brand-strong" : "size-3.5 text-muted-foreground"} />
      {label}{enabled ? "已开启" : "未开启"}
    </span>
  );
}
