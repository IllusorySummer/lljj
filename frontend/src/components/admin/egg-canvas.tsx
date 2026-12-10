"use client";

import { useEffect, useRef } from "react";

import { assetUrl } from "@/lib/api";
import { bandBox, clampPan, screenToEgg, worldSize, zoomAround, type Band, type Size, type View } from "@/lib/eggs";
import { SCENE_BACKGROUND } from "@/lib/scene";
import type { EggPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

const CLICK_SLOP = 4;
const WHEEL_STEP = 400;

interface Drag {
  mode: "pan" | "move";
  id: string | null;
  pointerId: number;
  startX: number;
  startY: number;
  ox: number;
  oy: number;
  moved: boolean;
}

export function EggCanvas({
  eggs,
  background = "",
  selectedId,
  view,
  size,
  showBand,
  band,
  shifting,
  canvasRef,
  onView,
  onSelect,
  onMove,
}: {
  eggs: EggPoint[];
  background?: string;
  selectedId: string | null;
  view: View;
  size: Size;
  showBand: boolean;
  band: Band;
  shifting: boolean;
  canvasRef: React.RefObject<HTMLDivElement | null>;
  onView: (next: View) => void;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
}) {
  const dragRef = useRef<Drag | null>(null);
  const latest = useRef({ view, size, onView });

  useEffect(() => {
    latest.current = { view, size, onView };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const current = latest.current;
      current.onView(
        zoomAround(
          current.view,
          current.size,
          current.view.zoom * Math.pow(2, -event.deltaY / WHEEL_STEP),
          event.clientX - rect.left,
          event.clientY - rect.top,
        ),
      );
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [canvasRef]);

  const world = worldSize(size, view.zoom);

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const marker = (event.target as HTMLElement).closest<HTMLElement>("[data-egg-id]");
    const id = marker?.dataset.eggId ?? null;
    if (id) onSelect(id);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      mode: id ? "move" : "pan",
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      ox: view.ox,
      oy: view.oy,
      moved: false,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > CLICK_SLOP) drag.moved = true;
    if (!drag.moved) return;

    if (drag.mode === "pan") {
      onView(clampPan({ zoom: view.zoom, ox: drag.ox + dx, oy: drag.oy + dy }, size));
      return;
    }

    if (!drag.id) return;
    const local = point(event);
    const spot = screenToEgg(local.x, local.y, view, size);
    onMove(drag.id, spot.x, spot.y);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
  };

  return (
    <div
      ref={canvasRef}
      data-egg-canvas="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      className="relative h-120 cursor-grab touch-none overflow-hidden rounded-xl border border-border/70 bg-[#20241c] select-none active:cursor-grabbing"
    >
      {size.w > 0 ? (
        <div
          data-egg-world="true"
          className={cn(
            "absolute top-0 left-0",
            shifting && "transition-transform duration-300 ease-out",
          )}
          style={{
            width: `${world.w}px`,
            height: `${world.h}px`,
            transform: `translate3d(${view.ox}px, ${view.oy}px, 0)`,
          }}
        >
          <img
            src={assetUrl(background || SCENE_BACKGROUND.base)}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 size-full object-cover"
          />

          {showBand ? (
            <div
              data-egg-band="window"
              className="pointer-events-none absolute z-[5] border-2 border-dashed border-white/85"
              style={bandBox(band)}
            >
              <span className="absolute -top-5 left-0 rounded bg-black/60 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-white">
                当前窗口可见范围
              </span>
            </div>
          ) : null}

          {eggs.map((egg) => (
            <div
              key={egg.id}
              data-egg-id={egg.id}
              style={{
                left: `${egg.x * 100}%`,
                top: `${egg.y * 100}%`,
                width: `${Math.max(12, egg.size)}px`,
                height: `${Math.max(12, egg.size)}px`,
              }}
              className={cn(
                "absolute z-10 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 border-dashed border-white bg-black/25 shadow-[0_0_0_1.5px_rgba(5,10,18,0.45)]",
                egg.id === selectedId && "scale-110 border-solid border-brand-light bg-brand-strong/80",
              )}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
