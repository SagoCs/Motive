import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Settings } from '../shared/types';

let cache: Settings | null = null;

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

function deriveDirs(vaultPath: string | undefined): string[] {
  return vaultPath !== undefined && vaultPath.trim().length > 1 ? [vaultPath.trim()] : [];
}

export function getSettings(): Settings {
  if (cache !== null) return cache;
  let loaded: Partial<Settings> = {};
  try {
    if (existsSync(settingsPath())) {
      loaded = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<Settings>;
    }
  } catch {
    loaded = {};
  }

  const envDir = process.env['MOTIVE_MUSIC_DIR'];
  let vaultPath = '';
  if (envDir !== undefined && envDir.trim().length > 1) {
    vaultPath = envDir;
  } else if (typeof loaded.vaultPath === 'string' && loaded.vaultPath.trim().length > 1) {
    vaultPath = loaded.vaultPath.trim();
  }
  const savedDirs = cleanDirs(loaded.musicDirs);
  const musicDirs =
    savedDirs !== undefined && (savedDirs.length > 0 || vaultPath === '')
      ? savedDirs
      : deriveDirs(vaultPath);

  cache = {
    musicDirs,
    vaultPath,
    motionWave: loaded.motionWave ?? true,
    hoverPrompts: loaded.hoverPrompts,
    volume: loaded.volume,
    loopMode: loaded.loopMode,
    shelfLens: loaded.shelfLens,
  };
  return cache;
}

function cleanDirs(list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.filter((d): d is string => typeof d === 'string' && d.trim().length > 1).map((d) => d.trim());
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const nextDirs = patch.musicDirs !== undefined ? (cleanDirs(patch.musicDirs) ?? []) : current.musicDirs;
  cache = { ...current, ...patch, musicDirs: nextDirs };
  try {
    writeFileSync(settingsPath(), JSON.stringify(cache, null, 2));
  } catch {
    return cache;
  }
  return cache;
}
