import { app, nativeImage, shell } from 'electron';
import { fnv1a } from '../shared/fnv1a';
import type { NativeImage } from 'electron';
import { existsSync, readFileSync, writeFileSync, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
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
const HASHED_ART_RE = /^[0-9a-f]{16}\.(jpg|png)$/i;

export interface ScanOutcome {
  result: LibraryResult;
  changed: boolean;
}

const FALLBACK_ART = [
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

let cachedIndex: CachedIndex | null | undefined = undefined;
let cachedIndexPath = '';
let indexVersion = 0;
let indexWrittenVersion = 0;
let indexWriteInFlight: Promise<void> | null = null;

function loadIndex(): CachedIndex | null {
  const path = indexPath();
  if (cachedIndex !== undefined && cachedIndexPath === path) return cachedIndex;
  try {
    if (!existsSync(path)) {
      cachedIndex = null;
      cachedIndexPath = path;
      return null;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as CachedIndex;
    if (parsed.version === INDEX_VERSION) {
      cachedIndex = parsed;
      cachedIndexPath = path;
      return parsed;
    }
    if (parsed.version === INDEX_VERSION - 1 && Array.isArray(parsed.forgotten)) {
      const migrated: CachedIndex = {
        version: INDEX_VERSION,
        roots: parsed.roots ?? [],
        scannedAt: '',
        tracks: [],
        forgotten: parsed.forgotten.map((t) => ({ ...t, mtimeMs: typeof t.mtimeMs === 'number' ? t.mtimeMs : 0 })),
      };
      cachedIndex = migrated;
      cachedIndexPath = path;
      return migrated;
    }
    cachedIndex = null;
    cachedIndexPath = path;
    return null;
  } catch {
    cachedIndex = null;
    cachedIndexPath = path;
    return null;
  }
}

function scheduleIndexWrite(): void {
  if (indexWriteInFlight !== null) return;
  indexWriteInFlight = (async () => {
    while (indexWrittenVersion < indexVersion && cachedIndex !== null && cachedIndex !== undefined) {
      const targetVersion = indexVersion;
      const target = cachedIndexPath || indexPath();
      const payload = JSON.stringify(cachedIndex);
      const tmp = `${target}.tmp`;
      try {
        await fs.writeFile(tmp, payload);
        try {
          await fs.rename(tmp, target);
        } catch {
          await fs.writeFile(target, payload);
          await fs.unlink(tmp).catch(() => undefined);
        }
        if (targetVersion > indexWrittenVersion) indexWrittenVersion = targetVersion;
      } catch {
        return;
      }
    }
  })().finally(() => {
    indexWriteInFlight = null;
    if (indexWrittenVersion < indexVersion) scheduleIndexWrite();
  });
}

export function flushIndex(): void {
  if (indexWrittenVersion >= indexVersion || cachedIndex === null || cachedIndex === undefined) return;
  try {
    writeFileSync(cachedIndexPath || indexPath(), JSON.stringify(cachedIndex));
    indexWrittenVersion = indexVersion;
  } catch {
    return;
  }
}

const isUnderRoot = (path: string, root: string): boolean => {
  const p = path.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '');
  const r = `${root.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')}\\`;
  return p.startsWith(r);
};

const visibleTracks = (tracks: IndexedTrack[], unreachable: string[]): IndexedTrack[] =>
  unreachable.length === 0 ? tracks : tracks.filter((t) => !unreachable.some((r) => isUnderRoot(t.absPath, r)));

let lastUnreachableRoots: string[] = [];

function resultOf(index: CachedIndex, roots: string[], unreachable?: string[]): LibraryResult {
  if (unreachable !== undefined) {
    lastUnreachableRoots = [...unreachable];
  }
  const activeUnreachable =
    unreachable ??
    lastUnreachableRoots.filter((r) => roots.some((root) => root.toLowerCase() === r.toLowerCase()));
  return {
    ok: true,
    roots,
    unreachableRoots: activeUnreachable,
    tracks: visibleTracks(index.tracks, activeUnreachable),
    forgotten: index.forgotten ?? [],
  };
}

export function loadCachedIndex(roots: string[]): LibraryResult | null {
  const index = loadIndex();
  if (index === null) return null;
  const scoped =
    roots.length === 0
      ? []
      : index.tracks.filter((t) => roots.some((r) => isUnderRoot(t.absPath, r)));
  return resultOf({ ...index, tracks: scoped }, roots);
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

export async function deleteTrackFile(absPath: string, roots: string[]): Promise<LibraryResult> {
  const index = loadIndex();
  if (index === null) return { ok: false, roots, error: 'The library is not ready' };
  const key = absPath.toLowerCase();
  const track =
    index.tracks.find((t) => t.absPath.toLowerCase() === key) ??
    (index.forgotten ?? []).find((t) => t.absPath.toLowerCase() === key);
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
  index.forgotten = (index.forgotten ?? []).filter((t) => t.absPath.toLowerCase() !== key);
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

async function pruneForgotten(index: CachedIndex, unreachable: string[] = []): Promise<boolean> {
  if (index.forgotten === undefined || index.forgotten.length === 0) return false;
  const kept: IndexedTrack[] = [];
  let removed = false;
  for (const t of index.forgotten) {
    if (unreachable.some((r) => isUnderRoot(t.absPath, r))) {
      kept.push(t);
      continue;
    }
    const present = await fs.access(t.absPath).then(() => true, () => false);
    if (present) kept.push(t);
    else removed = true;
  }
  if (removed) index.forgotten = kept;
  return removed;
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v.toLowerCase() === (b[i] ?? '').toLowerCase());
}

function resolveCredits(tracks: IndexedTrack[]): boolean {
  const known = new Set<string>();
  for (const t of tracks) {
    if (t.artist !== null && !hasCreditSeparator(t.artist)) known.add(t.artist.toLowerCase());
    const p = t.primaryArtist;
    if (p != null) known.add(p.toLowerCase());
  }
  let changed = false;
  for (const t of tracks) {
    if (t.artist === null || t.primaryArtist == null) continue;
    if (known.has(t.primaryArtist.toLowerCase())) continue;
    for (const part of splitCredit(t.artist).slice(1)) {
      if (known.has(part.toLowerCase())) {
        t.primaryArtist = part;
        changed = true;
        break;
      }
    }
  }
  return changed;
}

export async function scanLibraryIncremental(
  ctx: ScanContext,
  newRoots: string[],
): Promise<ScanOutcome> {
  scanAbortRequested = false;
  const reachable: string[] = [];
  const unreachable: string[] = [];
  for (const root of ctx.roots) {
    try {
      await fs.access(root);
      reachable.push(root);
    } catch {
      unreachable.push(root);
    }
  }
  if (reachable.length === 0) {
    return {
      result: { ok: false, roots: ctx.roots, error: 'The folders could not be reached' },
      changed: false,
    };
  }
  const walkRoots = newRoots.filter((r) => reachable.includes(r));

  await fs.mkdir(ctx.artDir, { recursive: true });

  const index = loadIndex();
  const blocked = forgottenPaths(index);
  const baseTracks = (index?.tracks ?? []).filter((t) =>
    ctx.roots.some((r) => isUnderRoot(t.absPath, r)),
  );
  const fallbackCache = new Map<string, string | null>();
  const files: Array<{ path: string; root: string; lrc: boolean }> = [];
  for (const root of walkRoots) {
    await collectAudioFiles(root, root, 0, files, fallbackCache);
  }

  const existing = new Set(baseTracks.map((t) => `${t.absPath.toLowerCase()}|${t.sizeBytes}`));
  const writtenArt = new Set<string>();
  const fresh: IndexedTrack[] = [];
  let cursor = 0;
  let done = 0;
  const total = files.length;
  const lyricsTotal = files.reduce((n, f) => n + (f.lrc ? 1 : 0), 0);
  let lyricsDone = 0;
  let lastReportAt = 0;
  const report = (force = false): void => {
    if (ctx.onProgress === undefined) return;
    const now = Date.now();
    if (!force && now - lastReportAt < 60) return;
    lastReportAt = now;
    ctx.onProgress(done, total, lyricsDone, lyricsTotal);
  };
  report(true);

  const worker = async (): Promise<void> => {
    while (cursor < files.length) {
      if (scanAbortRequested) return;
      const file = files[cursor];
      cursor += 1;
      if (file === undefined) break;
      if (blocked.has(file.path.toLowerCase())) {
        done += 1;
        if (file.lrc) lyricsDone += 1;
        report();
        continue;
      }
      const track = await indexFile(file.path, file.root, ctx, fallbackCache, writtenArt);
      done += 1;
      if (file.lrc) lyricsDone += 1;
      const key = `${track.absPath.toLowerCase()}|${track.sizeBytes}`;
      if (!existing.has(key)) {
        existing.add(key);
        fresh.push(track);
      }
      report();
    }
  };

  if (total > 0) {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
  }
  if (scanAbortRequested) {
    return { result: { ok: false, roots: ctx.roots, error: 'canceled' }, changed: false };
  }
  report(true);

  const combined = [...baseTracks, ...fresh];
  resolveCredits(combined);
  combined.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const saved: CachedIndex = {
    version: INDEX_VERSION,
    roots: ctx.roots,
    scannedAt: new Date().toISOString(),
    tracks: combined,
    forgotten: index?.forgotten ?? [],
  };
  await pruneForgotten(saved, unreachable);
  await dedupeArtFiles(saved.tracks, ctx.artDir);
  if (saved.forgotten !== undefined) await dedupeArtFiles(saved.forgotten, ctx.artDir);
  saveIndex(saved);
  await savePalettesAsync();
  return { result: resultOf(saved, ctx.roots, unreachable), changed: true };
}

function saveIndex(index: CachedIndex): void {
  cachedIndex = index;
  cachedIndexPath = indexPath();
  indexVersion += 1;
  scheduleIndexWrite();
}

let scanAbortRequested = false;

export function requestScanCancel(): void {
  scanAbortRequested = true;
}

export function isScanCanceled(): boolean {
  return scanAbortRequested;
}

export async function scanLibrary(ctx: ScanContext): Promise<ScanOutcome> {
  scanAbortRequested = false;
  const prevUnreachable = [...lastUnreachableRoots];
  if (ctx.roots.length === 0) {
    const existing = loadIndex();
    const empty: CachedIndex = {
      version: INDEX_VERSION,
      roots: [],
      scannedAt: new Date().toISOString(),
      tracks: [],
      forgotten: existing?.forgotten ?? [],
    };
    const changed =
      existing === null ||
      existing.roots.length > 0 ||
      existing.tracks.length > 0 ||
      prevUnreachable.length > 0;
    if (changed) saveIndex(empty);
    return { result: resultOf(empty, [], []), changed };
  }
  const reachable: string[] = [];
  const unreachable: string[] = [];
  for (const root of ctx.roots) {
    try {
      await fs.access(root);
      reachable.push(root);
    } catch {
      unreachable.push(root);
    }
  }
  if (reachable.length === 0) {
    return {
      result: { ok: false, roots: ctx.roots, error: 'The folders could not be reached' },
      changed: false,
    };
  }

  await fs.mkdir(ctx.artDir, { recursive: true });

  const index = loadIndex();
  const blocked = forgottenPaths(index);
  const asleep =
    unreachable.length === 0
      ? []
      : (index?.tracks ?? []).filter((t) => unreachable.some((r) => isUnderRoot(t.absPath, r)));
  const fallbackCache = new Map<string, string | null>();
  const files: Array<{ path: string; root: string; lrc: boolean }> = [];
  for (const root of reachable) {
    await collectAudioFiles(root, root, 0, files, fallbackCache);
  }

  const reusable = new Map<string, IndexedTrack>();
  if (index !== null) {
    for (const t of index.tracks) {
      const key = t.absPath.toLowerCase();
      if (!blocked.has(key)) reusable.set(key, t);
    }
  }

  const tracks: IndexedTrack[] = [];
  const writtenArt = new Set<string>();
  const seen = new Set<string>();
  let cursor = 0;
  let freshCount = 0;
  const total = files.length;
  const lyricsTotal = files.reduce((n, f) => n + (f.lrc ? 1 : 0), 0);
  let lyricsDone = 0;
  let lastReportAt = 0;

  const report = (force = false): void => {
    if (ctx.onProgress === undefined) return;
    const now = Date.now();
    if (!force && now - lastReportAt < 60) return;
    lastReportAt = now;
    ctx.onProgress(tracks.length, total, lyricsDone, lyricsTotal);
  };
  if (total === 0) {
    report(true);
    const saved: CachedIndex = {
      version: INDEX_VERSION,
      roots: ctx.roots,
      scannedAt: new Date().toISOString(),
      tracks: [...tracks, ...asleep],
      forgotten: index?.forgotten ?? [],
    };
    const forgottenPruned = await pruneForgotten(saved, unreachable);
    const tracksSame =
      index !== null &&
      saved.tracks.length === index.tracks.length &&
      saved.tracks.every((t, i) => t === index.tracks[i]);
    const changed =
      index === null ||
      !sameRoots(index.roots, ctx.roots) ||
      !sameRoots(prevUnreachable, unreachable) ||
      !tracksSame ||
      forgottenPruned;
    if (changed) saveIndex(saved);
    return { result: resultOf(saved, ctx.roots, unreachable), changed };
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
      if (scanAbortRequested) return;
      const file = files[cursor];
      cursor += 1;
      if (file === undefined) break;
      if (blocked.has(file.path.toLowerCase())) {
        if (file.lrc) lyricsDone += 1;
        continue;
      }
      const reused = await reuseTrack(file.path);
      const track = reused ?? (await indexFile(file.path, file.root, ctx, fallbackCache, writtenArt));
      if (reused === null) freshCount += 1;
      const dedupeKey = `${track.absPath.toLowerCase()}|${track.sizeBytes}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      tracks.push(track);
      if (file.lrc) lyricsDone += 1;
      if (tracks.length === total) report(true);
      else report();
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
  if (scanAbortRequested) {
    return { result: { ok: false, roots: ctx.roots, error: 'canceled' }, changed: false };
  }
  report(true);

  const creditsChanged = resolveCredits(tracks);

  tracks.sort((a, b) => a.relPath.localeCompare(b.relPath));
  const saved: CachedIndex = {
    version: INDEX_VERSION,
    roots: ctx.roots,
    scannedAt: new Date().toISOString(),
    tracks: [...tracks, ...asleep],
    forgotten: index?.forgotten ?? [],
  };
  const forgottenPruned = await pruneForgotten(saved, unreachable);
  const tracksArtChanged = await dedupeArtFiles(saved.tracks, ctx.artDir);
  const forgottenArtChanged =
    saved.forgotten !== undefined ? await dedupeArtFiles(saved.forgotten, ctx.artDir) : false;
  const tracksSame =
    index !== null &&
    freshCount === 0 &&
    !creditsChanged &&
    saved.tracks.length === index.tracks.length &&
    saved.tracks.every((t, i) => t === index.tracks[i]);
  const changed =
    index === null ||
    !sameRoots(index.roots, ctx.roots) ||
    !sameRoots(prevUnreachable, unreachable) ||
    !tracksSame ||
    forgottenPruned ||
    tracksArtChanged ||
    forgottenArtChanged;
  if (changed) saveIndex(saved);
  await savePalettesAsync();
  return { result: resultOf(saved, ctx.roots, unreachable), changed };
}

async function collectAudioFiles(
  dir: string,
  root: string,
  depth: number,
  out: Array<{ path: string; root: string; lrc: boolean }>,
  fallbackCache: Map<string, string | null>,
): Promise<void> {
  if (scanAbortRequested) return;
  if (depth > MAX_DEPTH || out.length >= 20000) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  if (!fallbackCache.has(dir)) {
    const filesByLower = new Map<string, string>();
    for (const e of entries) {
      if (e.isFile()) filesByLower.set(e.name.toLowerCase(), e.name);
    }
    let fallback: string | null = null;
    for (const name of FALLBACK_ART) {
      const hit = filesByLower.get(name);
      if (hit !== undefined) {
        fallback = join(dir, hit);
        break;
      }
    }
    fallbackCache.set(dir, fallback);
  }
  const lrcStems = new Set(
    entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.lrc'))
      .map((e) => e.name.slice(0, -4).toLowerCase()),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.')) await collectAudioFiles(full, root, depth + 1, out, fallbackCache);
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
  writtenArt: Set<string>,
): Promise<IndexedTrack> {
  const base = await baseFields(fullPath, root);
  try {
    const meta = await parseFile(fullPath, { duration: true });
    const common: ICommonTagsResult = meta.common;
    const picture = common.picture !== undefined && common.picture.length > 0 ? common.picture[0] : undefined;

    let artFile: string | null = null;
    if (picture) {
      artFile = await writeAlbumArt(picture, ctx.artDir, writtenArt);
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

const PALETTE_STORE_VERSION = 2;

let palettes: Map<string, PaletteEntry> | null = null;
let palettesDirty = false;

function paletteStore(): Map<string, PaletteEntry> {
  if (palettes === null) {
    palettes = new Map();
    try {
      const parsed = JSON.parse(readFileSync(paletteStorePath(), 'utf8')) as {
        version?: number;
        entries?: Record<string, PaletteEntry>;
      };
      if (parsed.version === PALETTE_STORE_VERSION && parsed.entries !== null && typeof parsed.entries === 'object') {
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

async function savePalettesAsync(): Promise<void> {
  if (!palettesDirty || palettes === null) return;
  for (const artPath of [...palettes.keys()]) {
    const present = await fs.access(artPath).then(() => true, () => false);
    if (!present) palettes.delete(artPath);
  }
  const entries: Record<string, PaletteEntry> = {};
  for (const [artPath, entry] of palettes) entries[artPath] = entry;
  try {
    await fs.writeFile(paletteStorePath(), JSON.stringify({ version: PALETTE_STORE_VERSION, entries }));
    palettesDirty = false;
  } catch {
    return;
  }
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) { r1 = c; g1 = x; }
  else if (hp < 2) { r1 = x; g1 = c; }
  else if (hp < 3) { g1 = c; b1 = x; }
  else if (hp < 4) { g1 = x; b1 = c; }
  else if (hp < 5) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  const m = l - c / 2;
  const toByte = (v: number): string => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, '0');
  return `#${toByte(r1)}${toByte(g1)}${toByte(b1)}`;
}

function paletteFromImage(small: NativeImage): { colors: string[]; weights: number[] } | null {
  try {
    const tiny = small.resize({ width: 50, height: 50 });
    const buf = tiny.toBitmap();
    const len = buf.length - (buf.length % 4);
    const total = len / 4;
    if (total === 0) return null;

    interface HueBucket {
      count: number;
      sumCos: number;
      sumSin: number;
      sumS: number;
      sumL: number;
    }

    const collectBuckets = (minS: number, minL: number, maxL: number): HueBucket[] => {
      const buckets: HueBucket[] = Array.from({ length: 24 }, () => ({
        count: 0,
        sumCos: 0,
        sumSin: 0,
        sumS: 0,
        sumL: 0,
      }));
      for (let i = 0; i < len; i += 4) {
        const b = buf[i];
        const g = buf[i + 1];
        const r = buf[i + 2];
        if (r === undefined || g === undefined || b === undefined) continue;
        const rn = r / 255;
        const gn = g / 255;
        const bn = b / 255;
        const mx = Math.max(rn, gn, bn);
        const mn = Math.min(rn, gn, bn);
        const l = (mx + mn) / 2;
        if (l < minL || l > maxL) continue;
        const d = mx - mn;
        if (d === 0) continue;
        const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        if (s < minS) continue;
        let h = 0;
        if (mx === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
        else if (mx === gn) h = ((bn - rn) / d + 2) * 60;
        else h = ((rn - gn) / d + 4) * 60;
        const idx = Math.floor(((h % 360) + 360) % 360 / 15) % 24;
        const bucket = buckets[idx];
        if (bucket === undefined) continue;
        const rad = (h * Math.PI) / 180;
        bucket.count += 1;
        bucket.sumCos += Math.cos(rad);
        bucket.sumSin += Math.sin(rad);
        bucket.sumS += s;
        bucket.sumL += l;
      }
      return buckets.filter((b) => b.count > 0);
    };

    let active = collectBuckets(0.25, 0.12, 0.90);
    if (active.length === 0) active = collectBuckets(0.12, 0.08, 0.94);

    if (active.length === 0) {
      let sumL = 0;
      for (let i = 0; i < len; i += 4) {
        const b = buf[i] ?? 0;
        const g = buf[i + 1] ?? 0;
        const r = buf[i + 2] ?? 0;
        sumL += (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
      }
      const avgL = Math.max(0.18, Math.min(0.82, sumL / total));
      const hex = hslToHex(0, 0, avgL);
      return { colors: [hex, hex, hex], weights: [1, 0, 0] };
    }

    interface ScoredHue {
      h: number;
      s: number;
      l: number;
      score: number;
      hex: string;
    }

    const scored: ScoredHue[] = active
      .map((b) => {
        const avgS = b.sumS / b.count;
        const avgL = b.sumL / b.count;
        const h = ((Math.atan2(b.sumSin, b.sumCos) * 180) / Math.PI + 360) % 360;
        const score = b.count * Math.pow(avgS, 1.5);
        return { h, s: avgS, l: avgL, score, hex: hslToHex(h, avgS, avgL) };
      })
      .sort((a, c) => c.score - a.score);

    const picked: ScoredHue[] = [];
    const totalScore = scored.reduce((acc, item) => acc + item.score, 0) || 1;

    for (const item of scored) {
      if (picked.every((p) => hueDist(p.h, item.h) >= 50)) picked.push(item);
      if (picked.length >= 6) break;
    }
    if (picked.length < 3) {
      for (const item of scored) {
        if (picked.includes(item)) continue;
        if (picked.every((p) => hueDist(p.h, item.h) >= 24)) picked.push(item);
        if (picked.length >= 3) break;
      }
    }
    if (picked.length === 0) return null;
    while (picked.length < 3) {
      const last = picked[picked.length - 1];
      if (last === undefined) break;
      picked.push(last);
    }
    return {
      colors: picked.map((c) => c.hex),
      weights: picked.map((c) => Math.round((c.score / totalScore) * 10000) / 10000),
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
    await savePalettesAsync();
    return;
  }
  const store = paletteStore();
  const seen = new Set<string>();
  const artStats = new Map<string, { mtimeMs: number; size: number }>();
  const madeThumbDirs = new Set<string>();
  const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  for (const track of index.tracks) {
    const artFile = track.artFile;
    if (artFile === null || seen.has(artFile)) continue;
    seen.add(artFile);
    let mtimeMs: number;
    let size: number;
    try {
      const st = await fs.stat(artFile);
      mtimeMs = st.mtimeMs;
      size = st.size;
    } catch {
      continue;
    }
    artStats.set(artFile, { mtimeMs, size });
    const thumbPath = thumbPathOf(artFile);
    const hasPalette = paletteForStore(artFile, { mtimeMs, size }) !== null;
    const hasThumb = await fs.access(thumbPath).then(() => true, () => false);
    if (hasPalette && hasThumb) continue;
    await yieldLoop();
    let small: NativeImage | null = null;
    if (!hasThumb) small = await makeThumbAsync(artFile, thumbPath, madeThumbDirs);
    if (hasPalette) continue;
    if (small === null) {
      const readPath = hasThumb ? thumbPath : artFile;
      const bytes = await fs.readFile(readPath).catch(() => null);
      if (bytes !== null) small = nativeImage.createFromBuffer(bytes);
    }
    if (small === null || small.isEmpty()) continue;
    const extracted = paletteFromImage(small);
    if (extracted !== null) {
      store.set(artFile, { m: mtimeMs, s: size, c: extracted.colors, w: extracted.weights });
      palettesDirty = true;
    }
  }
  const disk = loadIndex();
  if (disk === null) {
    await savePalettesAsync();
    return;
  }
  const samePalette = (a: readonly string[] | null, b: readonly string[]): boolean =>
    a !== null && a.length === b.length && a.every((v, i) => v === b[i]);

  let recordsChanged = false;
  for (const t of disk.tracks) {
    if (t.artFile === null) continue;
    const hit = store.get(t.artFile);
    if (hit === undefined) continue;
    if (samePalette(t.palette, hit.c)) continue;
    let st = artStats.get(t.artFile);
    if (st === undefined) {
      const stat = await fs.stat(t.artFile).catch(() => null);
      if (stat === null) continue;
      st = { mtimeMs: stat.mtimeMs, size: stat.size };
      artStats.set(t.artFile, st);
    }
    if (hit.m !== st.mtimeMs || hit.s !== st.size) continue;
    t.palette = hit.c;
    t.paletteWeights = hit.w;
    recordsChanged = true;
  }
  if (recordsChanged) saveIndex(disk);
  await savePalettesAsync();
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

async function writeAlbumArt(picture: IPicture, artDir: string, writtenArt: Set<string>): Promise<string | null> {
  try {
    const ext = picture.format.toLowerCase().includes('png') ? '.png' : '.jpg';
    const hash = createHash('sha1').update(picture.data).digest('hex').slice(0, 16);
    const dest = join(artDir, `${hash}${ext}`);
    if (writtenArt.has(dest)) return dest;
    writtenArt.add(dest);
    const exists = await fs.access(dest).then(() => true, () => false);
    if (!exists) {
      await fs.writeFile(dest, picture.data);
    }
    return dest;
  } catch {
    return null;
  }
}

async function dedupeArtFiles(tracks: IndexedTrack[], artDir: string): Promise<boolean> {
  const prefix = `${artDir.toLowerCase()}${sep}`;
  const canonicalByPath = new Map<string, string>();
  const pathByHash = new Map<string, string>();
  let changed = false;
  for (const t of tracks) {
    if (t.artFile === null) continue;
    const prev = canonicalByPath.get(t.artFile);
    if (prev !== undefined) {
      if (t.artFile !== prev) {
        t.artFile = prev;
        changed = true;
      }
      continue;
    }
    if (!t.artFile.toLowerCase().startsWith(prefix)) {
      canonicalByPath.set(t.artFile, t.artFile);
      continue;
    }
    const rel = t.artFile.slice(prefix.length);
    if (!rel.includes(sep) && !rel.includes('/') && HASHED_ART_RE.test(rel)) {
      const key = rel.toLowerCase();
      const existing = pathByHash.get(key);
      const canonical = existing ?? t.artFile;
      if (existing === undefined) pathByHash.set(key, canonical);
      canonicalByPath.set(t.artFile, canonical);
      if (t.artFile !== canonical) {
        t.artFile = canonical;
        changed = true;
      }
      continue;
    }
    try {
      const data = await fs.readFile(t.artFile);
      const hash = createHash('sha1').update(data).digest('hex').slice(0, 16);
      const ext = extname(t.artFile) || '.jpg';
      const key = `${hash}${ext}`.toLowerCase();
      let canonical = pathByHash.get(key);
      if (canonical === undefined) {
        const hashedPath = join(artDir, `${hash}${ext}`);
        const hashedExists = await fs.access(hashedPath).then(() => true, () => false);
        canonical = hashedExists ? hashedPath : t.artFile;
        pathByHash.set(key, canonical);
      }
      canonicalByPath.set(t.artFile, canonical);
      if (t.artFile !== canonical) {
        t.artFile = canonical;
        changed = true;
      }
    } catch {
      canonicalByPath.set(t.artFile, t.artFile);
    }
  }
  return changed;
}

async function makeThumbAsync(
  sourcePath: string,
  thumbPath: string,
  madeThumbDirs: Set<string>,
): Promise<NativeImage | null> {
  try {
    const raw = await fs.readFile(sourcePath);
    const img = nativeImage.createFromBuffer(raw);
    if (img.isEmpty()) return null;
    const scaled = img.resize({ width: THUMB_WIDTH });
    const bytes = scaled.toJPEG(THUMB_JPEG_QUALITY);
    const dir = dirname(thumbPath);
    if (!madeThumbDirs.has(dir)) {
      await fs.mkdir(dir, { recursive: true });
      madeThumbDirs.add(dir);
    }
    await fs.writeFile(thumbPath, bytes);
    return scaled;
  } catch {
    return null;
  }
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


