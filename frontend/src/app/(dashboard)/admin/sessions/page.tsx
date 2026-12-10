"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  EditPencil,
  NavArrowLeft,
  NavArrowRight,
  NavArrowUp,
  NavArrowDown,
  Plus,
  Trash,
} from "iconoir-react";
import { toast } from "sonner";

import { SessionFormDialog } from "@/components/admin/session-form";
import { CalendarSyncPanel } from "@/components/admin/calendar-sync";
import { ErrorBox, Loading } from "@/components/admin/shell";
import { api } from "@/lib/api";
import { CAL_CAT_LABEL } from "@/lib/calendar";
import type { CalendarAdminPage, CalendarSessionAdmin } from "@/lib/types";

const PAGE_SIZE = 50;

export default function AdminSessionsPage() {
  const [data, setData] = useState<CalendarAdminPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [desc, setDesc] = useState(true);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<CalendarSessionAdmin | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<CalendarAdminPage>("/admin/calendar"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const sorted = useMemo(() => {
    const rows = [...(data?.sessions ?? [])];
    rows.sort((a, b) => {
      const left = `${a.date} ${a.time}`;
      const right = `${b.date} ${b.time}`;
      return desc ? right.localeCompare(left) : left.localeCompare(right);
    });
    return rows;
  }, [data, desc]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows = sorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const removeOne = async (session: CalendarSessionAdmin) => {
    const label = `${session.date} ${session.time} ${CAL_CAT_LABEL[session.cat]}`;
    if (!window.confirm(`确定删除 ${label} 这场？此操作会写入审计日志。`)) return;
    try {
      await api(`/admin/calendar/${session.id}`, { method: "DELETE" });
      toast.success("已删除");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Loading />;

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-baseline gap-2 text-xl font-semibold">
          直播场次
          <span className="text-sm font-normal text-muted-foreground">
            共 {data.total} 场
          </span>
        </h1>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
          className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90"
        >
          <Plus className="size-4" />
          新增场次
        </button>
      </div>

      <CalendarSyncPanel onChanged={load} />

      <div className="overflow-hidden rounded-2xl border border-border/70 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b bg-tint-slate/60 font-semibold text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 text-left">
                  <button
                    type="button"
                    onClick={() => setDesc((v) => !v)}
                    className="inline-flex items-center gap-0.5 transition-colors hover:text-foreground"
                  >
                    日期
                    <span className="t-icon-swap" data-state={desc ? "b" : "a"}>
                      <NavArrowUp className="t-icon size-3" data-icon="a" aria-hidden="true" />
                      <NavArrowDown className="t-icon size-3" data-icon="b" aria-hidden="true" />
                    </span>
                  </button>
                </th>
                <th className="w-16 px-3 py-2.5 text-left">时间</th>
                <th className="w-20 px-3 py-2.5 text-left">类型</th>
                <th className="w-28 px-3 py-2.5 text-left">标记</th>
                <th className="px-3 py-2.5 text-left">标题</th>
                <th className="w-24 px-3 py-2.5 text-left">回放BV</th>
                <th className="w-24 px-3 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="py-12 text-center text-sm text-muted-foreground"
                  >
                    还没有直播场次
                  </td>
                </tr>
              ) : (
                rows.map((session) => (
                  <tr
                    key={session.id}
                    className="border-b border-border/40 font-medium transition-colors last:border-0 hover:bg-tint-green/40"
                  >
                    <td className="px-3 py-2 tabular-nums">{session.date}</td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">
                      {session.time}
                    </td>
                    <td className="px-3 py-2">
                      <span className="rounded-md bg-tint-green px-1.5 py-0.5 text-brand-ink">
                        {CAL_CAT_LABEL[session.cat]}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {session.special ? (
                        <span className="rounded-md bg-tint-amber px-1.5 py-0.5 text-amber-900">
                          特别活动
                        </span>
                      ) : null}
                    </td>
                    <td
                      className="max-w-64 truncate px-3 py-2 text-muted-foreground"
                      title={session.title ?? ""}
                    >
                      {session.title}
                    </td>
                    <td className="px-3 py-2">
                      {session.bvid ? (
                        <a
                          href={`https://www.bilibili.com/video/${session.bvid}`}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="text-brand-ink underline decoration-border underline-offset-2 transition-colors hover:decoration-brand"
                        >
                          {session.bvid}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          title="编辑"
                          onClick={() => {
                            setEditing(session);
                            setFormOpen(true);
                          }}
                          className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-green hover:text-brand-ink"
                        >
                          <EditPencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title="删除"
                          onClick={() => void removeOne(session)}
                          className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-rose hover:text-red-700"
                        >
                          <Trash className="size-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 ? (
          <div className="flex items-center justify-between border-t px-4 py-2.5 text-sm">
            <span className="text-xs text-muted-foreground">
              第 {safePage} / {totalPages} 页 · 共 {sorted.length} 场
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="flex size-8 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted disabled:opacity-40"
              >
                <NavArrowLeft className="size-4" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="flex size-8 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted disabled:opacity-40"
              >
                <NavArrowRight className="size-4" />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <SessionFormDialog
        key={`${formOpen ? "open" : "closed"}:${editing?.id ?? "new"}`}
        open={formOpen}
        onOpenChange={setFormOpen}
        session={editing}
        onSaved={load}
      />
    </>
  );
}
