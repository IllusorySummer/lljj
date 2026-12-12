"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NavArrowDown, NavArrowUp, PinSolid } from "iconoir-react";

import { VsSearchFilter } from "@/components/public/vsg-search-filter";
import { BiliIcon } from "@/components/ui/bili-icon";
import { copyText } from "@/lib/api";
import { GUARD_LABELS, SC_COLORS, requestText, type ActivityConfig, type Song } from "@/lib/types";
import type { Facets, Filters } from "@/lib/use-songlist";

interface Props {
  songs: Song[];
  facets: Facets;
  filters: Filters;
  onFiltersChange: (updater: (prev: Filters) => Filters) => void;
  loading: boolean;
  error: string | null;
  requestPrefix: string;
  onCopy: (song: Song, copied: boolean, source: "manual" | "random") => void;
  activity?: ActivityConfig | null;
}

function scColor(pay: number): string {
  return SC_COLORS[pay] ?? "#2A60B2";
}

export function VsSongList({
  songs,
  facets,
  filters,
  onFiltersChange,
  loading,
  error,
  requestPrefix,
  onCopy,
  activity = null,
}: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const lastTop = useRef(0);
  const quietUntil = useRef(0);
  const [jumping, setJumping] = useState(false);
  const [direction, setDirection] = useState<"up" | "down">("down");
  const [atTop, setAtTop] = useState(true);
  const [atBottom, setAtBottom] = useState(false);

  const syncEdge = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    setAtTop(el.scrollTop <= 1);
    setAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
  }, []);

  const handleScroll = useCallback(() => {
    const el = bodyRef.current;
    if (el) {
      const delta = el.scrollTop - lastTop.current;
      if (delta !== 0) setDirection(delta < 0 ? "up" : "down");
      lastTop.current = el.scrollTop;
    }
    if (performance.now() < quietUntil.current) {
      syncEdge();
      return;
    }
    setJumping(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setJumping(false), 2000);
    syncEdge();
  }, [syncEdge]);

  const upShown = jumping && direction === "up" && !atTop;
  const downShown = jumping && direction === "down" && !atBottom;

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = 0;
    lastTop.current = 0;
    quietUntil.current = performance.now() + 250;
    setJumping(false);
    syncEdge();
  }, [syncEdge, songs]);

  useEffect(
    () => () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  const jump = (to: "top" | "bottom") => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTo({ top: to === "top" ? 0 : el.scrollHeight, behavior: "smooth" });
  };

  const copy = async (song: Song) =>
    onCopy(song, await copyText(requestText(song.name, requestPrefix)), "manual");

  const renumbered = filters.sort !== "default";

  return (
    <div className="glass app-card main-card">
      <div className="workspace-controls">
        <VsSearchFilter facets={facets} filters={filters} onChange={onFiltersChange} activity={loading ? undefined : activity} />
      </div>

      <div className="list-header desktop-only">
        <div className="col col-title">歌名</div>
        <div className="col col-artist">歌手</div>
        <div className="col col-language">语言</div>
        <div className="col col-genre">风格</div>
        <div className="col col-remarks">备注</div>
      </div>

      <div className="list-scroll">
        <div className="main-body app-scroll" ref={bodyRef} onScroll={handleScroll}>
        {loading ? (
          <div className="mist-empty">正在加载歌单…</div>
        ) : error ? (
          <div className="mist-empty">歌单加载失败：{error}</div>
        ) : songs.length === 0 ? (
          <div className="mist-empty">没有找到相关歌曲</div>
        ) : (
          <div className="song-list">
            {songs.map((song, index) => (
              <div
                className="song-row"
                key={song.id}
                role="button"
                tabIndex={0}
                aria-label={`复制 ${song.name}`}
                onClick={() => void copy(song)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void copy(song);
                  }
                }}
              >
                <div className="song-desktop">
                  <div className="col col-title">
                    <span className="mist-row-number" aria-hidden="true">
                      {String(renumbered ? index + 1 : song.seq).padStart(2, "0")}
                    </span>
                    <span className="song-title-text">
                      {song.name.slice(0, song.pay ? -1 : undefined)}
                      <span className="song-title-tail">
                        {song.pay ? song.name.slice(-1) : null}
                        {song.is_new ? (
                          <span className="badge badge-fresh">NEW</span>
                        ) : song.pinned ? (
                          <span className="badge badge-pin" title="置顶">
                            <PinSolid aria-hidden="true" />
                          </span>
                        ) : null}
                        {song.pay ? (
                          <span
                            className="sc-badge sc-badge-inline"
                            style={{ backgroundColor: scColor(song.pay) }}
                          >
                            {song.pay}SC
                          </span>
                        ) : null}
                      </span>
                    </span>
                    {song.guard ? (
                      <span className="badge badge-new">{GUARD_LABELS[song.guard]}</span>
                    ) : null}
                  </div>

                  <div className="col col-artist">{song.singer}</div>
                  <div className="col col-language">{song.language}</div>
                  <div className="col col-genre">{song.style}</div>

                  <div className="col col-remarks">
                    {song.pay ? (
                      <span
                        className="sc-badge sc-badge-col"
                        style={{ backgroundColor: scColor(song.pay) }}
                      >
                        {song.pay}SC
                      </span>
                    ) : null}
                    <span className="remark-text">{song.remark}</span>
                    {song.remark_icon?.kind === "bilibili" ? (
                      <a
                        href={song.remark_icon.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="remark-bili-link"
                        title="在 Bilibili 打开"
                        aria-label={`在 Bilibili 打开《${song.name}》的备注链接`}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <BiliIcon className="remark-bili-icon" />
                      </a>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>

        <button
          type="button"
          className={`jump-btn is-up${upShown ? " is-shown" : ""}`}
          aria-label="回到顶部"
          tabIndex={upShown ? 0 : -1}
          onClick={() => jump("top")}
        >
          <NavArrowUp aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`jump-btn is-down${downShown ? " is-shown" : ""}`}
          aria-label="跳到底部"
          tabIndex={downShown ? 0 : -1}
          onClick={() => jump("bottom")}
        >
          <NavArrowDown aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
