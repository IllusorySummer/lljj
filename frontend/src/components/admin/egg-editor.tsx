"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Eye,
  EyeClosed,
  FloppyDisk,
  Maximize,
  Plus,
  RefreshDouble,
  Trash,
  ZoomIn,
  ZoomOut,
} from "iconoir-react";
import { toast } from "sonner";

import { EggCanvas } from "@/components/admin/egg-canvas";
import { EggInspector } from "@/components/admin/egg-inspector";
import { Card } from "@/components/admin/shell";
import { api } from "@/lib/api";
import {
  MAX_EGGS,
  clampPan,
  createEgg,
  eggHasContent,
  eggKindLabel,
  eggSummary,
  fitView,
  revealEgg,
  screenToEgg,
  serializeEggs,
  visibleBand,
  zoomAround,
  type Size,
  type View,
} from "@/lib/eggs";
import type { EggPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

function initialViewport(): Size {
  if (typeof window === "undefined") return { w: 1440, h: 900 };
  return { w: window.innerWidth, h: window.innerHeight };
}

export function EggEditor({ initialEggs, background = "" }: { initialEggs: EggPoint[]; background?: string }) {
  const router = useRouter();
  const [eggs, setEggs] = useState<EggPoint[]>(initialEggs);
  const [saved, setSaved] = useState<EggPoint[]>(initialEggs);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, ox: 0, oy: 0 });
  const [touched, setTouched] = useState(false);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [viewport, setViewport] = useState<Size>(initialViewport);
  const [showBand, setShowBand] = useState(true);
  const [shifting, setShifting] = useState(false);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setSize({ w: rect.width, h: rect.height });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setView((prev) => (touched ? clampPan(prev, size) : fitView(size)));
  }, [size, touched]);

  useEffect(() => {
    const sync = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  const removeEgg = useCallback((id: string) => {
    setEggs((prev) => prev.filter((egg) => egg.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const element = document.activeElement as HTMLElement | null;
      const tag = element?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element?.isContentEditable) {
        return;
      }
      if (event.key === "Delete" && selectedId) {
        event.preventDefault();
        removeEgg(selectedId);
      } else if (event.key === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, removeEgg]);

  const selected = eggs.find((egg) => egg.id === selectedId) ?? null;
  const dirty = useMemo(() => serializeEggs(eggs) !== serializeEggs(saved), [eggs, saved]);

  useEffect(() => {
    if (!dirty) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor || anchor.target === "_blank") return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;

      event.preventDefault();
      event.stopPropagation();
      if (!window.confirm("彩蛋还有未保存的修改，确定要离开吗？")) return;
      const url = new URL(href, window.location.origin);
      router.push(`${url.pathname}${url.search}`);
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, router]);

  const band = useMemo(() => visibleBand(viewport.w, viewport.h), [viewport]);

  useEffect(() => {
    if (!shifting) return;
    const timer = setTimeout(() => setShifting(false), 340);
    return () => clearTimeout(timer);
  }, [shifting]);

  const updateView = useCallback((next: View) => {
    setTouched(true);
    setShifting(false);
    setView(next);
  }, []);

  const patchEgg = (id: string, patch: Partial<EggPoint>) =>
    setEggs((prev) => prev.map((egg) => (egg.id === id ? { ...egg, ...patch } : egg)));

  const addEgg = (x: number, y: number) => {
    if (eggs.length >= MAX_EGGS) {
      toast.error(`最多 ${MAX_EGGS} 个彩蛋`);
      return;
    }
    const egg = createEgg(x, y);
    setEggs((prev) => [...prev, egg]);
    setSelectedId(egg.id);
  };

  const centerSpot = () => screenToEgg(size.w / 2, size.h / 2, view, size);

  const selectEgg = (id: string) => {
    setSelectedId(id);
    const target = eggs.find((egg) => egg.id === id);
    if (!target || size.w === 0) return;

    setTouched(true);
    const next = revealEgg(target, view, size);
    if (next.ox !== view.ox || next.oy !== view.oy) setShifting(true);
    setView(next);
  };

  const zoomBy = (factor: number) =>
    updateView(zoomAround(view, size, view.zoom * factor, size.w / 2, size.h / 2));

  const save = async () => {
    if (saving) return;
    const blank = eggs.findIndex((egg) => !eggHasContent(egg));
    if (blank >= 0) {
      setSelectedId(eggs[blank].id);
      toast.error(`第 ${blank + 1} 个彩蛋还没有内容，补上文字或图片再保存`);
      return;
    }

    setSaving(true);
    try {
      const normalized = await api<EggPoint[]>("/admin/settings/eggs", {
        method: "PATCH",
        body: { eggs },
      });
      setEggs(normalized);
      setSaved(normalized);
      toast.success("彩蛋已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            if (size.w > 0) {
              const spot = centerSpot();
              addEgg(spot.x, spot.y);
            }
          }}
          className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          新增彩蛋
        </button>

        <button
          type="button"
          aria-pressed={showBand}
          onClick={() => setShowBand((prev) => !prev)}
          className={cn(
            "flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted",
            showBand && "bg-tint-slate",
          )}
        >
          <span className="t-icon-swap" data-state={showBand ? "a" : "b"}>
            <Eye className="t-icon size-3.5" data-icon="a" aria-hidden="true" />
            <EyeClosed className="t-icon size-3.5" data-icon="b" aria-hidden="true" />
          </span>
          可见范围
        </button>

        <div className="flex items-center gap-1 rounded-lg border border-border p-1">
          <button
            type="button"
            onClick={() => zoomBy(0.75)}
            aria-label="缩小"
            className="rounded-md p-1 transition-colors hover:bg-muted"
          >
            <ZoomOut className="size-3.5" aria-hidden="true" />
          </button>
          <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
            {Math.round(view.zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            aria-label="放大"
            className="rounded-md p-1 transition-colors hover:bg-muted"
          >
            <ZoomIn className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setTouched(false);
              setView(fitView(size));
            }}
            aria-label="适应宽度"
            className="rounded-md p-1 transition-colors hover:bg-muted"
          >
            <Maximize className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={save}
          disabled={saving || !dirty}
          className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-40"
        >
          {saving ? (
            <RefreshDouble className="size-4 animate-spin" />
          ) : (
            <FloppyDisk className="size-4" />
          )}
          保存{dirty ? "（有未保存的修改）" : ""}
        </button>
      </div>

      <EggCanvas
        eggs={eggs}
        background={background}
        selectedId={selectedId}
        view={view}
        size={size}
        showBand={showBand}
        band={band}
        shifting={shifting}
        canvasRef={canvasRef}
        onView={updateView}
        onSelect={setSelectedId}
        onMove={(id, x, y) => patchEgg(id, { x, y })}
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <EggList
          eggs={eggs}
          selectedId={selectedId}
          onSelect={selectEgg}
          onRemove={removeEgg}
          onAdd={() => {
            if (size.w > 0) {
              const spot = centerSpot();
              addEgg(spot.x, spot.y);
            }
          }}
        />

        <EggInspector
          egg={selected}
          onPatch={(patch) => {
            if (selected) patchEgg(selected.id, patch);
          }}
          onRemove={() => {
            if (selected) removeEgg(selected.id);
          }}
        />
      </div>
    </Card>
  );
}

function EggList({
  eggs,
  selectedId,
  onSelect,
  onRemove,
  onAdd,
}: {
  eggs: EggPoint[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="min-w-0 self-start rounded-xl border border-border">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="text-xs font-medium text-muted-foreground">彩蛋列表</span>
        <button
          type="button"
          onClick={onAdd}
          disabled={eggs.length >= MAX_EGGS}
          className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs transition-colors hover:bg-muted disabled:opacity-40"
        >
          <Plus className="size-3" aria-hidden="true" />
          新增
        </button>
      </div>

      <div className="max-h-[26rem] overflow-y-auto">
        {eggs.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            还没有彩蛋，点右上角「新增」加一个
          </p>
        ) : (
          eggs.map((egg, index) => (
            <div
              key={egg.id}
              className={cn(
                "flex items-center gap-2 border-b border-border/40 px-3 py-2 transition-colors last:border-0",
                egg.id === selectedId ? "bg-tint-green/60" : "hover:bg-tint-slate/50",
              )}
            >
              <button
                type="button"
                onClick={() => onSelect(egg.id)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                <span className="shrink-0 rounded-md bg-tint-blue px-1.5 py-0.5 text-xs text-blue-900">
                  {eggKindLabel(egg)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{eggSummary(egg)}</span>
              </button>

              <button
                type="button"
                onClick={() => onRemove(egg.id)}
                aria-label="删除彩蛋"
                className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-tint-rose hover:text-red-800"
              >
                <Trash className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
