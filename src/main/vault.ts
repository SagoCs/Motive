import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { AUDIO_EXTS } from './library';
import type { VaultIngestProgress } from '../shared/types';

const SIDECAR_EXTS = new Set(['.lrc', '.jpg', '.jpeg', '.png', '.webp']);

export interface IngestResult {
  copied: number;
  skipped: number;
  renamed: number;
  refused: boolean;
}

function isAudio(file: string): boolean {
  return AUDIO_EXTS.has(extname(file).toLowerCase());
}

function isSidecar(file: string): boolean {
  return SIDECAR_EXTS.has(extname(file).toLowerCase());
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

function containsPath(parent: string, child: string): boolean {
  const p = parent.toLowerCase().replace(/[\\/]+$/, '');
  const c = child.toLowerCase().replace(/[\\/]+$/, '');
  return c === p || c.startsWith(p + '\\') || c.startsWith(p + '/');
}

// Copies dropped files/folders into the vault. Folders mirror their structure.
// Two loads: songs copy first, lyrics (and art, uncounted) follow behind.
// Duplicate law: identical size at the target skips; a differing file arrives as
// "name (2).ext". Non-audio, non-sidecar files are ignored.
export function ingestIntoVault(vault: string, dropped: string[], onProgress?: (p: VaultIngestProgress) => void): IngestResult {
  const result: IngestResult = { copied: 0, skipped: 0, renamed: 0, refused: false };
  const files: Array<{ src: string; rel: string; kind: 'song' | 'lrc' | 'art' }> = [];
  for (const path of dropped) {
    if (!existsSync(path)) continue;
    if (containsPath(path, vault)) {
      result.refused = true;
      continue;
    }
    const st = statSync(path);
    if (st.isDirectory()) {
      const inner: string[] = [];
      walk(path, inner);
      const top = basename(path);
      for (const f of inner) {
        if (!isAudio(f) && !isSidecar(f)) continue;
        files.push({ src: f, rel: join(top, relative(path, f)), kind: isAudio(f) ? 'song' : extname(f).toLowerCase() === '.lrc' ? 'lrc' : 'art' });
      }
    } else if (st.isFile() && (isAudio(path) || isSidecar(path))) {
      files.push({ src: path, rel: basename(path), kind: isAudio(path) ? 'song' : extname(path).toLowerCase() === '.lrc' ? 'lrc' : 'art' });
    }
  }
  const songs = files.filter((f) => f.kind === 'song');
  const lrcs = files.filter((f) => f.kind === 'lrc');
  const art = files.filter((f) => f.kind === 'art');
  const progress: VaultIngestProgress = {
    songs: { done: 0, total: songs.length },
    lyrics: { done: 0, total: lrcs.length },
  };
  const copyOne = (f: { src: string; rel: string }): void => {
    const dest = join(vault, f.rel);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      if (existsSync(dest)) {
        const a = statSync(f.src);
        const b = statSync(dest);
        if (a.size === b.size) {
          result.skipped += 1;
        } else {
          const ext = extname(dest);
          const stem = dest.slice(0, dest.length - ext.length);
          let candidate = `${stem} (2)${ext}`;
          for (let n = 2; existsSync(candidate); n++) candidate = `${stem} (${n})${ext}`;
          copyFileSync(f.src, candidate);
          result.renamed += 1;
        }
      } else {
        copyFileSync(f.src, dest);
        result.copied += 1;
      }
    } catch {
      // an unreadable file is skipped, not fatal
    }
  };
  for (const f of songs) {
    copyOne(f);
    progress.songs.done += 1;
    onProgress?.(progress);
  }
  for (const f of lrcs) {
    copyOne(f);
    progress.lyrics.done += 1;
    onProgress?.(progress);
  }
  for (const f of art) copyOne(f);
  return result;
}

export interface MoveOutcome {
  ok: boolean;
  error?: string;
  newVault?: string;
  files?: number;
}

// Copies the whole old vault into the new home (the old folder is left untouched).
export function moveVault(oldVault: string, newHome: string, onProgress?: (done: number, total: number) => void): MoveOutcome {
  if (!existsSync(newHome)) return { ok: false, error: 'This folder does not exist' };
  const newVault = join(newHome, 'Motive');
  if (containsPath(oldVault, newHome)) return { ok: false, error: 'The new folder is inside the old library' };
  if (containsPath(newVault, oldVault)) return { ok: false, error: 'The old library is inside the new folder' };
  if (oldVault.toLowerCase().replace(/[\\/]+$/, '') === newVault.toLowerCase().replace(/[\\/]+$/, '')) {
    return { ok: true, newVault: oldVault, files: 0 };
  }
  const files: string[] = [];
  walk(oldVault, files);
  try {
    mkdirSync(newVault, { recursive: true });
  } catch {
    return { ok: false, error: 'This folder could not be used' };
  }
  let done = 0;
  try {
    for (const src of files) {
      const rel = relative(oldVault, src);
      const dest = join(newVault, rel);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      done += 1;
      onProgress?.(done, files.length);
    }
  } catch {
    return { ok: false, error: 'The copy could not finish - your old folder is untouched' };
  }
  return { ok: true, newVault, files: files.length };
}

export function vaultLooksEmpty(vault: string): boolean {
  if (!existsSync(vault)) return true;
  const files: string[] = [];
  walk(vault, files);
  return !files.some((f) => AUDIO_EXTS.has(extname(f).toLowerCase()));
}
