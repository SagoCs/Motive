import { app, nativeImage, shell } from 'electron';
import { fnv1a } from '../shared/fnv1a';
import type { NativeImage } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, promises as fs } from 'node:fs';
import { extname, dirname, join, relative, sep } from 'node:path';
import { parseFile, type IPicture, type ICommonTagsResult } from 'music-metadata';
import type { IndexedTrack, LibraryResult } from '../shared/types';

export const AUDIO_EXTS = new Set(['.mp3', '.flac', '.ogg', '.oga', '.wav', '.m4a', '.aac', '.opus']);
const MAX_DEPTH = 12;
const CONCURRENCY = 8;
const INDEX_VERSION = 9;

const CREDIT_SPLIT = /\s*[;,]\s*|\s+feat\.?\s+|\s+ft\.\s*|\s+featuring\s+/i;

function splitCredit(credit: string): string[] {
  return credit
    .split(CREDIT_SPLIT)
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

function hasCreditSeparator(credit: string): boolean {
  return splitCredit(credit).length > 1;
}

function primaryFromCredit(credit: string): string | null {
  const parts = splitCredit(credit);
  const first = parts[0];
  if (first === undefined || parts.length < 2) return null;
  return first;
}

const THUMB_WIDTH = 128;
const THUMB_JPEG_QUALITY = 82;

export const FALLBACK_ART = [
  'cover.jpg', 'cover.png', 'folder.jpg', 'folder.png',
  'front.jpg', 'front.png', 'album.jpg', 'album.png',
];

export interface ScanContext {
  roots: string[];
  artDir: string;
  onProgress?: (done: number, total: number, lyricsDone: number, lyricsTotal: number) => void;
}

interface CachedIndex {
  version: number;
  roots: string[];
  scannedAt: string;
  tracks: IndexedTrack[];
  forgotten?: IndexedTrack[];
}

function indexPath(): string {
  return join(app.getPath('userData'), 'index.json');
}

export function artCacheDir(): string {
  return join(app.getPath('userData'), 'art');
}

function loadIndex(): CachedIndex | null {
  try {
    if (!existsSync(indexPath())) return null;
    const parsed = JSON.parse(readFileSync(indexPath(), 'utf8')) as CachedIndex;
    if (parsed.version === INDEX_VERSION) return parsed;
    if (parsed.version === INDEX_VERSION - 1 && Array.isArray(parsed.forgotten)) {
      return {
        version: INDEX_VERSION,
        roots: parsed.roots ?? [],
        scannedAt: '',
        tracks: [],
        forgotten: parsed.forgotten.map((t) => ({ ...t, mtimeMs: typeof t.mtimeMs === 'number' ? t.mtimeMs : 0 })),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function resultOf(index: CachedIndex, roots: string[]): LibraryResult {
  return { ok: true, roots, tracks: index.tracks, forgotten: index.forgotten ?? [] };
}

export function loadCachedIndex(roots: string[]): LibraryResult | null {
  const index = loadIndex();
  if (index === null) return null;
  return resultOf(index, roots);
}

export function forgetTrack(absPath: string, roots: string[]): LibraryResult {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const key = absPath.toLowerCase();
  const track = index.tracks.find((t) => t.absPath.toLowerCase() === key);
  if (track === undefined) return { ok: false, roots, error: 'This song is not in the library' };
  index.tracks = index.tracks.filter((t) => t.absPath.toLowerCase() !== key);
  index.forgotten = [...(index.forgotten ?? []).filter((t) => t.absPath.toLowerCase() !== key), track];
  saveIndex(index);
  return resultOf(index, roots);
}

export function restoreTrack(absPath: string, roots: string[]): LibraryResult {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const key = absPath.toLowerCase();
  const track = (index.forgotten ?? []).find((t) => t.absPath.toLowerCase() === key);
  if (track === undefined) return { ok: false, roots, error: 'This song is not forgotten' };
  if (!existsSync(track.absPath)) return { ok: false, roots, error: 'The file is gone from the disk' };
  index.forgotten = (index.forgotten ?? []).filter((t) => t.absPath.toLowerCase() !== key);
  index.tracks = index.tracks.filter((t) => t.absPath.toLowerCase() !== key);
  const seat = index.tracks.findIndex((t) => t.relPath.localeCompare(track.relPath) > 0);
  if (seat < 0) index.tracks.push(track);
  else index.tracks.splice(seat, 0, track);
  saveIndex(index);
  return resultOf(index, roots);
}

export function remapForgottenPaths(oldVault: string, newVault: string, roots: string[]): LibraryResult {
  const index = loadIndex();
  if (index === null) return { ok: true, roots, tracks: [], forgotten: [] };
  const oldPrefix = oldVault.toLowerCase().replace(/[\\/]+$/, '');
  let changed = 0;
  index.forgotten = (index.forgotten ?? []).map((t) => {
    const low = t.absPath.toLowerCase();
    if (!(low === oldPrefix || low.startsWith(oldPrefix + '\\') || low.startsWith(oldPrefix + '/'))) return t;
    const suffix = t.absPath.slice(oldVault.length);
    const absPath = newVault + suffix;
    const relPath = relative(newVault, absPath).split(sep).join('/');
    changed += 1;
    return { ...t, id: fnv1a(absPath), absPath, relPath };
  });
  if (changed > 0) saveIndex(index);
  return resultOf(index, roots);
}

export async function deleteTrackFile(absPath: string, roots: string[]): Promise<LibraryResult> {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const key = absPath.toLowerCase();
  const track = index.tracks.find((t) => t.absPath.toLowerCase() === key);
  if (track === undefined) return { ok: false, roots, error: 'This song is not in the library' };
  try {
    await shell.trashItem(track.absPath);
  } catch (err) {
    return { ok: false, roots, error: 'The Recycle Bin refused the file' };
  }
  const stem = track.absPath.slice(0, track.absPath.length - track.ext.length - 1);
  for (const candidate of [stem + '.lrc', stem.toLowerCase() + '.lrc']) {
    if (existsSync(candidate)) {
      try {
        await shell.trashItem(candidate);
      } catch {
        break;
      }
    }
  }
  index.tracks = index.tracks.filter((t) => t.absPath.toLowerCase() !== key);
  saveIndex(index);
  return resultOf(index, roots);
}

function artistNameOf(t: IndexedTrack): string | null {
  return t.primaryArtist ?? t.artist;
}

// SET semantics (owner ruling 2026-10-10): forget always sets, never toggles —
// a partially forgotten artist simply completes the set, and repeats are no-ops.
export function forgetArtist(name: string, roots: string[]): LibraryResult {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const lane = index.forgotten ?? [];
  const still: IndexedTrack[] = [];
  for (const t of index.tracks) {
    if (artistNameOf(t) === name) lane.push(t);
    else still.push(t);
  }
  index.tracks = still;
  index.forgotten = lane;
  saveIndex(index);
  return resultOf(index, roots);
}

// The lane's own records of this artist come back; files are never touched.
export function restoreArtist(name: string, roots: string[]): LibraryResult {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const lane: IndexedTrack[] = [];
  const back: IndexedTrack[] = [];
  for (const t of index.forgotten ?? []) {
    if (artistNameOf(t) === name) back.push(t);
    else lane.push(t);
  }
  if (back.length === 0) return { ok: false, roots, error: 'This artist has no forgotten songs' };
  const backPaths = new Set(back.map((t) => t.absPath.toLowerCase()));
  index.forgotten = lane;
  index.tracks = [...index.tracks.filter((t) => !backPaths.has(t.absPath.toLowerCase())), ...back].sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  );
  saveIndex(index);
  return resultOf(index, roots);
}

// scope 'all': every song wearing the name — visible AND hidden — plus the lane
// purge, so no ghost square lingers in the forgotten shelf. scope 'forgotten':
// only the lane's records; visible songs never notice (owner ruling 4).
export async function deleteArtistFiles(name: string, scope: 'all' | 'forgotten', roots: string[]): Promise<LibraryResult> {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const targets: IndexedTrack[] = [];
  if (scope === 'all') {
    for (const t of index.tracks) {
      if (artistNameOf(t) === name) targets.push(t);
    }
  }
  const lane: IndexedTrack[] = [];
  for (const t of index.forgotten ?? []) {
    if (artistNameOf(t) === name) targets.push(t);
    else lane.push(t);
  }
  if (targets.length === 0) return { ok: false, roots, error: 'No songs wear this name' };
  for (const track of targets) {
    try {
      await shell.trashItem(track.absPath);
    } catch {
      return { ok: false, roots, error: 'The Recycle Bin refused a file' };
    }
    const stem = track.absPath.slice(0, track.absPath.length - track.ext.length - 1);
    for (const candidate of [stem + '.lrc', stem.toLowerCase() + '.lrc']) {
      if (existsSync(candidate)) {
        try {
          await shell.trashItem(candidate);
        } catch {
          break;
        }
      }
    }
  }
  const gone = new Set(targets.map((t) => t.absPath.toLowerCase()));
  index.tracks = index.tracks.filter((t) => !gone.has(t.absPath.toLowerCase()));
  index.forgotten = lane;
  saveIndex(index);
  return resultOf(index, roots);
}

function forgottenPaths(index: CachedIndex | null): Set<string> {
  const set = new Set<string>();
  if (index !== null) {
    for (const t of index.forgotten ?? []) set.add(t.absPath.toLowerCase());
  }
  return set;
}

function pruneForgotten(index: CachedIndex): void {
  if (index.forgotten === undefined) return;
  index.forgotten = index.forgotten.filter((t) => existsSync(t.absPath));
}

export async function scanLibraryIncremental(
  ctx: ScanContext,
  newRoots: string[],
  cachedTracks: IndexedTrack[],
): Promise<LibraryResult> {
  for (const root of newRoots) {
    try {
      await fs.access(root);
    } catch (err) {
      return { ok: false, roots: ctx.roots, error: String(err) };
    }
  }

  mkdirSync(ctx.artDir, { recursive: true });

  const index = loadIndex();
  const blocked = forgottenPaths(index);
  const files: Array<{ path: string; root: string; lrc: boolean }> = [];
  for (const root of newRoots) {
    await collectAudioFiles(root, root, 0, files);
  }

  const existing = new Set(cachedTracks.map((t) => `${t.absPath.toLowerCase()}|${t.sizeBytes}`));
  const fresh: IndexedTrack[] = [];
  const fallbackCache = new Map<string, string | null>();
  let done = 0;
  const total = files.length;
  const lyricsTotal = files.reduce((n, f) => n + (f.lrc ? 1 : 0), 0);
  let lyricsDone = 0;
  const report = (): void => ctx.onProgress?.(done, total, lyricsDone, lyricsTotal);
  report();

  for (const file of files) {
    if (blocked.has(file.path.toLowerCase())) {
      done += 1;
      if (file.lrc) lyricsDone += 1;
      report();
      continue;
    }
    const track = await indexFile(file.path, file.root, ctx, fallbackCache);
    done += 1;
    if (file.lrc) lyricsDone += 1;
    report();
    const key = `${track.absPath.toLowerCase()}|${track.sizeBytes}`;
    if (existing.has(key)) continue;
    existing.add(key);
    fresh.push(track);
  }

  const tracks = [...cachedTracks, ...fresh];
  const saved: CachedIndex = {
    version: INDEX_VERSION,
    roots: ctx.roots,
    scannedAt: new Date().toISOString(),
    tracks,
    forgotten: index?.forgotten ?? [],
  };
  pruneForgotten(saved);
  saveIndex(saved);
  savePalettes();
  return resultOf(saved, ctx.roots);
}

function saveIndex(index: CachedIndex): void {
  try {
    writeFileSync(indexPath(), JSON.stringify(index));
  } catch {
    return;
  }
}

export async function scanLibrary(ctx: ScanContext): Promise<LibraryResult> {
  for (const root of ctx.roots) {
    try {
      await fs.access(root);
    } catch (err) {
      return { ok: false, roots: ctx.roots, error: String(err) };
    }
  }

  mkdirSync(ctx.artDir, { recursive: true });

  const index = loadIndex();
  const blocked = forgottenPaths(index);
  const files: Array<{ path: string; root: string; lrc: boolean }> = [];
  for (const root of ctx.roots) {
    await collectAudioFiles(root, root, 0, files);
  }

  const reusable = new Map<string, IndexedTrack>();
  if (index !== null) {
    for (const t of index.tracks) {
      const key = t.absPath.toLowerCase();
      if (!blocked.has(key)) reusable.set(key, t);
    }
  }

  const tracks: IndexedTrack[] = [];
  const fallbackCache = new Map<string, string | null>();
  const seen = new Set<string>();
  let cursor = 0;
  const total = files.length;
  const lyricsTotal = files.reduce((n, f) => n + (f.lrc ? 1 : 0), 0);
  let lyricsDone = 0;

  const report = (): void => ctx.onProgress?.(tracks.length, total, lyricsDone, lyricsTotal);
  if (total === 0) {
    report();
    const saved: CachedIndex = { version: INDEX_VERSION, roots: ctx.roots, scannedAt: new Date().toISOString(), tracks, forgotten: index?.forgotten ?? [] };
    pruneForgotten(saved);
    saveIndex(saved);
    return resultOf(saved, ctx.roots);
  }

  const reuseTrack = async (path: string): Promise<IndexedTrack | null> => {
    const cached = reusable.get(path.toLowerCase());
    if (cached === undefined) return null;
    const st = await fs.stat(path).catch(() => null);
    if (st === null) return null;
    if (cached.sizeBytes !== st.size || cached.mtimeMs !== st.mtimeMs) return null;
    if (cached.artFile !== null && !(await fs.access(cached.artFile).then(() => true, () => false))) return null;
    return cached;
  };

  const worker = async (): Promise<void> => {
    while (cursor < files.length) {
      const file = files[cursor];
      cursor += 1;
      if (file === undefined) break;
      if (blocked.has(file.path.toLowerCase())) {
        if (file.lrc) lyricsDone += 1;
        continue;
      }
      const track = (await reuseTrack(file.path)) ?? (await indexFile(file.path, file.root, ctx, fallbackCache));
      const dedupeKey = `${track.absPath.toLowerCase()}|${track.sizeBytes}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      tracks.push(track);
      if (file.lrc) lyricsDone += 1;
      if (tracks.length % 25 === 0 || tracks.length === total) report();
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
  report();

  const known = new Set<string>();
  for (const t of tracks) {
    if (t.artist !== null && !hasCreditSeparator(t.artist)) known.add(t.artist.toLowerCase());
    const p = t.primaryArtist;
    if (p != null) known.add(p.toLowerCase());
  }
  for (const t of tracks) {
    if (t.artist === null || t.primaryArtist == null) continue;
    if (known.has(t.primaryArtist.toLowerCase())) continue;
    for (const part of splitCredit(t.artist).slice(1)) {
      if (known.has(part.toLowerCase())) {
        t.primaryArtist = part;
        break;
      }
    }
  }

  tracks.sort((a, b) => a.relPath.localeCompare(b.relPath));
  const saved: CachedIndex = {
    version: INDEX_VERSION,
    roots: ctx.roots,
    scannedAt: new Date().toISOString(),
    tracks,
    forgotten: index?.forgotten ?? [],
  };
  pruneForgotten(saved);
  saveIndex(saved);
  savePalettes();
  return resultOf(saved, ctx.roots);
}

async function collectAudioFiles(
  dir: string,
  root: string,
  depth: number,
  out: Array<{ path: string; root: string; lrc: boolean }>,
): Promise<void> {
  if (depth > MAX_DEPTH || out.length >= 20000) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  // Beside-.lrc knowledge costs nothing here: the directory is already read.
  const lrcStems = new Set(
    entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.lrc'))
      .map((e) => e.name.slice(0, -4).toLowerCase()),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.')) await collectAudioFiles(full, root, depth + 1, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!AUDIO_EXTS.has(extname(entry.name).toLowerCase())) continue;
    const stem = entry.name.slice(0, entry.name.length - extname(entry.name).length).toLowerCase();
    out.push({ path: full, root, lrc: lrcStems.has(stem) });
  }
}

async function indexFile(
  fullPath: string,
  root: string,
  ctx: ScanContext,
  fallbackCache: Map<string, string | null>,
): Promise<IndexedTrack> {
  const base = await baseFields(fullPath, root);
  try {
    const meta = await parseFile(fullPath, { duration: true });
    const common: ICommonTagsResult = meta.common;
    const picture = common.picture !== undefined && common.picture.length > 0 ? common.picture[0] : undefined;

    let artFile: string | null = null;
    if (picture) {
      artFile = writeAlbumArt(picture, albumKey(common), ctx.artDir);
    }
    if (artFile === null) {
      artFile = folderFallbackArt(dirname(fullPath), fallbackCache);
    }

    const duration = meta.format.duration;
    const artistCredit = clean(common.artist);
    return {
      ...base,
      title: clean(common.title) ?? stripExt(base.fileName),
      artist: artistCredit,
      primaryArtist: artistCredit !== null ? primaryFromCredit(artistCredit) : null,
      albumArtist: clean(common.albumartist) ?? clean(common.artist),
      album: clean(common.album),
      trackNo: common.track?.no ?? null,
      discNo: common.disk?.no ?? null,
      year: common.year ?? null,
      bpm: typeof common.bpm === 'number' && Number.isFinite(common.bpm) ? Math.round(common.bpm) : null,
      durationSec: duration !== undefined && Number.isFinite(duration) ? duration : null,
      artFile,
      palette: null,
      paletteWeights: undefined,
    };
  } catch {
    return {
      ...base,
      title: stripExt(base.fileName),
      artist: null,
      primaryArtist: null,
      albumArtist: null,
      album: null,
      trackNo: null,
      discNo: null,
      year: null,
      bpm: null,
      durationSec: null,
      artFile: folderFallbackArt(dirname(fullPath), fallbackCache),
      palette: null,
    };
  }
}

interface PaletteEntry {
  m: number;
  s: number;
  c: string[];
  w: number[];
}

function paletteStorePath(): string {
  return join(app.getPath('userData'), 'palettes.json');
}

let palettes: Map<string, PaletteEntry> | null = null;
let palettesDirty = false;

function paletteStore(): Map<string, PaletteEntry> {
  if (palettes === null) {
    palettes = new Map();
    try {
      const parsed = JSON.parse(readFileSync(paletteStorePath(), 'utf8')) as {
        entries?: Record<string, PaletteEntry>;
      };
      if (parsed.entries !== null && typeof parsed.entries === 'object') {
        for (const [artPath, entry] of Object.entries(parsed.entries)) {
          if (
            typeof entry?.m === 'number' &&
            typeof entry?.s === 'number' &&
            Array.isArray(entry.c) &&
            Array.isArray(entry.w)
          ) {
            palettes.set(artPath, entry);
          }
        }
      }
    } catch {
      return palettes;
    }
  }
  return palettes;
}

function paletteForStore(artFile: string, st: { mtimeMs: number; size: number }): { colors: string[]; weights: number[] } | null {
  const store = paletteStore();
  const hit = store.get(artFile);
  if (hit !== undefined && hit.m === st.mtimeMs && hit.s === st.size) {
    return { colors: hit.c, weights: hit.w };
  }
  return null;
}

function savePalettes(): void {
  if (!palettesDirty || palettes === null) return;
  for (const artPath of [...palettes.keys()]) {
    if (!existsSync(artPath)) palettes.delete(artPath);
  }
  const entries: Record<string, PaletteEntry> = {};
  for (const [artPath, entry] of palettes) entries[artPath] = entry;
  try {
    writeFileSync(paletteStorePath(), JSON.stringify({ version: 1, entries }));
    palettesDirty = false;
  } catch {
    return;
  }
}

function paletteFromImage(small: NativeImage): { colors: string[]; weights: number[] } | null {
  try {
    const tiny = small.resize({ width: 64, height: 64 });
    const buf = tiny.toBitmap();
    const len = buf.length - (buf.length % 4);
    const total = len / 4;
    if (total === 0) return null;

    interface Bucket { n: number; r: number; g: number; b: number }
    const buckets = new Map<number, Bucket>();

    for (let i = 0; i < len; i += 4) {
      const b = buf[i];
      const g = buf[i + 1];
      const r = buf[i + 2];
      if (r === undefined || g === undefined || b === undefined) continue;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const cur = buckets.get(key);
      if (cur !== undefined) {
        cur.n += 1;
        cur.r += r;
        cur.g += g;
        cur.b += b;
      } else {
        buckets.set(key, { n: 1, r, g, b });
      }
    }

    interface Candidate { r: number; g: number; b: number; share: number; chroma: number }
    const candidates: Candidate[] = [];
    for (const bucket of buckets.values()) {
      const r = Math.round(bucket.r / bucket.n);
      const g = Math.round(bucket.g / bucket.n);
      const b = Math.round(bucket.b / bucket.n);
      const mx = Math.max(r, g, b) / 255;
      const mn = Math.min(r, g, b) / 255;
      const l = (mx + mn) / 2;
      const s = mx === mn ? 0 : l > 0.5 ? (mx - mn) / (2 - mx - mn) : (mx - mn) / (mx + mn);
      candidates.push({ r, g, b, share: bucket.n / total, chroma: (1 - Math.abs(2 * l - 1)) * s * 100 });
    }

    const manhattan = (a: Candidate, c: Candidate): number =>
      Math.abs(a.r - c.r) + Math.abs(a.g - c.g) + Math.abs(a.b - c.b);

    const byPop = [...candidates].sort((a, c) => c.share - a.share);
    const base: Candidate[] = [];
    for (const c of byPop) {
      if (base.every((p) => manhattan(p, c) >= 72)) base.push(c);
      if (base.length >= 4) break;
    }

    const vivid = candidates
      .filter((c) => c.chroma > 6 && !base.includes(c))
      .sort((a, c) => c.chroma * Math.sqrt(c.share) - a.chroma * Math.sqrt(a.share));
    const extra: Candidate[] = [];
    for (const c of vivid) {
      if (extra.every((p) => manhattan(p, c) >= 72)) extra.push(c);
      if (base.length + extra.length >= 6) break;
    }

    const picked = [...base, ...extra];
    if (picked.length === 0) return null;
    while (picked.length < 3) {
      const last = picked[picked.length - 1];
      if (last === undefined) break;
      picked.push(last);
    }
    return {
      colors: picked.map((c) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`),
      weights: picked.map((c) => c.share),
    };
  } catch {
    return null;
  }
}

let artPassInFlight = false;
let artPassQueued = false;

export function runArtPass(roots: string[], notify: (result: LibraryResult) => void): void {
  if (artPassInFlight) {
    artPassQueued = true;
    return;
  }
  artPassInFlight = true;
  void (async () => {
    do {
      artPassQueued = false;
      await artPassCycle(roots, notify);
    } while (artPassQueued);
    artPassInFlight = false;
  })();
}

async function artPassCycle(roots: string[], notify: (result: LibraryResult) => void): Promise<void> {
  const index = loadIndex();
  if (index === null || index.tracks.length === 0) {
    savePalettes();
    return;
  }
  const store = paletteStore();
  const seen = new Set<string>();
  const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  for (const track of index.tracks) {
    const artFile = track.artFile;
    if (artFile === null || seen.has(artFile)) continue;
    seen.add(artFile);
    await yieldLoop();
    let mtimeMs: number;
    let size: number;
    try {
      const st = statSync(artFile);
      mtimeMs = st.mtimeMs;
      size = st.size;
    } catch {
      continue;
    }
    if (paletteForStore(artFile, { mtimeMs, size }) !== null && existsSync(thumbPathOf(artFile))) continue;
    let small: NativeImage | null = null;
    const thumbPath = thumbPathOf(artFile);
    if (!existsSync(thumbPath)) small = makeThumb(artFile, thumbPath);
    if (paletteForStore(artFile, { mtimeMs, size }) !== null) continue;
    if (small === null) small = nativeImage.createFromPath(existsSync(thumbPath) ? thumbPath : artFile);
    if (small.isEmpty()) continue;
    const extracted = paletteFromImage(small);
    if (extracted !== null) {
      store.set(artFile, { m: mtimeMs, s: size, c: extracted.colors, w: extracted.weights });
      palettesDirty = true;
    }
  }
  const disk = loadIndex();
  if (disk === null) {
    savePalettes();
    return;
  }
  let recordsChanged = false;
  for (const t of disk.tracks) {
    if (t.artFile === null || t.palette !== null) continue;
    const hit = store.get(t.artFile);
    if (hit === undefined) continue;
    let st;
    try {
      st = statSync(t.artFile);
    } catch {
      continue;
    }
    if (hit.m !== st.mtimeMs || hit.s !== st.size) continue;
    t.palette = hit.c;
    t.paletteWeights = hit.w;
    recordsChanged = true;
  }
  if (recordsChanged) saveIndex(disk);
  savePalettes();
  if (recordsChanged) notify(resultOf(disk, roots));
}

interface TrackFileBase {
  id: string;
  absPath: string;
  relPath: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
}

async function baseFields(fullPath: string, root: string): Promise<TrackFileBase> {
  let size = 0;
  let mtimeMs = 0;
  try {
    const st = await fs.stat(fullPath);
    size = st.size;
    mtimeMs = st.mtimeMs;
  } catch {
    size = 0;
    mtimeMs = 0;
  }
  return {
    id: fnv1a(fullPath),
    absPath: fullPath,
    relPath: relative(root, fullPath).split(sep).join('/'),
    fileName: basename(fullPath),
    ext: extname(fullPath).toLowerCase().slice(1),
    sizeBytes: size,
    mtimeMs,
  };
}

function thumbPathOf(artFile: string): string {
  const base = basename(artFile);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return join(dirname(artFile), 'thumbs', `${stem}.jpg`);
}

function writeAlbumArt(picture: IPicture, key: string, artDir: string): string | null {
  try {
    const ext = picture.format.toLowerCase().includes('png') ? '.png' : '.jpg';
    const dest = join(artDir, `${fnv1a(key)}${ext}`);
    if (!existsSync(dest)) {
      writeFileSync(dest, Buffer.from(picture.data));
    }
    return dest;
  } catch {
    return null;
  }
}

function makeThumb(sourcePath: string, thumbPath: string): NativeImage | null {
  try {
    const img = nativeImage.createFromPath(sourcePath);
    if (img.isEmpty()) return null;
    const scaled = img.resize({ width: THUMB_WIDTH });
    const bytes = scaled.toJPEG(THUMB_JPEG_QUALITY);
    mkdirSync(dirname(thumbPath), { recursive: true });
    writeFileSync(thumbPath, bytes);
    return scaled;
  } catch {
    return null;
  }
}

function albumKey(common: ICommonTagsResult): string {
  const artist = common.albumartist ?? common.artist ?? '';
  const album = common.album ?? '';
  return `${artist.toLowerCase()}::${album.toLowerCase()}`;
}

function folderFallbackArt(dir: string, cache: Map<string, string | null>): string | null {
  if (cache.has(dir)) return cache.get(dir) ?? null;
  let found: string | null = null;
  for (const name of FALLBACK_ART) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) {
      found = candidate;
      break;
    }
  }
  cache.set(dir, found);
  return found;
}

function clean(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function stripExt(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function basename(p: string): string {
  const norm = p.split(sep);
  return norm[norm.length - 1] ?? p;
}


