import { libraryStore } from './libraryStore';
import { mediaUrl } from './player';
import { playCounts } from './playCounts';
import type { IndexedTrack } from '../../shared/types';

export interface MostPlayedItem {
  track: IndexedTrack;
  count: number;
  lastMs: number;
}

type Listener = () => void;

const listeners: Listener[] = [];

const notify = (): void => {
  for (const cb of listeners) cb();
};

playCounts.onChange(notify);
libraryStore.onChange(notify);

const derive = (): MostPlayedItem[] => {
  const result = libraryStore.result;
  if (result === null || !result.ok) return [];
  const items: MostPlayedItem[] = [];
  for (const track of result.tracks) {
    const count = playCounts.count(track.id);
    if (count <= 0) continue;
    items.push({ track, count, lastMs: playCounts.lastMs(track.id) });
  }
  items.sort((a, b) => b.count - a.count || b.lastMs - a.lastMs);
  return items;
};

let faceKey = '';
let faceUrl: string | null = null;

const SIZE = 256;

const loadCover = async (track: IndexedTrack): Promise<ImageBitmap | null> => {
  if (track.artFile === null) return null;
  try {
    const res = await fetch(mediaUrl(track.artFile));
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch {
    return null;
  }
};

const drawCover = (
  ctx: CanvasRenderingContext2D,
  track: IndexedTrack,
  bmp: ImageBitmap | null,
  x: number,
  y: number,
  w: number,
  h: number,
): void => {
  if (bmp !== null) {
    const scale = Math.max(w / bmp.width, h / bmp.height);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (bmp.width - sw) / 2;
    const sy = (bmp.height - sh) / 2;
    ctx.drawImage(bmp, sx, sy, sw, sh, x, y, w, h);
    return;
  }
  ctx.fillStyle = '#12151d';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = 'rgba(238, 240, 255, 0.55)';
  ctx.font = '600 40px Sora, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const initial = (track.title ?? '?').charAt(0).toUpperCase();
  ctx.fillText(initial, x + w / 2, y + h / 2);
};

// the face degrades with the count: 4 = the full 2x2 mosaic, 3 = one wide
// crown over two halves, 2 = halves, 1 = a single cover. No holes, ever.
export const mostPlayedFace = async (items: MostPlayedItem[]): Promise<string | null> => {
  const top = items.slice(0, 4);
  if (top.length === 0) return null;
  const key = top.map((i) => i.track.id).join('|');
  if (key === faceKey) return faceUrl;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;
  ctx.fillStyle = '#12151d';
  ctx.fillRect(0, 0, SIZE, SIZE);
  const bitmaps = await Promise.all(top.map((i) => loadCover(i.track)));
  const b0 = bitmaps[0] ?? null;
  const b1 = bitmaps[1] ?? null;
  const b2 = bitmaps[2] ?? null;
  const b3 = bitmaps[3] ?? null;
  if (bitmaps.length >= 4) {
    const half = SIZE / 2;
    drawCover(ctx, top[0]!.track, b0, 0, 0, half, half);
    drawCover(ctx, top[1]!.track, b1, half, 0, half, half);
    drawCover(ctx, top[2]!.track, b2, 0, half, half, half);
    drawCover(ctx, top[3]!.track, b3, half, half, half, half);
  } else if (bitmaps.length === 3) {
    drawCover(ctx, top[0]!.track, b0, 0, 0, SIZE, SIZE / 2);
    drawCover(ctx, top[1]!.track, b1, 0, SIZE / 2, SIZE / 2, SIZE / 2);
    drawCover(ctx, top[2]!.track, b2, SIZE / 2, SIZE / 2, SIZE / 2, SIZE / 2);
  } else if (bitmaps.length === 2) {
    drawCover(ctx, top[0]!.track, b0, 0, 0, SIZE / 2, SIZE);
    drawCover(ctx, top[1]!.track, b1, SIZE / 2, 0, SIZE / 2, SIZE);
  } else {
    drawCover(ctx, top[0]!.track, b0, 0, 0, SIZE, SIZE);
  }
  faceKey = key;
  faceUrl = canvas.toDataURL('image/png');
  return faceUrl;
};

export const mostPlayed = {
  top(n: number): MostPlayedItem[] {
    return derive().slice(0, n);
  },
  all(): MostPlayedItem[] {
    return derive();
  },
  onChange(cb: Listener): () => void {
    listeners.push(cb);
    return () => {
      const at = listeners.indexOf(cb);
      if (at >= 0) listeners.splice(at, 1);
    };
  },
  face: mostPlayedFace,
  cachedFace(): { key: string; url: string | null } {
    return { key: faceKey, url: faceUrl };
  },
};
