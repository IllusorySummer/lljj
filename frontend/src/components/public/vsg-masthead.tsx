"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Menu } from "iconoir-react";

import { assetUrl } from "@/lib/api";
import type { LiveStatus, StreamerProfile } from "@/lib/types";


export type NavDest = "songs" | "calendar" | "intro";

const NAV_LABEL: Record<NavDest, string> = {
  songs: "歌单",
  calendar: "日历",
  intro: "介绍",
};

const NAV_MENU: Record<NavDest, NavDest[]> = {
  songs: ["calendar", "intro"],
  calendar: ["songs", "intro"],
  intro: ["songs", "calendar"],
};

interface Props {
  profile: StreamerProfile;
  live: LiveStatus;
  onRandom: () => void;
  nav?: {
    current: NavDest;
    onNavigate: (dest: NavDest) => void;
    introEnabled: boolean;
    calendarEnabled: boolean;
  } | null;
}

export function VsMasthead({ profile, live, onRandom, nav = null }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".masthead-menu-wrap")) return;
      setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const liveHref =
    live.live && profile.room_id
      ? `https://live.bilibili.com/${profile.room_id}`
      : profile.uid
        ? `https://space.bilibili.com/${profile.uid}`
        : "";

  const navItems = nav
    ? NAV_MENU[nav.current].filter((dest) =>
        dest === "intro"
          ? nav.introEnabled
          : dest === "calendar"
            ? nav.calendarEnabled
            : true,
      )
    : [];

  const avatarClass = `avatar avatar-link${live.live ? " is-live" : ""}`;
  const avatarImage = profile.avatar ? `url(${assetUrl(profile.avatar)})` : "";
  const hoverImage = profile.hover_avatar
    ? `url(${assetUrl(profile.hover_avatar)})`
    : avatarImage;
  const avatarStyle = {
    ...(avatarImage ? { backgroundImage: avatarImage } : {}),
    "--avatar-hover": hoverImage || "none",
  } as CSSProperties;

  return (
    <div className="glass masthead">
      <div className="masthead-identity">
        {liveHref ? (
          <a
            className={avatarClass}
            href={liveHref}
            target="_blank"
            rel="noreferrer noopener"
            title={live.live ? "正在直播，前往直播间" : "前往主页"}
            style={avatarStyle}
          />
        ) : (
          <span className={avatarClass} style={avatarStyle} />
        )}
      </div>

      <div className="masthead-actions">
        {liveHref ? (
          <a
            className={`sidebar-action live-action${live.live ? " is-live" : ""}`}
            href={liveHref}
            target="_blank"
            rel="noreferrer noopener"
          >
            <span className="live-logo" aria-hidden="true" />
            <span className="live-text">
              {live.live ? "去直播间" : "前往主页"}
            </span>
          </a>
        ) : null}

        <button type="button" className="sidebar-action primary-random" onClick={onRandom}>
          随机复制
        </button>

        {nav && navItems.length ? (
          <div className="masthead-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="sidebar-action masthead-next"
              aria-label="菜单"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Menu aria-hidden="true" />
            </button>
            <div
              className="masthead-menu t-panel-slide"
              data-open={menuOpen}
              aria-hidden={!menuOpen}
            >
              {navItems.map((dest) => (
                <button
                  key={dest}
                  type="button"
                  className="masthead-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    nav.onNavigate(dest);
                  }}
                >
                  {NAV_LABEL[dest]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
