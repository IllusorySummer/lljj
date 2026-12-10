let offsetX = 0;
let offsetY = 0;
let scale = 1;
const listeners = new Set<() => void>();

export function publishParallax(x: number, y: number, zoom = 1): void {
  if (x === offsetX && y === offsetY && zoom === scale) return;
  offsetX = x;
  offsetY = y;
  scale = zoom;
  for (const listener of listeners) listener();
}

export function parallaxX(): number {
  return offsetX;
}

export function parallaxY(): number {
  return offsetY;
}

export function parallaxZoom(): number {
  return scale;
}

export function subscribeParallax(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
