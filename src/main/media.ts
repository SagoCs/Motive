import { protocol, nativeImage } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const SCHEME = 'media';
const SMALL_IMAGE_BYTES = 262144;
const THUMB_WIDTH = 128;
const THUMB_JPEG_QUALITY = 82;
const CARD_BUCKETS = new Set([600, 768, 960]);
const CARD_DEFAULT_PX = 960;
const CARD_JPEG_QUALITY = 93;
const IS_WIN = process.platform === 'win32';
const HASHED_ART_FILE = /^[0-9a-f]{16}\.[^.]+$/i;

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ]);
}

let allowedRoots: (() => string[]) | null = null;
let artRootDir: string | null = null;
const createdCardDirs = new Set<string>();
let cardTmpSeq = 0;
let cachedRawRoots: string[] = [];
let cachedNormRoots: Array<{ raw: string; norm: string; prefix: string }> = [];
const healing = new Map<string, Promise<boolean>>();
const cardJobs = new Map<string, Promise<Buffer | null>>();
const passthroughCards = new Set<string>();

export function attachMediaHandler(getRoots: () => string[], artDir?: string): void {
  allowedRoots = getRoots;
  artRootDir = artDir ?? null;
  createdCardDirs.clear();
  cachedRawRoots = [];
  cachedNormRoots = [];
  passthroughCards.clear();
  if (artDir !== undefined) {
    void fs.rm(path.join(artDir, 'cards'), { recursive: true, force: true }).catch(() => undefined);
    void fs.rm(path.join(artDir, 'cards480'), { recursive: true, force: true }).catch(() => undefined);
  }
  protocol.handle(SCHEME, (request) => handleMediaRequest(request));
}

async function handleMediaRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.host !== 'local') return textResponse(400, 'unrecognized media host');
    const decoded = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    if (!decoded.includes(path.sep) && !decoded.includes('/')) return textResponse(400, 'malformed media path');
    const resolved = path.resolve(decoded);
    const root = resolveAllowedRoot(resolved);
    if (root === null) return textResponse(403, 'path outside music root');

    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' && (await healMissingThumbnail(resolved))) {
        try {
          stat = await fs.stat(resolved);
        } catch {
          return textResponse(404, 'track not found');
        }
      } else {
        return textResponse(404, 'track not found');
      }
    }
    if (!stat.isFile()) return textResponse(404, 'not a file');

    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? IMAGE_MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const isImage = IMAGE_MIME_BY_EXT[ext] !== undefined;
    const immutable = isImage && HASHED_ART_FILE.test(path.basename(resolved));

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: baseHeaders(mime, stat.size, isImage, immutable),
      });
    }

    const rangeHeader = request.headers.get('range');
    const range = rangeHeader === null ? null : /bytes=(\d*)-(\d*)/.exec(rangeHeader);

    if (range !== null && range[1] !== undefined && range[1] !== '') {
      const start = parseInt(range[1], 10);
      const end =
        range[2] !== undefined && range[2] !== ''
          ? Math.min(parseInt(range[2], 10), stat.size - 1)
          : stat.size - 1;
      if (start > end || start >= stat.size) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }
      const stream = createReadStream(resolved, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
        status: 206,
        headers: {
          ...baseHeaders(mime, end - start + 1, isImage, immutable),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        },
      });
    }

    const cardParam = url.searchParams.get('card');
    if (isImage && cardParam !== null && artRootDir !== null) {
      const parsed = cardParam === '1' ? CARD_DEFAULT_PX : parseInt(cardParam, 10);
      const maxPx = CARD_BUCKETS.has(parsed) ? parsed : CARD_DEFAULT_PX;
      const passKey = `${maxPx}|${resolved}`;
      if (!passthroughCards.has(passKey)) {
        const cardBytes = await getOrCreateCardImage(resolved, stat.size, stat.mtimeMs, maxPx, passKey);
        if (cardBytes !== null) {
          return new Response(new Uint8Array(cardBytes), {
            status: 200,
            headers: baseHeaders('image/jpeg', cardBytes.byteLength, true, true),
          });
        }
      }
    }

    if (isImage && stat.size <= SMALL_IMAGE_BYTES) {
      const data = await fs.readFile(resolved);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: baseHeaders(mime, data.byteLength, isImage, immutable),
      });
    }

    const stream = createReadStream(resolved);
    return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
      status: 200,
      headers: baseHeaders(mime, stat.size, isImage, immutable),
    });
  } catch (err) {
    return textResponse(500, `media handler error: ${String(err)}`);
  }
}

async function getOrCreateCardImage(
  resolved: string,
  size: number,
  mtimeMs: number,
  maxPx: number,
  passKey: string,
): Promise<Buffer | null> {
  if (artRootDir === null) return null;
  const dir = path.join(artRootDir, `cards${maxPx}`);
  const base = path.basename(resolved);
  const key = HASHED_ART_FILE.test(base)
    ? base.slice(0, base.lastIndexOf('.'))
    : createHash('sha1').update(`${resolved}|${mtimeMs}|${size}`).digest('hex').slice(0, 16);
  const dest = path.join(dir, `${key}.jpg`);

  try {
    return await fs.readFile(dest);
  } catch {
  }

  const running = cardJobs.get(dest);
  if (running !== undefined) return running;

  const job = (async (): Promise<Buffer | null> => {
    try {
      const raw = await fs.readFile(resolved);
      const img = nativeImage.createFromBuffer(raw);
      if (img.isEmpty()) return null;
      const { width, height } = img.getSize();
      if (width <= 0 || height <= 0) return null;
      if (width <= maxPx && height <= maxPx) {
        passthroughCards.add(passKey);
        return null;
      }
      const scaled =
        width >= height
          ? img.resize({ width: maxPx, quality: 'best' })
          : img.resize({ height: maxPx, quality: 'best' });
      const out = scaled.toJPEG(CARD_JPEG_QUALITY);
      if (!createdCardDirs.has(dir)) {
        await fs.mkdir(dir, { recursive: true });
        createdCardDirs.add(dir);
      }
      const tmp = `${dest}.${process.pid}.${++cardTmpSeq}.tmp`;
      try {
        await fs.writeFile(tmp, out);
        await fs.rename(tmp, dest);
      } catch {
        await fs.unlink(tmp).catch(() => undefined);
      }
      return out;
    } catch {
      return null;
    }
  })();

  cardJobs.set(dest, job);
  void job.finally(() => cardJobs.delete(dest));
  return job;
}

function healMissingThumbnail(resolved: string): Promise<boolean> {
  if (path.basename(path.dirname(resolved)) !== 'thumbs') return Promise.resolve(false);
  const existing = healing.get(resolved);
  if (existing !== undefined) return existing;
  const job = (async (): Promise<boolean> => {
    const stem = path.basename(resolved).replace(/\.[^.]+$/, '');
    const parentDir = path.dirname(path.dirname(resolved));
    for (const cand of ['.jpg', '.jpeg', '.png', '.webp']) {
      const original = path.join(parentDir, stem + cand);
      try {
        await fs.access(original);
      } catch {
        continue;
      }
      try {
        const img = nativeImage.createFromPath(original);
        if (img.isEmpty()) return false;
        await fs.mkdir(path.dirname(resolved), { recursive: true });
        await fs.writeFile(resolved, img.resize({ width: THUMB_WIDTH }).toJPEG(THUMB_JPEG_QUALITY));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  })();
  healing.set(resolved, job);
  void job.finally(() => healing.delete(resolved));
  return job;
}

function getNormalizedRoots(): Array<{ raw: string; norm: string; prefix: string }> {
  if (allowedRoots === null) return [];
  const raw = allowedRoots();
  let same = raw.length === cachedRawRoots.length;
  if (same) {
    for (let i = 0; i < raw.length; i += 1) {
      if (raw[i] !== cachedRawRoots[i]) {
        same = false;
        break;
      }
    }
  }
  if (!same) {
    cachedRawRoots = raw.slice();
    cachedNormRoots = raw.map((r) => {
      const resolved = path.resolve(r);
      const norm = IS_WIN ? resolved.toLowerCase() : resolved;
      const prefix = norm.endsWith(path.sep) ? norm : norm + path.sep;
      return { raw: r, norm, prefix };
    });
  }
  return cachedNormRoots;
}

function resolveAllowedRoot(resolved: string): string | null {
  const candidate = IS_WIN ? resolved.toLowerCase() : resolved;
  for (const entry of getNormalizedRoots()) {
    if (candidate === entry.norm || candidate.startsWith(entry.prefix)) return entry.raw;
  }
  return null;
}

function baseHeaders(mime: string, length: number, isImage: boolean, immutable: boolean): Record<string, string> {
  return {
    'Content-Type': mime,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': immutable
      ? 'public, max-age=31536000, immutable'
      : isImage
        ? 'public, max-age=86400'
        : 'no-store',
  };
}

function textResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain' },
  });
}
