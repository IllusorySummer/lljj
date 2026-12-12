"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { EditPencil, Eye, EyeClosed, NavArrowDown, NavArrowLeft, NavArrowRight, NavArrowUp, Plus, Trash, PinSolid } from "iconoir-react";
import { toast } from "sonner";

import { AdminSongFilter } from "@/components/admin/song-filter";
import {
  ErrorBox,
  Loading,
  PageHeader,
} from "@/components/admin/shell";
import { SongFormDialog } from "@/components/admin/song-form";
import { BiliIcon } from "@/components/ui/bili-icon";
import { api } from "@/lib/api";
import { splitTags, type SongAdmin, type SongAdminPage } from "@/lib/types";
import { EMPTY_FILTERS, useFilteredSongs, type Filters } from "@/lib/use-songlist";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 50;

type SortKey = "seq" | "name" | "singer" | "language" | "style";

export default function AdminSongsPage() {
  const [data, setData] = useState<SongAdminPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [visibility, setVisibility] = useState<"all" | "visible" | "hidden">("all");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "seq",
    desc: false,
  });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<SongAdmin | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<SongAdminPage>("/admin/songs"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const songs = useMemo(() => data?.songs ?? [], [data]);
  const { filtered: matched, facets } = useFilteredSongs(songs, filters);

  const languages = useMemo(() => distinctTags(songs, (s) => s.language), [songs]);
  const styles = useMemo(() => distinctTags(songs, (s) => s.style), [songs]);
  const singers = useMemo(() => distinctTags(songs, (s) => s.singer), [songs]);

  const filtered = useMemo(() => {
    const rows = matched.filter((song) => {
      if (visibility === "visible" && !song.visible) return false;
      if (visibility === "hidden" && song.visible) return false;
      return true;
    });

    const direction = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const left = a[sort.key];
      const right = b[sort.key];
      if (typeof left === "number" && typeof right === "number") {
        return (left - right) * direction;
      }
      return String(left).localeCompare(String(right), "zh") * direction;
    });
  }, [matched, visibility, sort]);

  const filterKey = `${filters.search}|${filters.singers.join()}|${filters.languages.join()}|${filters.styles.join()}|${filters.pays.join()}|${visibility}`;
  const [lastFilterKey, setLastFilterKey] = useState(filterKey);
  if (filterKey !== lastFilterKey) {
    setLastFilterKey(filterKey);
    setPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const allOnPageSelected =
    rows.length > 0 && rows.every((song) => selected.has(song.id));

  const togglePage = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) rows.forEach((song) => next.delete(song.id));
      else rows.forEach((song) => next.add(song.id));
      return next;
    });
  };

  const runBulk = async (
    label: string,
    body: Record<string, unknown>,
    path = "/admin/songs/bulk-update",
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api<{ updated?: number; deleted?: number }>(path, {
        method: "POST",
        body,
      });
      toast.success(`${label}：${result.updated ?? result.deleted ?? 0} 首`);
      setSelected(new Set());
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const removeOne = async (song: SongAdmin) => {
    if (!window.confirm(`确定删除《${song.name}》？此操作会写入审计日志。`)) return;
    try {
      await api(`/admin/songs/${song.id}`, { method: "DELETE" });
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
      <PageHeader
        title={
          <span className="flex items-baseline gap-2">
            歌单管理
            <span className="text-sm font-normal text-muted-foreground">
              共 {data.total} 首
            </span>
          </span>
        }
        actions={
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
            className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90"
          >
            <Plus className="size-4" />
            新增歌曲
          </button>
        }
      />

      <div className="mb-3 flex flex-wrap items-start gap-2">
        <AdminSongFilter
          facets={facets}
          filters={filters}
          onChange={setFilters}
        />

        <div className="flex gap-1 rounded-xl border border-border bg-white p-1">
          {(
            [
              ["all", "全部"],
              ["visible", "可见"],
              ["hidden", "已隐藏"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setVisibility(key)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                visibility === key
                  ? "bg-brand-strong text-white"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {selected.size > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-tint-green px-3 py-2 text-sm">
          <span className="font-medium text-brand-ink">
            已选 {selected.size} 首
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runBulk("已显示", { ids: [...selected], visible: true })
            }
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs transition-colors hover:bg-white/70 disabled:opacity-50"
          >
            <Eye className="size-3.5" />
            显示
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runBulk("已隐藏", { ids: [...selected], visible: false })
            }
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs transition-colors hover:bg-white/70 disabled:opacity-50"
          >
            <EyeClosed className="size-3.5" />
            隐藏
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`确定删除选中的 ${selected.size} 首？`)) return;
              void runBulk(
                "已删除",
                { ids: [...selected] },
                "/admin/songs/bulk-delete",
              );
            }}
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs text-red-700 transition-colors hover:bg-white/70 disabled:opacity-50"
          >
            <Trash className="size-3.5" />
            删除
          </button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="ml-auto text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            取消选择
          </button>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-2xl border border-border/70 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b bg-tint-slate/60 font-semibold text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={allOnPageSelected}
                    onChange={togglePage}
                    className="size-4 accent-[var(--brand-strong)]"
                  />
                </th>
                <th className="w-14 px-2 py-2.5 text-right">
                  <SortButton
                    label="#"
                    active={sort.key === "seq"}
                    desc={sort.desc}
                    onClick={() =>
                      setSort((s) => ({
                        key: "seq",
                        desc: s.key === "seq" ? !s.desc : false,
                      }))
                    }
                  />
                </th>
                <th className="px-3 py-2.5 text-left">
                  <SortButton
                    label="歌名"
                    active={sort.key === "name"}
                    desc={sort.desc}
                    onClick={() =>
                      setSort((s) => ({
                        key: "name",
                        desc: s.key === "name" ? !s.desc : false,
                      }))
                    }
                  />
                </th>
                <th className="px-3 py-2.5 text-left">
                  <SortButton
                    label="歌手"
                    active={sort.key === "singer"}
                    desc={sort.desc}
                    onClick={() =>
                      setSort((s) => ({
                        key: "singer",
                        desc: s.key === "singer" ? !s.desc : false,
                      }))
                    }
                  />
                </th>
                <th className="px-3 py-2.5 text-left">语言</th>
                <th className="px-3 py-2.5 text-left">曲风</th>
                <th className="px-3 py-2.5 text-left">备注</th>
                <th className="w-16 px-3 py-2.5 text-right">付费</th>
                <th className="w-20 px-3 py-2.5 text-center">状态</th>
                <th className="w-24 px-3 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={10}
                    className="py-12 text-center text-sm text-muted-foreground"
                  >
                    没有匹配的歌曲
                  </td>
                </tr>
              ) : (
                rows.map((song) => (
                  <tr
                    key={song.id}
                    className="border-b border-border/40 font-medium transition-colors last:border-0 hover:bg-tint-green/40"
                  >
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selected.has(song.id)}
                        onChange={() =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(song.id)) next.delete(song.id);
                            else next.add(song.id);
                            return next;
                          })
                        }
                        className="size-4 accent-[var(--brand-strong)]"
                      />
                    </td>
                    <td className="px-2 py-2 text-right text-xs tabular-nums text-muted-foreground">
                      {song.seq}
                    </td>
                    <td className="max-w-56 px-3 py-2 font-semibold">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate">{song.name}</span>
                        {song.is_new ? (
                          <span className="shrink-0 rounded-full bg-[rgb(200,0,0)] px-1.5 py-0.5 text-xs font-semibold text-white">
                            NEW
                          </span>
                        ) : song.pinned ? (
                          <PinSolid
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-label="置顶"
                          />
                        ) : null}
                      </span>
                    </td>
                    <td className="max-w-40 truncate px-3 py-2 text-muted-foreground">
                      {song.singer}
                    </td>
                    <td className="px-3 py-2">
                      <span className="rounded-md bg-tint-green px-1.5 py-0.5 text-brand-ink">
                        {song.language || "未分类"}
                      </span>
                    </td>
                    <td className="max-w-40 truncate px-3 py-2 text-muted-foreground">
                      {song.style || "未分类"}
                    </td>
                    <td
                      className="max-w-40 px-3 py-2 text-muted-foreground"
                      title={song.remark ?? ""}
                    >
                      <div className="flex items-center gap-1.5">
                        {song.remark_icon?.kind === "bilibili" ? (
                          <a
                            href={song.remark_icon.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            title="在 Bilibili 打开"
                            aria-label={`在 Bilibili 打开《${song.name}》的备注链接`}
                            className="shrink-0 text-black transition-colors hover:text-[#00a1d6]"
                          >
                            <BiliIcon className="size-[1.5em]" />
                          </a>
                        ) : null}
                        <span className="truncate">{song.remark}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-amber-700">
                      {song.pay ?? ""}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {song.visible ? (
                        <span className="text-green-700">可见</span>
                      ) : (
                        <span className="text-muted-foreground">已隐藏</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          title="编辑"
                          onClick={() => {
                            setEditing(song);
                            setFormOpen(true);
                          }}
                          className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-green hover:text-brand-ink"
                        >
                          <EditPencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title="删除"
                          onClick={() => void removeOne(song)}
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
              第 {safePage} / {totalPages} 页 · 共 {filtered.length} 首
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

      <SongFormDialog
        key={`${formOpen ? "open" : "closed"}:${editing?.id ?? "new"}`}
        open={formOpen}
        onOpenChange={setFormOpen}
        song={editing}
        songs={songs}
        languages={languages}
        styles={styles}
        singers={singers}
        newDays={data.new_days}
        onSaved={load}
      />
    </>
  );
}

function distinctTags(songs: SongAdmin[], pick: (song: SongAdmin) => string): string[] {
  const seen = new Set<string>();
  for (const song of songs) {
    for (const tag of splitTags(pick(song))) seen.add(tag);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, "zh"));
}

function SortButton({
  label,
  active,
  desc,
  onClick,
}: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-0.5 transition-colors hover:text-foreground",
        active && "text-brand-ink",
      )}
    >
      {label}
      <span className="t-icon-swap" data-state={desc ? "b" : "a"}>
        <NavArrowUp
          className="t-icon size-3"
          data-icon="a"
          aria-hidden="true"
          style={{ visibility: active ? "visible" : "hidden" }}
        />
        <NavArrowDown
          className="t-icon size-3"
          data-icon="b"
          aria-hidden="true"
          style={{ visibility: active ? "visible" : "hidden" }}
        />
      </span>
    </button>
  );
}
