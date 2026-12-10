"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import {
  CheckCircle,
  CloudDownload,
  RefreshDouble,
  WarningTriangle,
} from "iconoir-react";
import { toast } from "sonner";

import { Card, ErrorBox, PageHeader } from "@/components/admin/shell";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  FIELD_LABELS,
  RESOLVE_UPSTREAM,
  type ConflictedUpstream,
  type FieldDiff,
  type SyncApplyResult,
  type SyncItemKind,
  type SyncPreview,
  type UpstreamConfig,
  type OtherImportConfig,
  type PreviewJob,
  type PreviewJobResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type ResolveMode = "local" | "upstream" | "custom";

interface Resolution {
  mode: ResolveMode;
  custom: string;
}

interface SyncItem {
  kind: SyncItemKind;
  key: string;
  localId: string | null;
  upstreamId: number;
  name: string;
  singer: string;
  note: string;
  fields: FieldDiff[];
}

const KIND_STYLE: Record<SyncItemKind, string> = {
  removed: "bg-tint-rose text-red-900",
  new: "bg-tint-green text-brand-ink",
  mergeable: "bg-tint-blue text-blue-900",
  conflict: "bg-tint-amber text-amber-900",
};

const KIND_LABEL: Record<SyncItemKind, string> = {
  removed: "上游已删除",
  new: "上游新增",
  mergeable: "上游有变动",
  conflict: "需要解冲突",
};

const FIELD_PREVIEW_LIMIT = 8;

function show(value: unknown): string {
  if (value === null || value === undefined || value === "") return "空";
  return String(value);
}

function diffSummary(fields: FieldDiff[]): string {
  return fields
    .map((item) => FIELD_LABELS[item.field] ?? item.field)
    .join("、");
}

export default function AdminSyncPage() {
  const pathname = usePathname();
  const otherMode = pathname.startsWith("/admin/import-other");
  const { can } = useAuth();
  const configEditable = can("sync:run");
  const [upstream, setUpstream] = useState<UpstreamConfig | OtherImportConfig | null>(null);
  const [upstreamDraft, setUpstreamDraft] = useState<UpstreamConfig | OtherImportConfig | null>(null);
  const [configSaving, setConfigSaving] = useState(false);
  const [testingAI, setTestingAI] = useState(false);
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [resolved, setResolved] = useState<Record<string, Record<string, string>>>({});
  const [resolving, setResolving] = useState<ConflictedUpstream | null>(null);
  const [fetching, setFetching] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyJob = useCallback((job: PreviewJob | null) => {
    if (!job) {
      setFetching(false);
      return;
    }
    if (job.kind !== (otherMode ? "other" : "starbot")) {
      setFetching(false);
      return;
    }
    if (job.status === "running") {
      setFetching(true);
      setPreview(null);
      setError(null);
      return;
    }
    setFetching(false);
    if (job.kind !== (otherMode ? "other" : "starbot") || job.status === "error") {
      if (job.status === "error") {
        setError(job.error || "抓取失败");
        setPreview(null);
      }
      return;
    }
    if (job.result) {
      setPreview(job.result);
      setResolved({});
      setSelected(
        new Set([
          ...job.result.new.map((song) => `new:${song.upstream_id}`),
          ...job.result.mergeable.map((song) => `mergeable:${song.local_id}`),
        ]),
      );
      setError(null);
    }
  }, [otherMode]);

  useEffect(() => {
    let active = true;
    api<UpstreamConfig | OtherImportConfig>(otherMode ? "/admin/sync/other/config" : "/admin/sync/config")
      .then((doc) => {
        if (!active) return;
        const current = doc;
        setUpstream(current);
        setUpstreamDraft(current);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "加载同步配置失败");
      });
    return () => {
      active = false;
    };
  }, [otherMode, applyJob]);

  useEffect(() => {
    let active = true;
    api<PreviewJobResponse>(`/admin/sync/preview/job?kind=${otherMode ? "other" : "starbot"}`)
      .then((doc) => {
        if (active) applyJob(doc.job);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "加载抓取状态失败");
      });
    return () => {
      active = false;
    };
  }, [otherMode, applyJob]);

  useEffect(() => {
    if (!fetching) return;
    let active = true;
    let busy = false;
    const poll = async () => {
      if (busy) return;
      busy = true;
      try {
        const doc = await api<PreviewJobResponse>(`/admin/sync/preview/job?kind=${otherMode ? "other" : "starbot"}`);
        if (active) applyJob(doc.job);
      } catch (err) {
        if (active) {
          setFetching(false);
          setError(err instanceof Error ? err.message : "获取抓取状态失败");
        }
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    void poll();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [fetching, applyJob]);

  const configDirty =
    JSON.stringify(upstream) !== JSON.stringify(upstreamDraft);

  const saveConfig = async () => {
    if (!upstreamDraft || configSaving) return;
    setConfigSaving(true);
    setError(null);
    try {
      const updated = await api<UpstreamConfig | OtherImportConfig>(otherMode ? "/admin/sync/other/config" : "/admin/sync/config", {
        method: "PUT",
        body: upstreamDraft,
      });
      setUpstream(updated);
      setUpstreamDraft(updated);
      toast.success(otherMode ? "其它导入配置已保存" : "StarBot导入配置已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setConfigSaving(false);
    }
  };

  const testAI = async () => {
    if (!upstreamDraft || testingAI) return;
    setTestingAI(true);
    try {
      const result = await api<{ ok: boolean; message: string }>("/admin/sync/other/test-ai", {
        method: "POST",
        body: upstreamDraft,
      });
      toast[result.ok ? "success" : "error"](result.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 测试失败");
    } finally {
      setTestingAI(false);
    }
  };

  const items = useMemo<SyncItem[]>(() => {
    if (!preview) return [];
    return [
      ...preview.removed_upstream.map((song) => ({
        kind: "removed" as const,
        key: `removed:${song.local_id}`,
        localId: song.local_id,
        upstreamId: song.upstream_id,
        name: song.name,
        singer: song.singer,
        note: `上游 id ${song.upstream_id}`,
        fields: [],
      })),
      ...preview.new.map((song) => ({
        kind: "new" as const,
        key: `new:${song.upstream_id}`,
        localId: null,
        upstreamId: song.upstream_id,
        name: song.name,
        singer: song.singer,
        note: song.duplicate_in_batch ? "上游有同名同歌手记录" : song.language || "未分类",
        fields: [],
      })),
      ...preview.mergeable.map((song) => ({
        kind: "mergeable" as const,
        key: `mergeable:${song.local_id}`,
        localId: song.local_id,
        upstreamId: song.upstream_id,
        name: song.name,
        singer: song.singer,
        note: diffSummary(song.fields),
        fields: song.fields,
      })),
      ...preview.conflict.map((song) => ({
        kind: "conflict" as const,
        key: `conflict:${song.local_id}`,
        localId: song.local_id,
        upstreamId: song.upstream_id,
        name: song.name,
        singer: song.singer,
        note: diffSummary(song.fields),
        fields: song.fields,
      })),
    ];
  }, [preview]);

  const runPreview = async () => {
    const validConfig = otherMode
      ? Boolean((upstreamDraft as OtherImportConfig | null)?.url)
      : Boolean((upstreamDraft as UpstreamConfig | null)?.host && (upstreamDraft as UpstreamConfig | null)?.uid);
    if (!validConfig) {
      setError(otherMode ? "请先填写歌单链接" : "请先填写 StarBot 链接");
      return;
    }
    setError(null);
    try {
      const response = await api<PreviewJobResponse>(otherMode ? "/admin/sync/other/preview" : "/admin/sync/preview", {
        method: "POST",
        body: { config: upstreamDraft },
      });
      applyJob(response.job);
    } catch (err) {
      const message = err instanceof Error ? err.message : "抓取失败";
      setFetching(false);
      setError(message);
      setPreview(null);
      toast.error(message);
    }
  };

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const count = (kind: SyncItemKind) => items.filter((item) => item.kind === kind).length;

  const chosenNew = items.filter((item) => item.kind === "new" && selected.has(item.key)).length;
  const chosenRemoved = items.filter(
    (item) => item.kind === "removed" && selected.has(item.key),
  ).length;
  const chosenMerge = items.filter(
    (item) => item.kind === "mergeable" && selected.has(item.key),
  ).length;
  const chosenConflict = Object.keys(resolved).length;

  const totalChosen = chosenNew + chosenRemoved + chosenMerge + chosenConflict;

  const clearPreview = async () => {
    try {
      await api(`/admin/sync/preview/job/clear?kind=${otherMode ? "other" : "starbot"}`, { method: "POST" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清除抓取结果失败");
    }
    setPreview(null);
    setSelected(new Set());
    setResolved({});
  };

  const apply = async () => {
    if (!preview || applying) return;
    setApplying(true);

    const body = {
      snapshot_id: preview.snapshot_id,
      new_upstream_ids: items
        .filter((item) => item.kind === "new" && selected.has(item.key))
        .map((item) => item.upstreamId),
      delete_local_ids: items
        .filter((item) => item.kind === "removed" && selected.has(item.key))
        .map((item) => item.localId),
      merge_local_ids: items
        .filter((item) => item.kind === "mergeable" && selected.has(item.key))
        .map((item) => item.localId),
      resolve: Object.fromEntries(
        Object.entries(resolved).flatMap(([localId, fields]) =>
          Object.entries(fields).map(([field, value]) => [`${localId}.${field}`, value]),
        ),
      ),
    };

    try {
      const result = await api<SyncApplyResult>(otherMode ? "/admin/sync/other/apply" : "/admin/sync/apply", {
        method: "POST",
        body,
      });
      toast.success(result.message);
      await clearPreview();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "应用失败");
    } finally {
      setApplying(false);
    }
  };

  const selectAll = () =>
    setSelected(new Set(items.filter((item) => item.kind !== "conflict").map((item) => item.key)));

  const selectNew = () =>
    setSelected(new Set(items.filter((item) => item.kind === "new").map((item) => item.key)));

  return (
    <>
      <PageHeader
        title={otherMode ? "从其它导入歌单" : "从StarBot导入歌单"}
        description={otherMode ? "通过 AI 解析外部歌单，理论上支持所有歌单网站，但不保证绝对正确，需人工检查后再导入。" : undefined}
      />

      <Card className="mb-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">{otherMode ? "导入配置" : "同步配置"}</h2>
            <div className="flex flex-wrap gap-2">
              {otherMode && configEditable ? (
                <button
                  type="button"
                  onClick={testAI}
                  disabled={testingAI || configSaving || !upstreamDraft}
                  className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50"
                >
                  {testingAI ? <RefreshDouble className="size-4 animate-spin" /> : null}
                  {testingAI ? "测试中…" : "测试AI"}
                </button>
              ) : null}
              {configEditable ? (
                <button
                  type="button"
                  onClick={saveConfig}
                  disabled={configSaving || !configDirty}
                  className="rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-40"
                >
                  {configSaving ? "保存中…" : "保存配置"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={runPreview}
                disabled={fetching || (otherMode ? !((upstreamDraft as OtherImportConfig | null)?.url) : !((upstreamDraft as UpstreamConfig | null)?.host && (upstreamDraft as UpstreamConfig | null)?.uid))}
                className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50"
              >
                <span className="t-icon-swap" data-state={fetching ? "b" : "a"}>
                  <CloudDownload className="t-icon size-4" data-icon="a" aria-hidden="true" />
                  <RefreshDouble className="t-icon size-4 animate-spin" data-icon="b" aria-hidden="true" />
                </span>
                {fetching ? "正在抓取…" : "抓取预览"}
              </button>
            </div>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">{otherMode ? "歌单链接" : "StarBot链接"}</span>
            <input
              value={otherMode ? (upstreamDraft as OtherImportConfig | null)?.url ?? "" : (upstreamDraft as UpstreamConfig | null)?.link ?? ""}
              disabled={!configEditable || configSaving || !upstreamDraft}
              onChange={(e) =>
                setUpstreamDraft((prev) => prev ? (otherMode ? { ...prev, url: e.target.value } : { ...prev, link: e.target.value }) : prev)
              }
              placeholder={otherMode ? "https://example.com/songlist" : "https://bot.starlwr.com/?uid=..."}
              className="t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:bg-tint-slate/50"
            />
          </label>
          {otherMode ? <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-muted-foreground">AI Base URL</span><input value={(upstreamDraft as OtherImportConfig | null)?.ai_base_url ?? ""} disabled={!configEditable || configSaving} onChange={(e) => setUpstreamDraft((prev) => prev ? { ...prev, ai_base_url: e.target.value } : prev)} className="t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm" /></label>
            <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-muted-foreground">AI 模型</span><input value={(upstreamDraft as OtherImportConfig | null)?.ai_model ?? ""} disabled={!configEditable || configSaving} onChange={(e) => setUpstreamDraft((prev) => prev ? { ...prev, ai_model: e.target.value } : prev)} className="t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm" /></label>
            <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-muted-foreground">AI API Key</span><input type="password" value={(upstreamDraft as OtherImportConfig | null)?.ai_api_key ?? ""} disabled={!configEditable || configSaving} onChange={(e) => setUpstreamDraft((prev) => prev ? { ...prev, ai_api_key: e.target.value } : prev)} className="t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm" /></label>
            <label className="flex flex-col gap-1.5 sm:col-span-3"><span className="text-xs font-medium text-muted-foreground">AI 提示词</span><textarea rows={8} value={(upstreamDraft as OtherImportConfig | null)?.prompt ?? ""} disabled={!configEditable || configSaving} onChange={(e) => setUpstreamDraft((prev) => prev ? { ...prev, prompt: e.target.value } : prev)} placeholder="留空时使用通用默认提示词" className="t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm" /></label>
          </div> : null}
        </div>
      </Card>

      {error ? <ErrorBox message={error} /> : null}

      {fetching ? (
        <Card className="mb-4">
          <div className="flex items-center justify-center gap-3 py-8 text-sm text-muted-foreground">
            <RefreshDouble className="size-5 animate-spin" />
            <p>正在抓取，可刷新或离开页面，完成后返回即可查看结果。</p>
          </div>
        </Card>
      ) : null}

      {!fetching && (otherMode ? Boolean((upstreamDraft as OtherImportConfig | null)?.url) : Boolean((upstreamDraft as UpstreamConfig | null)?.host && (upstreamDraft as UpstreamConfig | null)?.uid)) && !preview && !error ? (
        <Card>
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <CloudDownload className="size-10 text-muted-foreground/40" />
            <p className="font-medium">还没有抓取</p>
          </div>
        </Card>
      ) : null}

      {preview ? (
        <div className="flex flex-col gap-4">
          {preview.warnings.length ? (
            <div className="flex flex-col gap-2">
              {preview.warnings.map((warning, index) => (
                <div
                  key={index}
                  className="flex items-start gap-2.5 rounded-xl bg-tint-amber px-4 py-3 text-sm text-amber-900"
                >
                  <WarningTriangle className="mt-0.5 size-4 shrink-0" />
                  <p>{warning}</p>
                </div>
              ))}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Metric label="上游已删除" value={count("removed")} tone="rose" />
            <Metric label="上游新增" value={count("new")} tone="green" />
            <Metric label="上游有变动" value={count("mergeable")} tone="blue" />
            <Metric label="需要解冲突" value={count("conflict")} tone="amber" />
          </div>

          <Card className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div>
                <h2 className="font-semibold">
                  待同步列表
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    已选 {totalChosen} 项
                  </span>
                </h2>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={selectNew}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
                >
                  只选新增
                </button>
                <button
                  type="button"
                  onClick={selectAll}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
                >
                  全选所有
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
                >
                  全不选
                </button>
              </div>
            </div>

            {items.length === 0 ? (
              <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <CheckCircle className="size-4 text-green-600" />
                已是最新，没有需要同步的内容
              </p>
            ) : (
              <div className="max-h-[32rem] overflow-y-auto">
                {items.map((item) => {
                  const isConflict = item.kind === "conflict";
                  const handled = isConflict && Boolean(resolved[item.localId ?? ""]);
                  const detailed = item.kind === "mergeable" || isConflict;
                  return (
                    <div
                      key={item.key}
                      className="flex flex-col gap-1.5 border-b border-border/40 px-4 py-2.5 transition-colors last:border-0 hover:bg-tint-slate/40"
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={isConflict ? handled : selected.has(item.key)}
                          disabled={isConflict}
                          onChange={() => toggle(item.key)}
                          className="size-4 shrink-0 accent-[var(--brand-strong)] disabled:opacity-60"
                        />
                        <span
                          className={cn(
                            "shrink-0 rounded-md px-1.5 py-0.5 text-xs",
                            KIND_STYLE[item.kind],
                          )}
                        >
                          {KIND_LABEL[item.kind]}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {item.name}
                        </span>
                        <span className="hidden min-w-0 flex-1 truncate text-sm text-muted-foreground sm:block">
                          {item.singer}
                        </span>
                        {detailed ? null : (
                          <span className="hidden max-w-56 truncate text-xs text-muted-foreground md:block">
                            {item.note}
                          </span>
                        )}
                        {isConflict ? (
                          <button
                            type="button"
                            onClick={() => setResolving(preview.conflict.find((song) => song.local_id === item.localId) ?? null)}
                            className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs transition-colors hover:bg-tint-amber"
                          >
                            {handled ? "重新解冲突" : "解冲突"}
                          </button>
                        ) : null}
                      </div>

                      {detailed ? (
                        <ul className="flex flex-col gap-1 pl-7">
                          {item.fields.slice(0, FIELD_PREVIEW_LIMIT).map((field) => (
                            <li
                              key={field.field}
                              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
                            >
                              <span className="shrink-0 font-medium text-muted-foreground">
                                {FIELD_LABELS[field.field] ?? field.field}
                              </span>
                              {isConflict ? (
                                <>
                                  <span className="shrink-0 text-muted-foreground">
                                    基线「{show(field.baseline)}」
                                  </span>
                                  <span className="font-medium text-red-800">
                                    本地「{show(field.local)}」
                                  </span>
                                  <span className="text-muted-foreground">→</span>
                                  <span className="font-medium text-blue-800">
                                    上游「{show(field.upstream)}」
                                  </span>
                                </>
                              ) : (
                                <>
                                  <span className="break-all text-muted-foreground">
                                    {show(field.local)}
                                  </span>
                                  <span className="text-muted-foreground">→</span>
                                  <span className="break-all font-medium text-blue-800">
                                    {show(field.upstream)}
                                  </span>
                                  <CheckCircle className="size-3.5 shrink-0 self-center text-green-600" />
                                </>
                              )}
                            </li>
                          ))}
                          {item.fields.length > FIELD_PREVIEW_LIMIT ? (
                            <li className="text-xs text-muted-foreground">
                              还有 {item.fields.length - FIELD_PREVIEW_LIMIT} 个字段……
                            </li>
                          ) : null}
                        </ul>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => void clearPreview()}
              className="rounded-xl border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
            >
              取消
            </button>
            <button
              type="button"
              onClick={apply}
              disabled={applying || totalChosen === 0}
              className="flex items-center gap-2 rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
            >
              {applying ? <RefreshDouble className="size-4 animate-spin" /> : null}
              确认同步 {totalChosen} 项
            </button>
          </div>
        </div>
      ) : null}

      <ConflictDialog
        target={resolving}
        onOpenChange={(next) => !next && setResolving(null)}
        onSave={(localId, fields) => {
          setResolved((prev) => ({ ...prev, [localId]: fields }));
          setResolving(null);
        }}
      />

    </>
  );
}

function ConflictDialog({
  target,
  onOpenChange,
  onSave,
}: {
  target: ConflictedUpstream | null;
  onOpenChange: (value: boolean) => void;
  onSave: (localId: string, fields: Record<string, string>) => void;
}) {
  const [state, setState] = useState<Record<string, Resolution>>({});
  const [syncedKey, setSyncedKey] = useState<string | null>(null);

  const targetKey = target?.local_id ?? null;
  if (target && targetKey !== syncedKey) {
    const initial: Record<string, Resolution> = {};
    for (const item of target.fields) {
      initial[item.field] = {
        mode: "local",
        custom: show(item.local) === "空" ? "" : String(item.local ?? ""),
      };
    }
    setSyncedKey(targetKey);
    setState(initial);
  }

  const fields = target?.fields ?? [];

  const setMode = (item: FieldDiff, mode: ResolveMode) => {
    setState((prev) => ({
      ...prev,
      [item.field]: {
        mode,
        custom:
          mode === "upstream"
            ? String(item.upstream ?? "")
            : mode === "local"
              ? String(item.local ?? "")
              : (prev[item.field]?.custom ?? ""),
      },
    }));
  };

  const setCustom = (field: string, value: string) =>
    setState((prev) => ({
      ...prev,
      [field]: { mode: "custom", custom: value },
    }));

  const acceptAllUpstream = () => {
    const next: Record<string, Resolution> = {};
    for (const item of fields) {
      next[item.field] = { mode: "upstream", custom: String(item.upstream ?? "") };
    }
    setState(next);
  };

  const save = () => {
    if (!target) return;
    const out: Record<string, string> = {};
    for (const item of fields) {
      const resolution = state[item.field];
      if (!resolution) continue;
      if (resolution.mode === "upstream") out[item.field] = RESOLVE_UPSTREAM;
      else if (resolution.mode === "custom") out[item.field] = resolution.custom;
    }
    onSave(target.local_id, out);
  };

  return (
    <Dialog open={target !== null} onOpenChange={(next) => !next && onOpenChange(false)}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <WarningTriangle className="size-4" />
            解冲突：{target?.name}
          </DialogTitle>
          <DialogDescription>
            这一类字段两边都改过，且改成了不同的值。逐字段选一个结果，「基线」是这首歌上次跟上游对齐时的值，用来判断各自改了什么。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[26rem] overflow-y-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="border-b bg-tint-slate/60 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">字段</th>
                <th className="px-3 py-2 text-left font-semibold">基线</th>
                <th className="px-3 py-2 text-left font-semibold">当前</th>
                <th className="px-3 py-2 text-left font-semibold">上游</th>
                <th className="px-3 py-2 text-left font-semibold">取值</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((item) => {
                const resolution = state[item.field];
                const mode = resolution?.mode ?? "local";
                return (
                  <tr
                    key={item.field}
                    className="border-b border-border/40 last:border-0"
                  >
                    <td className="px-3 py-2 align-top font-medium">
                      {FIELD_LABELS[item.field] ?? item.field}
                    </td>
                    <td className="max-w-32 truncate px-3 py-2 align-top text-muted-foreground">
                      {show(item.baseline)}
                    </td>
                    <td
                      className={cn(
                        "max-w-40 truncate px-3 py-2 align-top",
                        mode === "local" && "font-semibold text-brand-ink",
                      )}
                    >
                      {show(item.local)}
                    </td>
                    <td
                      className={cn(
                        "max-w-40 truncate px-3 py-2 align-top",
                        mode === "upstream" && "font-semibold text-brand-ink",
                      )}
                    >
                      {show(item.upstream)}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="flex flex-col gap-1.5">
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name={`resolve-${item.field}`}
                            checked={mode === "local"}
                            onChange={() => setMode(item, "local")}
                            className="size-3.5 accent-[var(--brand-strong)]"
                          />
                          <span className="text-xs">用当前</span>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name={`resolve-${item.field}`}
                            checked={mode === "upstream"}
                            onChange={() => setMode(item, "upstream")}
                            className="size-3.5 accent-[var(--brand-strong)]"
                          />
                          <span className="text-xs">用上游</span>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name={`resolve-${item.field}`}
                            checked={mode === "custom"}
                            onChange={() => setCustom(item.field, resolution?.custom ?? "")}
                            className="size-3.5 accent-[var(--brand-strong)]"
                          />
                          <span className="shrink-0 text-xs">自定义</span>
                        </label>
                        <input
                          value={resolution?.custom ?? ""}
                          onChange={(event) => setCustom(item.field, event.target.value)}
                          onFocus={() => setCustom(item.field, resolution?.custom ?? "")}
                          className="w-full rounded-lg border border-border bg-white px-2 py-1 text-xs outline-none transition-colors focus:border-brand focus:ring-2 focus:ring-brand/15"
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <DialogFooter>
          <button
            type="button"
            onClick={acceptAllUpstream}
            className="rounded-xl border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
          >
            全部接受上游
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-xl border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
          >
            取消
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90"
          >
            保存解冲突结果
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "rose" | "green" | "blue" | "amber";
}) {
  const tones = {
    rose: "text-red-800",
    green: "text-green-700",
    blue: "text-blue-800",
    amber: "text-amber-800",
  };
  return (
    <div className="rounded-2xl border border-border/70 bg-white p-4 shadow-sm">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1.5 text-2xl font-semibold tabular-nums ${tones[tone]}`}>
        <span className="t-digit-group is-animating" key={value}>
          {[...String(value)].map((char, index) => (
            <span
              className="t-digit"
              key={index}
              data-stagger={Math.min(index, 2)}
            >
              {char}
            </span>
          ))}
        </span>
      </p>
    </div>
  );
}
