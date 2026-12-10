"use client";

import { useEffect, useState } from "react";

import {
  Card,
  ErrorBox,
  Loading,
  PageHeader,
  StatCard,
} from "@/components/admin/shell";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { SongStats } from "@/lib/types";

export default function AdminOverview() {
  const { user } = useAuth();
  const [stats, setStats] = useState<SongStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<SongStats>("/admin/songs/stats")
      .then(setStats)
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, []);

  if (error) return <ErrorBox message={error} />;
  if (!stats) return <Loading />;

  return (
    <>
      <PageHeader title={`你好，${user?.nickname ?? ""}`} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="歌曲总数" value={stats.total} />
        <StatCard
          label="粉丝可见"
          value={stats.visible}
          tone="green"
          hint={stats.hidden ? `已隐藏 ${stats.hidden} 首` : undefined}
        />
        <StatCard label="近 45 天内添加" value={stats.recent_45d} tone="slate" />
        <StatCard label="付费曲目" value={stats.paid} tone="amber" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-3">
            <h2 className="font-semibold">语言分布</h2>
          </div>
          <div className="flex flex-col gap-2">
            {stats.languages.map((item) => {
              const pct = stats.total ? (item.count / stats.total) * 100 : 0;
              return (
                <div key={item.value} className="flex items-center gap-3">
                  <span className="w-16 shrink-0 truncate text-sm">{item.value}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-brand-strong to-brand-light transition-[width] duration-500 ease-out"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <div className="mb-3">
            <h2 className="font-semibold">曲风分布</h2>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {stats.styles.slice(0, 24).map((item) => (
              <span
                key={item.value}
                className="rounded-lg bg-tint-green px-2 py-1 text-xs text-brand-ink transition-transform duration-200 hover:-translate-y-0.5"
              >
                {item.value}
                <span className="ml-1 tabular-nums text-muted-foreground">
                  {item.count}
                </span>
              </span>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
