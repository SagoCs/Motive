import { mediaUrl } from './player';
import type { IndexedTrack } from '../../shared/types';

const SIZE = 1024;
const MAX_QUADRANTS = 4;

export interface MosaicFace {
  key: string;
  url: string | null;
}

const cache = new Map<string, MosaicFace>();

// the four quadrant covers: first come first kept, repeated covers skipped so
// every quadrant shows something distinct (owner ruling 2026-12-04)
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
  ctx.font = '600 96px Sora, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const initial = (track.title ?? '?').charAt(0).toUpperCase();
  ctx.fillText(initial, x + w / 2, y + h / 2);
};

export async function mosaicFace(tracks: IndexedTrack[]): Promise<MosaicFace> {
  const picked = pickMosaicTracks(tracks);
  const key = picked.map((t) => t.id).join('|');
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const face: MosaicFace = { key, url: null };
  if (picked.length > 0) {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      cache.set(key, face);
      return face;
    }
    ctx.fillStyle = '#12151d';
    ctx.fillRect(0, 0, SIZE, SIZE);
    const bitmaps = await Promise.all(picked.map((t) => loadCover(t)));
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
    face.url = await new Promise<string | null>((res) => {
      canvas.toBlob((bl) => res(bl === null ? null : URL.createObjectURL(bl)), 'image/png');
    });
  }
  cache.set(key, face);
  return face;
}

export function cachedMosaicFace(tracks: IndexedTrack[]): MosaicFace | null {
  const picked = pickMosaicTracks(tracks);
  const key = picked.map((t) => t.id).join('|');
  return cache.get(key) ?? null;
}
