"use client";

import { useState } from "react";
import { CloudDownload, MediaImage, RefreshDouble } from "iconoir-react";
import { toast } from "sonner";

import { assetUrl, resolveEggVideo } from "@/lib/api";
import { MAX_EGG_TEXT, MAX_EGG_URL, formatDuration } from "@/lib/eggs";
import type { EggPoint } from "@/lib/types";

const inputClass =
  "t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15";

export function EggVideoFields({
  egg,
  onPatch,
}: {
  egg: EggPoint;
  onPatch: (patch: Partial<EggPoint>) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const duration = formatDuration(egg.duration);
  const ready = Boolean(egg.title || egg.cover);

  const fetchVideo = async () => {
    if (busy) return;
    if (!egg.url.trim()) {
      setError("先粘贴 B 站视频链接");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const result = await resolveEggVideo(egg.url.trim());
      onPatch({
        url: result.url,
        title: result.title,
        date: result.date,
        duration: result.duration,
        cover: result.cover,
        avatar: result.avatar,
      });
      if (result.warnings.length) {
        toast.warning(result.warnings.join("；"));
      } else {
        toast.success("已获取视频信息");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "获取失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">链接</span>
        <div className="flex items-center gap-2">
          <input
            maxLength={MAX_EGG_URL}
            value={egg.url}
            onChange={(event) => onPatch({ url: event.target.value })}
            placeholder="https://www.bilibili.com/video/BV…"
            className={inputClass}
          />
          <button
            type="button"
            onClick={() => void fetchVideo()}
            disabled={busy}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-border px-3 py-2 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50"
          >
            <span className="t-icon-swap" data-state={busy ? "b" : "a"}>
              <CloudDownload className="t-icon size-3.5" data-icon="a" aria-hidden="true" />
              <RefreshDouble
                className="t-icon size-3.5 animate-spin"
                data-icon="b"
                aria-hidden="true"
              />
            </span>
            {busy ? "获取中" : "获取"}
          </button>
        </div>
      </label>

      <div className={`t-error-slot${error ? " is-error" : ""}`}>
        <p className="t-error-msg rounded-xl bg-tint-rose px-3 py-2 text-xs text-red-800">
          {error}
        </p>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          文字（可选，显示在封面上方，支持多行）
        </span>
        <textarea
          maxLength={MAX_EGG_TEXT}
          value={egg.text}
          onChange={(event) => onPatch({ text: event.target.value })}
          rows={2}
          className={inputClass}
        />
      </label>

      {ready ? (
        <div className="flex flex-col gap-1.5">
          <div className="overflow-hidden rounded-xl border border-border bg-white">
            <span className="relative block aspect-video bg-tint-slate">
              {egg.cover ? (
                <img
                  src={assetUrl(egg.cover)}
                  alt=""
                  className="h-full w-full object-cover"
                  draggable={false}
                />
              ) : (
                <span className="flex h-full items-center justify-center text-muted-foreground">
                  <MediaImage className="size-5" aria-hidden="true" />
                </span>
              )}
              {duration ? (
                <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
                  {duration}
                </span>
              ) : null}
            </span>
            <span className="flex items-center gap-2 px-2.5 py-2">
              {egg.avatar ? (
                <img
                  src={assetUrl(egg.avatar)}
                  alt=""
                  className="size-6 shrink-0 rounded-full object-cover"
                  draggable={false}
                />
              ) : null}
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-xs font-medium">{egg.title || "未命名视频"}</span>
                <span className="text-[11px] text-muted-foreground">
                  {egg.date || "未知日期"}
                </span>
              </span>
            </span>
          </div>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          粘贴 B 站视频链接后点「获取」，标题、封面、时长和头像会自动填好
        </p>
      )}
    </div>
  );
}
