export const SCENE_BACKGROUND = {
  base: "scene-b-3200.webp",
  wide: "scene-b-5120.webp",
} as const;

export const BG_W_RATIO = 1.873171;
export const BG_H_RATIO = 0.533854;
export const LAYER_W_RATIO = 1.966797;
export const KEEP_RATIO = 0.966797;
export const PAN_RATIO = 0.244317;
export const SHIFT_RATIO = 0.083039;
export const NARROW_MAX_WIDTH = 899;
export const TALL_RATIO = 117 / 125;
export const SCENE_OVERSCAN = 24;
export const PREVIEW_VIEWPORT = { width: 1920, height: 1080 } as const;

export interface LayerBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function sceneLayerBox(vw: number, vh: number, panned: boolean): LayerBox {
  const bgW = Math.max(vw, BG_W_RATIO * vh);
  const pan = panned && vw > NARROW_MAX_WIDTH ? 0.5 * vw - PAN_RATIO * bgW : 0;
  const shift = vw / vh <= TALL_RATIO ? -SHIFT_RATIO * bgW : 0;
  return {
    left: (vw - bgW) / 2 - KEEP_RATIO * bgW + pan + shift,
    top: (vh - Math.max(BG_H_RATIO * vw, vh)) / 2,
    width: LAYER_W_RATIO * bgW,
    height: BG_H_RATIO * bgW,
  };
}

function clampValue(min: number, value: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function scaledSceneLayer(vw: number, vh: number, panned: boolean): LayerBox {
  const layer = sceneLayerBox(vw, vh, panned);
  const zoom = 1 + SCENE_OVERSCAN / Math.min(layer.width, layer.height);
  const width = layer.width * zoom;
  const height = layer.height * zoom;
  return {
    left: layer.left - (width - layer.width) / 2,
    top: layer.top - (height - layer.height) / 2,
    width,
    height,
  };
}

function relativeRect(target: LayerBox, image: LayerBox): LayerBox {
  return {
    left: ((target.left - image.left) / image.width) * 100,
    top: ((target.top - image.top) / image.height) * 100,
    width: (target.width / image.width) * 100,
    height: (target.height / image.height) * 100,
  };
}

export function fixedLayoutPreview(introEnabled: boolean): {
  songlist: LayerBox;
  intro: LayerBox | null;
} {
  const { width: vw, height: vh } = PREVIEW_VIEWPORT;
  const cardWidth = clampValue(1280, vw * 0.8, 2800);
  const headerAvatar = clampValue(42, vw * 0.0225, 76);
  const headerPadding = clampValue(14, vw * 0.0075, 26);
  const headerHeight = headerAvatar + headerPadding * 2;
  const headerGap = clampValue(12, vw * 0.007, 24);
  const cardHeight = vh - 28 - 24 - 12 - headerHeight - headerGap;
  const songlist = {
    left: (vw - cardWidth) / 2,
    top: 24 + headerHeight + headerGap,
    width: cardWidth,
    height: cardHeight,
  };
  const intro = {
    left: 0,
    top: 0,
    width: vw,
    height: vh,
  };

  return {
    songlist: relativeRect(songlist, scaledSceneLayer(vw, vh, false)),
    intro: introEnabled ? relativeRect(intro, scaledSceneLayer(vw, vh, true)) : null,
  };
}
