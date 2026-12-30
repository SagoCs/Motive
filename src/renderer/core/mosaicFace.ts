import { mediaUrl } from './player';
import type { IndexedTrack } from '../../shared/types';

const SIZE = 512;
const MAX_QUADRANTS = 4;
const MAX_CACHE = 48;

export interface MosaicFace {
  key: string;
  url: string | null;
}

const cache = new Map<string, MosaicFace>();
const inflight = new Map<string, Promise<MosaicFace>>();

export function pickMosaicTracks(tracks: IndexedTrack[]): IndexedTrack[] {
  const picked: IndexedTrack[] = [];
  const seen = new Set<string>();
  for (const track of tracks) {
    const art = track.artFile ?? `none:${track.id}`;
    if (seen.has(art)) continue;
    seen.add(art);
    picked.push(track);
    if (picked.length >= MAX_QUADRANTS) break;
  }
  return picked;
}

const rememberFace = (key: string, face: MosaicFace): void => {
  if (cache.has(key)) {
    const prev = cache.get(key);
    cache.delete(key);
    if (prev !== undefined && prev.url !== null && prev.url !== face.url) {
      URL.revokeObjectURL(prev.url);
    }
  } else if (cache.size >= MAX_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest !== undefined && oldest.url !== null) {
        URL.revokeObjectURL(oldest.url);
      }
    }
  }
  cache.set(key, face);
};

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
  ctx.font = '600 48px Sora, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const initial = (track.title ?? '?').charAt(0).toUpperCase();
  ctx.fillText(initial, x + w / 2, y + h / 2);
};

const encodeCanvas = (canvas: HTMLCanvasElement): Promise<string | null> =>
  new Promise<string | null>((res) => {
    canvas.toBlob(
      (bl) => {
        if (bl !== null) {
          res(URL.createObjectURL(bl));
          return;
        }
        canvas.toBlob((png) => res(png === null ? null : URL.createObjectURL(png)), 'image/png');
      },
      'image/webp',
      0.9,
    );
  });

export async function mosaicFace(tracks: IndexedTrack[]): Promise<MosaicFace> {
  const picked = pickMosaicTracks(tracks);
  const key = picked.map((t) => t.id).join('|');
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const pending = inflight.get(key);
  if (pending !== undefined) return pending;

  const job = (async (): Promise<MosaicFace> => {
    const face: MosaicFace = { key, url: null };
    if (picked.length > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx === null) {
        rememberFace(key, face);
        return face;
      }
      ctx.fillStyle = '#12151d';
      ctx.fillRect(0, 0, SIZE, SIZE);
      const bitmaps = await Promise.all(picked.map((t) => loadCover(t)));
      try {
        const half = SIZE / 2;
        const b0 = bitmaps[0] ?? null;
        const b1 = bitmaps[1] ?? null;
        const b2 = bitmaps[2] ?? null;
        const b3 = bitmaps[3] ?? null;
        if (picked.length >= 4) {
          drawCover(ctx, picked[0]!, b0, 0, 0, half, half);
          drawCover(ctx, picked[1]!, b1, half, 0, half, half);
          drawCover(ctx, picked[2]!, b2, 0, half, half, half);
          drawCover(ctx, picked[3]!, b3, half, half, half, half);
        } else if (picked.length === 3) {
          drawCover(ctx, picked[0]!, b0, 0, 0, SIZE, half);
          drawCover(ctx, picked[1]!, b1, 0, half, half, half);
          drawCover(ctx, picked[2]!, b2, half, half, half, half);
        } else if (picked.length === 2) {
          drawCover(ctx, picked[0]!, b0, 0, 0, half, SIZE);
          drawCover(ctx, picked[1]!, b1, half, 0, half, SIZE);
        } else {
          drawCover(ctx, picked[0]!, b0, 0, 0, SIZE, SIZE);
        }
      } finally {
        for (const bmp of bitmaps) bmp?.close();
      }
      face.url = await encodeCanvas(canvas);
    }
    rememberFace(key, face);
    return face;
  })();

  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}

export function cachedMosaicFace(tracks: IndexedTrack[]): MosaicFace | null {
  const picked = pickMosaicTracks(tracks);
  const key = picked.map((t) => t.id).join('|');
  const hit = cache.get(key);
  if (hit === undefined) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}
