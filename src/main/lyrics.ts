import { promises as fs } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { LyricsPayload, LyricsResult } from '../shared/types';

const LRCLIB_GET = 'https://lrclib.net/api/get';
const LRCLIB_SEARCH = 'https://lrclib.net/api/search';
const USER_AGENT = 'Motive/1.0.0 (local desktop player)';
const TIMEOUT_MS = 9000;
const MAX_MEMORY = 400;
const IS_WIN = process.platform === 'win32';

const memory = new Map<string, LyricsResult>();
const inflight = new Map<string, Promise<LyricsResult>>();
const swapMisses = new Set<string>();

function isSyncedSheet(text: string): boolean {
  return /\[\d{1,2}:\d{2}(?:[.,:]\d{1,3})*\]/.test(text);
}

function remember(key: string, result: LyricsResult): void {
  if (memory.has(key)) {
    memory.delete(key);
  } else if (memory.size >= MAX_MEMORY) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, result);
}

export async function resolveLyrics(
  payload: LyricsPayload,
  allowFetch: boolean,
): Promise<LyricsResult> {
  const key = payload.absPath;
  const cached = memory.get(key);
  if (cached !== undefined) {
    memory.delete(key);
    memory.set(key, cached);
    return cached;
  }
  if (!allowFetch) {
    const { result } = await doResolve(payload, false);
    if (result.ok && result.synced) {
      remember(key, result);
    }
    return result;
  }
  const running = inflight.get(key);
  if (running !== undefined) return running;

  const task = (async (): Promise<LyricsResult> => {
    const { result, transient } = await doResolve(payload, allowFetch);
    if (!transient && (allowFetch || result.ok)) {
      remember(key, result);
    }
    return result;
  })();

  inflight.set(key, task);
  void task.catch(() => undefined).finally(() => inflight.delete(key));
  return task;
}

async function doResolve(
  payload: LyricsPayload,
  allowFetch: boolean,
): Promise<{ result: LyricsResult; transient: boolean }> {
  const local = await readLocalSheet(payload.absPath);
  if (local !== null) {
    if (isSyncedSheet(local)) {
      return { result: { ok: true, synced: true, text: local, source: 'file', written: false }, transient: false };
    }
    if (allowFetch && !swapMisses.has(payload.absPath)) {
      const outcome = await fetchFromLrclib(payload);
      if (outcome.fetched !== null && outcome.fetched.syncedText !== null) {
        const written = await writeBeside(payload.absPath, outcome.fetched.syncedText);
        if (!written) swapMisses.add(payload.absPath);
        return {
          result: { ok: true, synced: true, text: outcome.fetched.syncedText, source: 'lrclib', written },
          transient: false,
        };
      }
      if (!outcome.transient) swapMisses.add(payload.absPath);
      return {
        result: { ok: true, synced: false, text: local, source: 'file', written: false },
        transient: outcome.transient,
      };
    }
    return { result: { ok: true, synced: false, text: local, source: 'file', written: false }, transient: false };
  }

  if (!allowFetch) {
    return { result: { ok: false, error: 'No local lyrics sheet.' }, transient: false };
  }

  const outcome = await fetchFromLrclib(payload);
  if (outcome.fetched === null) {
    return {
      result: { ok: false, error: 'lrclib had no matching sheet.' },
      transient: outcome.transient,
    };
  }

  if (outcome.fetched.syncedText !== null) {
    const written = await writeBeside(payload.absPath, outcome.fetched.syncedText);
    return {
      result: { ok: true, synced: true, text: outcome.fetched.syncedText, source: 'lrclib', written },
      transient: false,
    };
  }
  if (outcome.fetched.plainText !== null && outcome.fetched.plainText.trim() !== '') {
    return {
      result: { ok: true, synced: false, text: outcome.fetched.plainText, source: 'lrclib', written: false },
      transient: false,
    };
  }
  return { result: { ok: false, error: 'Match found without lyrics.' }, transient: false };
}

async function readLocalSheet(absPath: string): Promise<string | null> {
  const dir = dirname(absPath);
  const fileName = basename(absPath);
  const rawStem = fileName.slice(0, fileName.length - extname(fileName).length);
  try {
    return await fs.readFile(join(dir, `${rawStem}.lrc`), 'utf8');
  } catch {
    if (IS_WIN) return null;
  }
  try {
    const target = `${rawStem.toLowerCase()}.lrc`;
    const entries = await fs.readdir(dir);
    for (const entry of entries) {
      if (entry.toLowerCase() === target) {
        return await fs.readFile(join(dir, entry), 'utf8');
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface FetchedLyrics {
  syncedText: string | null;
  plainText: string | null;
}

async function fetchFromLrclib(
  payload: LyricsPayload,
): Promise<{ fetched: FetchedLyrics | null; transient: boolean }> {
  const params = new URLSearchParams({
    track_name: payload.title,
    artist_name: payload.artist ?? '',
  });
  if (payload.album !== null) params.set('album_name', payload.album);
  if (payload.durationSec !== null && payload.durationSec > 0) {
    params.set('duration', String(Math.round(payload.durationSec)));
  }

  let transient = false;
  const triedSearch = new Set<string>();

  const getUrl = `${LRCLIB_GET}?${params.toString()}`;
  const getRes = await httpGetJson(getUrl);
  if (!getRes.ok) transient = true;
  const getPicked = getRes.ok && getRes.data !== null ? pickFetched(getRes.data) : null;
  if (getPicked !== null && getPicked.syncedText !== null) {
    return { fetched: getPicked, transient: false };
  }

  const fullSearch = await searchSynced(params, payload.durationSec ?? 0, triedSearch);
  if (!fullSearch.ok) transient = true;
  if (fullSearch.fetched !== null) return { fetched: fullSearch.fetched, transient: false };

  for (const piece of artistPieces(payload.artist)) {
    const pieceParams = new URLSearchParams({ track_name: payload.title, artist_name: piece });
    const pieceSearch = await searchSynced(pieceParams, payload.durationSec ?? 0, triedSearch);
    if (!pieceSearch.ok) transient = true;
    if (pieceSearch.fetched !== null) return { fetched: pieceSearch.fetched, transient: false };
  }

  return { fetched: getPicked, transient: getPicked === null && transient };
}

async function searchSynced(
  params: URLSearchParams,
  wantDuration: number,
  tried: Set<string>,
): Promise<{ ok: boolean; fetched: FetchedLyrics | null }> {
  const url = `${LRCLIB_SEARCH}?${params.toString()}`;
  if (tried.has(url)) return { ok: true, fetched: null };
  tried.add(url);
  const res = await httpGetJson(url);
  if (!res.ok) return { ok: false, fetched: null };
  if (!Array.isArray(res.data) || res.data.length === 0) return { ok: true, fetched: null };
  const ranked = [...res.data].sort((a, b) => rank(b, wantDuration) - rank(a, wantDuration));
  for (const item of ranked) {
    const picked = pickFetched(item);
    if (picked !== null && picked.syncedText !== null) return { ok: true, fetched: picked };
  }
  return { ok: true, fetched: null };
}

function artistPieces(artist: string | null): string[] {
  if (artist === null || artist.trim() === '') return [];
  const seen = new Set<string>();
  const pieces: string[] = [];
  for (const raw of artist.split(/[,;&；/＆、・]|\bfeat\b|\bft\b|\bfeaturing\b/i)) {
    const name = raw.trim();
    if (name.length < 2 || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    pieces.push(name);
    if (pieces.length === 3) break;
  }
  return pieces;
}

function rank(item: unknown, wantDuration: number): number {
  const rec = item as { syncedLyrics?: unknown; duration?: unknown };
  let score = typeof rec.syncedLyrics === 'string' && rec.syncedLyrics !== '' ? 1000 : 0;
  if (typeof rec.duration === 'number' && wantDuration > 0) {
    score -= Math.min(Math.abs(rec.duration - wantDuration), 60);
  }
  return score;
}

function pickFetched(item: unknown): FetchedLyrics | null {
  const rec = item as { syncedLyrics?: unknown; plainLyrics?: unknown };
  const syncedText = typeof rec.syncedLyrics === 'string' && rec.syncedLyrics.trim() !== '' ? rec.syncedLyrics : null;
  const plainText = typeof rec.plainLyrics === 'string' ? rec.plainLyrics : null;
  if (syncedText === null && plainText === null) return null;
  return { syncedText, plainText };
}

async function httpGetJson(url: string): Promise<{ ok: boolean; data: unknown | null }> {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) return { ok: true, data: null };
    if (!response.ok) return { ok: response.status < 500, data: null };
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, data: null };
  }
}

async function writeBeside(absPath: string, sheetText: string): Promise<boolean> {
  try {
    const dir = dirname(absPath);
    const fileName = basename(absPath);
    const stem = fileName.slice(0, fileName.length - extname(fileName).length);
    await fs.writeFile(join(dir, `${stem}.lrc`), sheetText, 'utf8');
    return true;
  } catch {
    return false;
  }
}
