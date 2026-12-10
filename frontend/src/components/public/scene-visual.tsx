"use client";

import { useEffect, useRef } from "react";

import { EggLayer } from "@/components/public/egg-layer";
import { assetUrl } from "@/lib/api";
import { publishParallax } from "@/lib/parallax";
import { SCENE_BACKGROUND, SCENE_OVERSCAN, sceneLayerBox, TALL_RATIO } from "@/lib/scene";
import type { EggPoint } from "@/lib/types";

const BACKGROUND_SHIFT = 10;
const EASE = 0.06;
const IDLE_EPSILON = 0.0005;
const WIDTH_TOLERANCE = 0.15;

function srcSet(base: string, wide: string): string {
  return `${assetUrl(base)} 3200w, ${assetUrl(wide)} 5120w`;
}

function isTouch(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

function isEditing(): boolean {
  const element = document.activeElement;
  if (!element) return false;
  const tag = element.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (element as HTMLElement).isContentEditable
  );
}

export function SceneVisual({
  active,
  eggs = [],
  explore = false,
  onEggOpen,
  background = "",
}: {
  active: boolean;
  eggs?: EggPoint[];
  explore?: boolean;
  onEggOpen?: () => void;
  background?: string;
}) {
  const backgroundBase = background || SCENE_BACKGROUND.base;
  const backgroundWide = background || SCENE_BACKGROUND.wide;
  const sceneRef = useRef<HTMLDivElement>(null);
  const backgroundRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; from: number } | null>(null);
  const shiftRef = useRef(0);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (explore && active) return;
    shiftRef.current = 0;
    scene.style.setProperty("--drag", "0px");
    scene.dataset.dragging = "false";
  }, [explore, active]);

  const clampShift = (value: number) => {
    const box = sceneLayerBox(window.innerWidth, window.innerHeight, true);
    return Math.min(-box.left, Math.max(window.innerWidth - box.width - box.left, value));
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!explore || !active || event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest(".egg-point, .egg-bubble")) return;
    const scene = sceneRef.current;
    if (!scene) return;

    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      from: shiftRef.current,
    };
    scene.dataset.dragging = "true";
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const scene = sceneRef.current;
    if (!drag || !scene || drag.pointerId !== event.pointerId) return;
    shiftRef.current = clampShift(drag.from + (event.clientX - drag.startX));
    scene.style.setProperty("--drag", `${shiftRef.current.toFixed(1)}px`);
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const scene = sceneRef.current;
    if (scene) scene.dataset.dragging = "false";
  };

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const root = document.documentElement;
    const touch = isTouch();
    let width = 0;
    let height = 0;

    const sync = () => {
      const nextWidth = root.clientWidth;
      const nextHeight = root.clientHeight;
      const first = width === 0;
      const turned = !first && Math.abs(nextWidth - width) / width > WIDTH_TOLERANCE;
      const shrunk = !first && nextHeight < height;
      if (!first && !turned && (touch || (shrunk && isEditing()))) return;
      width = nextWidth;
      height = nextHeight;
      root.style.setProperty("--app-vh", `${nextHeight}px`);
      scene.dataset.tall = String(nextWidth / nextHeight <= TALL_RATIO);
    };

    sync();
    window.addEventListener("resize", sync);
    document.addEventListener("focusout", sync);

    return () => {
      window.removeEventListener("resize", sync);
      document.removeEventListener("focusout", sync);
    };
  }, []);

  useEffect(() => {
    const background = backgroundRef.current;
    if (!background) return;

    const zooms =
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    if (!zooms) {
      background.style.transform = "";
      publishParallax(0, 0);
      return;
    }

    let zoom = 1;
    const measure = () => {
      const span = Math.min(background.offsetWidth, background.offsetHeight);
      zoom = span > 0 ? 1 + SCENE_OVERSCAN / span : 1;
    };
    measure();

    if (!active) {
      const apply = () => {
        background.style.transform = `translate3d(0, 0, 0) scale(${zoom.toFixed(5)})`;
        publishParallax(0, 0, zoom);
      };
      apply();
      const observer = new ResizeObserver(() => {
        measure();
        apply();
      });
      observer.observe(background);
      return () => observer.disconnect();
    }

    const observer = new ResizeObserver(measure);
    observer.observe(background);

    const pointer = { x: 0.5, y: 0.5 };
    const current = { x: 0, y: 0 };
    let frame = 0;
    let disposed = false;

    const onPointerMove = (event: PointerEvent) => {
      pointer.x = event.clientX / window.innerWidth;
      pointer.y = event.clientY / window.innerHeight;
    };

    const onPointerLeave = () => {
      pointer.x = 0.5;
      pointer.y = 0.5;
    };

    const render = () => {
      if (disposed) return;

      const target = { x: (pointer.x - 0.5) * 2, y: (pointer.y - 0.5) * 2 };
      const deltaX = target.x - current.x;
      const deltaY = target.y - current.y;

      if (Math.abs(deltaX) < IDLE_EPSILON && Math.abs(deltaY) < IDLE_EPSILON) {
        current.x = target.x;
        current.y = target.y;
      } else {
        current.x += deltaX * EASE;
        current.y += deltaY * EASE;
      }

      const shiftX = -current.x * BACKGROUND_SHIFT;
      const shiftY = -current.y * BACKGROUND_SHIFT;

      background.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, 0) scale(${zoom.toFixed(5)})`;
      publishParallax(shiftX, shiftY, zoom);

      frame = requestAnimationFrame(render);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave);
    frame = requestAnimationFrame(render);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [active]);

  return (
    <div
      className="page-scene"
      ref={sceneRef}
      data-explore={explore && active ? "true" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    >
      <div className="scene-layer">
        <img
          ref={backgroundRef}
          className="scene-b"
          src={assetUrl(backgroundBase)}
          srcSet={srcSet(backgroundBase, backgroundWide)}
          sizes="197vw"
          alt=""
          draggable={false}
          fetchPriority="high"
          aria-hidden="true"
        />
        <EggLayer eggs={eggs} active={active} onOpen={onEggOpen} />
      </div>
    </div>
  );
}
