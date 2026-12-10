"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { PlaySolid, ProfileCircle } from "iconoir-react";

import { assetUrl } from "@/lib/api";
import { formatDuration } from "@/lib/eggs";
import { parallaxX, parallaxY, parallaxZoom, subscribeParallax } from "@/lib/parallax";
import type { EggPoint } from "@/lib/types";

interface Placement {
  side: "right" | "left";
  above: boolean;
}

function useFinePointer(): boolean {
  const [fine, setFine] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(hover: hover) and (pointer: fine)");
    const sync = () => setFine(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return fine;
}

export function EggLayer({
  eggs,
  active,
  onOpen,
}: {
  eggs: EggPoint[];
  active: boolean;
  onOpen?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [placement, setPlacement] = useState<Placement>({ side: "right", above: false });
  const shiftX = useSyncExternalStore(subscribeParallax, parallaxX, parallaxX);
  const shiftY = useSyncExternalStore(subscribeParallax, parallaxY, parallaxY);
  const zoom = useSyncExternalStore(subscribeParallax, parallaxZoom, parallaxZoom);
  const fine = useFinePointer();
  const shown = active && fine;

  const open = eggs.find((egg) => egg.id === openId) ?? null;

  useEffect(() => {
    if (!shown) {
      setOpenId(null);
      setAnchor(null);
    }
  }, [shown]);

  useEffect(() => {
    if (!openId) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".egg-point, .egg-bubble")) return;
      setOpenId(null);
      setAnchor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenId(null);
        setAnchor(null);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openId]);

  const toggle = (egg: EggPoint) => {
    const host = hostRef.current;
    if (host) {
      const box = host.getBoundingClientRect();
      const width = host.offsetWidth;
      const height = host.offsetHeight;
      const px = egg.x * width;
      const py = egg.y * height;
      const ax = width / 2 + (px - width / 2) * zoom + shiftX;
      const ay = height / 2 + (py - height / 2) * zoom + shiftY;
      setAnchor({ x: ax, y: ay });
      setPlacement({
        side: window.innerWidth - (box.left + ax) > 360 ? "right" : "left",
        above: window.innerHeight - (box.top + ay) < 320,
      });
    }
    if (openId !== egg.id) onOpen?.();
    setOpenId((current) => (current === egg.id ? null : egg.id));
  };

  if (!eggs.length) return null;

  const revealAll =
    shown &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has("eggs");

  return (
    <div
      ref={hostRef}
      className="egg-host"
      data-active={shown}
      data-reveal={revealAll ? "true" : undefined}
      aria-hidden={!shown}
    >
      <div
        className="egg-points"
        style={{
          transform: `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, 0) scale(${zoom.toFixed(5)})`,
          willChange: "transform",
        }}
      >
        {eggs.map((egg) => (
          <div
            key={egg.id}
            className="egg-point"
            style={
              {
                left: `${egg.x * 100}%`,
                top: `${egg.y * 100}%`,
                "--egg-size": `${egg.size}px`,
              } as CSSProperties
            }
          >
            <button
              type="button"
              className="egg-ring"
              aria-label="彩蛋"
              aria-expanded={openId === egg.id}
              tabIndex={shown ? 0 : -1}
              onClick={() => toggle(egg)}
            />
          </div>
        ))}
      </div>

      {open && anchor ? (
        <div
          className="egg-point egg-anchor"
          style={
            {
              left: `${anchor.x}px`,
              top: `${anchor.y}px`,
              "--egg-size": `${open.size}px`,
            } as CSSProperties
          }
        >
          <div
            className="egg-bubble"
            data-side={placement.side}
            data-vertical={placement.above ? "above" : "below"}
          >
            {open.kind === "note" ? <NoteBubble egg={open} /> : <VideoBubble egg={open} />}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function NoteBubble({ egg }: { egg: EggPoint }) {
  return (
    <div className="egg-note">
      {egg.image ? (
        <img className="egg-note-image" src={assetUrl(egg.image)} alt="" draggable={false} />
      ) : null}
      {egg.text ? (
        <p className="egg-note-text">
          {egg.text.split("\n").map((line, index) => (
            <span key={index} className="egg-note-line">
              {line}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

function VideoBubble({ egg }: { egg: EggPoint }) {
  const duration = formatDuration(egg.duration);

  const inner = (
    <>
      {egg.text ? (
        <p className="egg-video-note">
          {egg.text.split("\n").map((line, index) => (
            <span key={index} className="egg-note-line">
              {line}
            </span>
          ))}
        </p>
      ) : null}
      <span className="egg-video-cover">
        {egg.cover ? (
          <img src={assetUrl(egg.cover)} alt="" draggable={false} />
        ) : (
          <span className="egg-video-blank">
            <PlaySolid className="size-7" aria-hidden="true" />
          </span>
        )}
        {duration ? <span className="egg-video-duration">{duration}</span> : null}
      </span>
      <span className="egg-video-body">
        <span className="egg-video-avatar">
          {egg.avatar ? (
            <img src={assetUrl(egg.avatar)} alt="" draggable={false} />
          ) : (
            <ProfileCircle className="size-5" aria-hidden="true" />
          )}
        </span>
        <span className="egg-video-text">
          <span className="egg-video-title">{egg.title || "未命名视频"}</span>
          {egg.date ? <span className="egg-video-date">{egg.date}</span> : null}
        </span>
      </span>
    </>
  );

  if (!egg.url) {
    return <div className="egg-video">{inner}</div>;
  }

  return (
    <a className="egg-video" href={egg.url} target="_blank" rel="noreferrer noopener">
      {inner}
    </a>
  );
}
