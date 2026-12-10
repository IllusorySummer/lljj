import { sceneLayerBox } from "@/lib/scene";
import type { EggPoint } from "@/lib/types";

export const MAX_EGGS = 40;
export const MAX_EGG_TEXT = 300;
export const MAX_EGG_URL = 400;
export const EGG_SIZE_DEFAULT = 23;
export const EGG_SIZE_MIN = 8;
export const EGG_SIZE_MAX = 160;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const UPLOAD_ACCEPT = "image/png,image/jpeg,image/webp";
export const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const EGG_SCENE_ASPECT = 3200 / 868;
export const REVEAL_MARGIN = 0.1;

const MAX_ZOOM = 8;
const MIN_VISIBLE = 96;

export interface Size {
  w: number;
  h: number;
}

export interface View {
  zoom: number;
  ox: number;
  oy: number;
}

export interface Band {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(1, value));
}

export function worldSize(size: Size, zoom: number): Size {
  const width = size.w * zoom;
  return { w: width, h: width / EGG_SCENE_ASPECT };
}

export function clampPan(view: View, size: Size): View {
  const world = worldSize(size, view.zoom);
  const ox = Math.min(size.w - MIN_VISIBLE, Math.max(MIN_VISIBLE - world.w, view.ox));
  const oy = Math.min(size.h - MIN_VISIBLE, Math.max(MIN_VISIBLE - world.h, view.oy));
  return { zoom: view.zoom, ox, oy };
}

export function fitView(size: Size): View {
  const world = worldSize(size, 1);
  return clampPan(
    {
      zoom: 1,
      ox: (size.w - world.w) / 2,
      oy: (size.h - world.h) / 2,
    },
    size,
  );
}

export function zoomAround(view: View, size: Size, zoom: number, px: number, py: number): View {
  const next = clampZoom(zoom);
  const ratio = next / view.zoom;
  return clampPan(
    {
      zoom: next,
      ox: px - (px - view.ox) * ratio,
      oy: py - (py - view.oy) * ratio,
    },
    size,
  );
}

export function revealEgg(
  egg: { x: number; y: number },
  view: View,
  size: Size,
): View {
  const world = worldSize(size, view.zoom);
  const spotX = view.ox + egg.x * world.w;
  const spotY = view.oy + egg.y * world.h;
  const dx =
    Math.min(size.w * (1 - REVEAL_MARGIN), Math.max(size.w * REVEAL_MARGIN, spotX)) - spotX;
  const dy =
    Math.min(size.h * (1 - REVEAL_MARGIN), Math.max(size.h * REVEAL_MARGIN, spotY)) - spotY;
  return clampPan({ zoom: view.zoom, ox: view.ox + dx, oy: view.oy + dy }, size);
}

export function screenToEgg(
  px: number,
  py: number,
  view: View,
  size: Size,
): { x: number; y: number } {
  const world = worldSize(size, view.zoom);
  return {
    x: clamp01((px - view.ox) / world.w),
    y: clamp01((py - view.oy) / world.h),
  };
}

export function bandBox(band: Band): { left: string; top: string; width: string; height: string } {
  return {
    left: `${band.x0 * 100}%`,
    top: `${band.y0 * 100}%`,
    width: `${Math.max(band.x1 - band.x0, 0) * 100}%`,
    height: `${Math.max(band.y1 - band.y0, 0) * 100}%`,
  };
}

export function visibleBand(vw: number, vh: number): Band {
  const box = sceneLayerBox(vw, vh, true);
  return {
    x0: clamp01(-box.left / box.width),
    x1: clamp01((vw - box.left) / box.width),
    y0: clamp01(-box.top / box.height),
    y1: clamp01((vh - box.top) / box.height),
  };
}

export function eggHasContent(egg: EggPoint): boolean {
  if (egg.kind === "bilibili") {
    return Boolean(egg.title.trim() || egg.url.trim() || egg.cover);
  }
  return Boolean(egg.text.trim() || egg.image);
}

export function eggSummary(egg: EggPoint): string {
  if (egg.kind === "bilibili") {
    return egg.title.trim() || egg.url.trim() || "未命名视频";
  }
  const line = egg.text.split("\n").find((item) => item.trim()) ?? "";
  if (line.trim()) return line.trim();
  return egg.image ? "纯图片" : "空白彩蛋";
}

export function eggKindLabel(egg: EggPoint): string {
  return egg.kind === "bilibili" ? "B站卡片" : "图文";
}

export function newEggId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `egg-${crypto.randomUUID()}`;
  }
  return `egg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createEgg(x: number, y: number): EggPoint {
  return {
    id: newEggId(),
    x: clamp01(x),
    y: clamp01(y),
    kind: "note",
    text: "",
    image: "",
    url: "",
    cover: "",
    avatar: "",
    title: "",
    date: "",
    duration: 0,
    size: EGG_SIZE_DEFAULT,
  };
}

export function clampEggSize(value: number): number {
  if (!Number.isFinite(value)) return EGG_SIZE_DEFAULT;
  return Math.min(EGG_SIZE_MAX, Math.max(EGG_SIZE_MIN, Math.round(value)));
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";

  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");

  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

export function serializeEggs(eggs: EggPoint[]): string {
  return JSON.stringify(
    eggs.map((egg) => [
      egg.id,
      egg.kind,
      egg.x.toFixed(4),
      egg.y.toFixed(4),
      egg.text,
      egg.image,
      egg.url,
      egg.cover,
      egg.title,
      egg.date,
      egg.duration ?? 0,
      egg.avatar ?? "",
      egg.size ?? EGG_SIZE_DEFAULT,
    ]),
  );
}
