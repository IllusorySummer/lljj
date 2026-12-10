"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "iconoir-react";
import { toast } from "sonner";

import { SceneVisual } from "@/components/public/scene-visual";
import { GithubCorner } from "@/components/public/github-corner";
import { CalendarView } from "@/components/public/calendar-view";
import { ViewSwitch, type PublicView } from "@/components/public/view-switch";
import { VsMasthead, type NavDest } from "@/components/public/vsg-masthead";
import { VsSongList } from "@/components/public/vsg-song-list";
import { ImagePreviewDialog } from "@/components/public/image-preview-dialog";
import { assetUrl, copyText, track } from "@/lib/api";
import {
  requestText,
  type IntroContent,
  type Song,
  type StreamerProfile,
} from "@/lib/types";
import {
  EMPTY_FILTERS,
  useFilteredSongs,
  useSonglist,
  type Filters,
} from "@/lib/use-songlist";
import { useLive } from "@/lib/use-live";

const FALLBACK_PROFILE: StreamerProfile = {
  name: "主播",
  avatar: "",
  hover_avatar: "",
  room_id: "",
  uid: "",
};

const FALLBACK_INTRO: IntroContent = {
  title: "主播介绍",
  body: "欢迎来到我的点歌歌单。",
  idcard_image: "",
};
const DAY_MS = 86_400_000;

function debutDays(value: string | undefined): number | null {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;

  const start = Date.UTC(year, month - 1, day);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((today - start) / DAY_MS) + 1;
}

interface Props {
  forceLive?: boolean;
  paged?: boolean;
}

export function SonglistView({ forceLive = false, paged = false }: Props) {
  const { settings, songs, loading, error } = useSonglist();
  const live = useLive(forceLive);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [screen, setScreen] = useState(0);
  const [explore, setExplore] = useState(false);
  const [view, setView] = useState<PublicView>("songs");
  const [cardOpen, setCardOpen] = useState(false);

  const changeScreen = useCallback((next: number) => {
    if (next === 1) setExplore(false);
    setScreen(next);
  }, []);

  const navigate = useCallback(
    (dest: NavDest) => {
      if (dest === "intro") {
        changeScreen(1);
        return;
      }
      if (screen === 1 && dest !== view) {
        setView(dest);
        requestAnimationFrame(() => requestAnimationFrame(() => changeScreen(0)));
        return;
      }
      setView(dest);
      if (screen === 1) changeScreen(0);
    },
    [screen, view, changeScreen],
  );

  const { filtered, facets } = useFilteredSongs(songs, filters);
  const profile = settings?.profile ?? FALLBACK_PROFILE;
  const intro = settings?.intro ?? FALLBACK_INTRO;
  const introEnabled = settings?.intro_enabled ?? false;
  const calendarEnabled = settings?.calendar.public_enabled ?? false;
  const songCommand = settings?.songlist.command ?? "点歌 $";
  const debut = debutDays(settings?.debut_date);
  const panelRef = useRef<HTMLDivElement>(null);
  const lastPage = useRef<"songlist" | "intro" | null>(null);

  useEffect(() => {
    if (settings?.title) document.title = settings.title;
  }, [settings?.title]);

  useEffect(() => {
    if (!calendarEnabled) setView("songs");
    if (!introEnabled && screen === 1) changeScreen(0);
  }, [calendarEnabled, introEnabled, screen, changeScreen]);

  useEffect(() => {
    const page = paged && introEnabled && screen === 1 ? "intro" : "songlist";
    if (lastPage.current === page) return;
    lastPage.current = page;
    track({ kind: "view", page });
  }, [paged, screen, introEnabled]);

  useEffect(() => {
    if (!paged) return;
    const panel = panelRef.current;
    if (!panel) return;

    const sync = () => {
      const card = document.querySelector<HTMLElement>(".app-cards .main-card");
      if (!card) return;
      const box = card.getBoundingClientRect();
      panel.style.height = `${Math.round(box.height)}px`;
      if (window.matchMedia("(max-width: 899px)").matches) {
        panel.style.top = `${Math.round(box.top)}px`;
      } else {
        panel.style.removeProperty("top");
      }
    };

    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [paged, songs.length, view, screen]);

  const handleCopy = useCallback(
    (song: Song, copied: boolean, source: "manual" | "random") => {
      toast[copied ? "success" : "error"](
        copied ? `已复制：${requestText(song.name, songCommand)}` : "复制失败，请手动选择歌名",
      );
      if (copied) {
        track({ kind: "copy", source, song_id: song.id, song_name: song.name });
      }
    },
    [songCommand],
  );

  const rollRandom = useCallback(async () => {
    const pool = filtered.length ? filtered : songs;
    if (!pool.length) {
      toast.error("没有可抽取的歌曲");
      return;
    }
    const song = pool[Math.floor(Math.random() * pool.length)];
    handleCopy(song, await copyText(requestText(song.name, songCommand)), "random");
  }, [filtered, songs, handleCopy, songCommand]);


  return (
    <div className="app-root" data-screen={paged && introEnabled ? screen : 0}>
      <SceneVisual
        background={settings?.background_image ?? ""}
        active={paged && introEnabled && screen === 1}
        eggs={introEnabled ? settings?.eggs ?? [] : []}
        explore={explore}
        onEggOpen={() => setExplore(true)}
      />

      {(settings?.github_enabled ?? true) ? <GithubCorner /> : null}

      <ViewSwitch view={view} onChange={setView} calendarEnabled={calendarEnabled} />

      <div
        className="page-track t-page-track"
        data-screen={paged && introEnabled ? screen : 0}
      >
        <div className="page-screen">
          <div className="app-shell">
            <div className="app-cards">
              <VsMasthead
                profile={profile}
                live={live}
                onRandom={rollRandom}
                nav={
                  paged
                    ? {
                        current: screen === 1 ? "intro" : view,
                        onNavigate: navigate,
                        introEnabled,
                        calendarEnabled,
                      }
                    : null
                }
              />

              {view === "songs" ? (
                <VsSongList
                  songs={filtered}
                  facets={facets}
                  filters={filters}
                  onFiltersChange={setFilters}
                  loading={loading}
                  error={error}
                  requestPrefix={songCommand}
                  activity={settings?.activity ?? null}
                  onCopy={handleCopy}
                />
              ) : (
                <CalendarView live={live} name={settings?.calendar.name ?? "直播日历"} />
              )}
            </div>
          </div>

          <div className="app-footer">
            <span className="app-footer-text">
              {settings?.title ?? "主播的歌单"} @{profile.name} Made With AI{" "}
              <Link className="app-footer-link" href="/admin/">
                管理后台
              </Link>
            </span>
          </div>
        </div>
      </div>

      {paged && introEnabled ? (
        <div
          ref={panelRef}
          className="page-panel t-point-reveal"
          data-open={screen === 1 && !explore}
          aria-hidden={screen !== 1}
        >
          <h2 className="page-panel-title">
            {intro.title}
            {intro.idcard_image ? (
              <button
                type="button"
                className="idcard-trigger"
                aria-label="查看 ID 卡"
                title="查看 ID 卡"
                onClick={() => setCardOpen(true)}
              >
                <img src={assetUrl(intro.idcard_image)} alt="" draggable={false} />
              </button>
            ) : null}
          </h2>
          {intro.body
            .split("\n")
            .filter((line) => line.trim())
            .map((line, index) => (
              <p key={index} className="page-panel-text">
                {line}
              </p>
            ))}
        </div>
      ) : null}

      {paged && introEnabled && debut !== null ? (
        <div
          className="app-footer intro-footer"
          data-open={screen === 1}
          aria-hidden={screen !== 1}
        >
          <span className="app-footer-text">
            {profile.name}已出道 {debut} 天
          </span>
        </div>
      ) : null}

      {paged && introEnabled ? (
        <button
          type="button"
          className="page-next"
          aria-label={screen === 1 ? "返回歌单" : "下一页"}
          onClick={() => changeScreen(screen === 0 ? 1 : 0)}
        >
          <span className="t-icon-swap" data-state={screen === 1 ? "b" : "a"}>
            <ArrowRight className="t-icon" data-icon="a" aria-hidden="true" />
            <ArrowLeft className="t-icon" data-icon="b" aria-hidden="true" />
          </span>
        </button>
      ) : null}

      {paged && introEnabled && intro.idcard_image ? (
        <ImagePreviewDialog
          open={cardOpen}
          onOpenChange={setCardOpen}
          src={assetUrl(intro.idcard_image)}
          alt={`${profile.name}的 ID 卡`}
        />
      ) : null}
    </div>
  );
}
