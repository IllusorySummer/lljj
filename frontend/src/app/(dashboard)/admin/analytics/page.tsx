"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Eye, EyeClosed, RefreshDouble, User } from "iconoir-react";

import { Card, ErrorBox, Loading, PageHeader } from "@/components/admin/shell";
import { api } from "@/lib/api";
import {
  PAGE_LABELS,
  RANGE_LABELS,
  type AnalyticsRange,
  type AnalyticsStats,
  type TopSong,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const RANGES: AnalyticsRange[] = ["all", "today", "7d", "30d"];

export default function AdminAnalyticsPage() {
  const [range, setRange] = useState<AnalyticsRange>("all");
  const [data, setData] = useState<AnalyticsStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (next: AnalyticsRange) => {
    setLoading(true);
    try {
      setData(await api<AnalyticsStats>(`/admin/analytics?range=${next}`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range);
  }, [load, range]);

  return (
    <>
      <PageHeader
        title="数据统计"
        actions={
          <button
            type="button"
            onClick={() => void load(range)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50"
          >
            <RefreshDouble className={cn("size-4", loading && "animate-spin")} />
            刷新
          </button>
        }
      />

      <div className="mb-4 flex gap-1 rounded-xl border border-border bg-white p-1">
        {RANGES.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setRange(item)}
            className={cn(
              "rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors",
              range === item
                ? "bg-brand-strong text-white"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {RANGE_LABELS[item]}
          </button>
        ))}
      </div>

      {error ? <ErrorBox message={error} /> : null}
      {!data && loading ? <Loading /> : null}

      {data ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {data.pages.map((page) => (
              <Card key={page.page}>
                <h2 className="mb-3 font-semibold">
                  {PAGE_LABELS[page.page] ?? page.page}
                </h2>
                <div className="grid grid-cols-2 gap-3">
                  <Metric
                    icon={<Eye className="size-4" />}
                    label="PV 浏览次数"
                    value={page.pv}
                  />
                  <Metric
                    icon={<User className="size-4" />}
                    label="UV 独立访客"
                    value={page.uv}
                  />
                </div>
              </Card>
            ))}
          </div>

          <Card className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <h2 className="font-semibold">
                Top {data.top.length || 30} 复制歌曲
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {RANGE_LABELS[data.range]}共 {data.copy_total} 次复制
                </span>
              </h2>
            </div>

            {data.top.length === 0 ? (
              <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <Copy className="size-4" />
                {RANGE_LABELS[data.range]}还没有复制记录
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b bg-tint-slate/60 font-semibold text-muted-foreground">
                    <tr>
                      <th className="w-14 px-3 py-2.5 text-right">#</th>
                      <th className="px-3 py-2.5 text-left">歌曲</th>
                      <th className="w-28 px-3 py-2.5 text-left">歌手</th>
                      <th className="w-24 px-3 py-2.5 text-right">手动</th>
                      <th className="w-24 px-3 py-2.5 text-right">随机</th>
                      <th className="w-24 px-3 py-2.5 text-right">合计</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.top.map((song, index) => (
                      <TopRow key={song.song_id} song={song} rank={index + 1} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}

function TopRow({ song, rank }: { song: TopSong; rank: number }) {
  const top = rank <= 3;
  return (
    <tr className="border-b border-border/40 font-medium transition-colors last:border-0 hover:bg-tint-green/40">
      <td className="px-3 py-2 text-right text-xs tabular-nums text-muted-foreground">
        {rank}
      </td>
      <td className="max-w-56 px-3 py-2 font-semibold">
        <span className="flex items-center gap-1.5">
          <span className="truncate">{song.name}</span>
          {song.visible ? null : (
            <span
              title="这首歌已被隐藏或删除"
              className="shrink-0 rounded-md bg-tint-slate px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
            >
              <EyeClosed className="inline size-3 align-[-2px]" aria-hidden="true" />
              已隐藏
            </span>
          )}
        </span>
      </td>
      <td className="max-w-28 truncate px-3 py-2 text-muted-foreground">
        {song.singer}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{song.manual || ""}</td>
      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
        {song.random || ""}
      </td>
      <td
        className={cn(
          "px-3 py-2 text-right font-semibold tabular-nums",
          top && "text-brand-ink",
        )}
      >
        {song.total}
      </td>
    </tr>
  );
}

function Metric({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div className="rounded-2xl border border-border/70 bg-tint-slate/40 px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
      </p>
      <p className="mt-1.5 text-2xl font-semibold tabular-nums">
        <span className="t-digit-group is-animating" key={value}>
          {[...String(value)].map((char, index) => (
            <span className="t-digit" key={index} data-stagger={Math.min(index, 2)}>
              {char}
            </span>
          ))}
        </span>
      </p>
    </div>
  );
}
