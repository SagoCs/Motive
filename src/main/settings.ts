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
  let loaded: Partial<Settings> & { musicDir?: string } = {};
  try {
    if (existsSync(settingsPath())) {
      loaded = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<Settings> & {
        musicDir?: string;
      };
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
  const musicDirs = deriveDirs(vaultPath);

  cache = {
    musicDirs,
    vaultPath,
    motionPulse: loaded.motionPulse ?? true,
    motionLantern: loaded.motionLantern ?? true,
    motionRhythm: loaded.motionRhythm ?? true,
    // the boot-read path once dropped a whole family of fields (owner report
    // 2026-10-10: the saved lens never survived a restart); the optionals
    // pass through — absence means the app's default
    hoverPrompts: loaded.hoverPrompts,
    bezelStars: loaded.bezelStars,
    timelineLyrics: loaded.timelineLyrics,
    lyricSize: loaded.lyricSize ?? 'm',
    timelineLyricSize: loaded.timelineLyricSize ?? 'm',
    lyricAlign: loaded.lyricAlign ?? 'left',
    lyricPane: loaded.lyricPane ?? 'right',
    nowPlayingView: loaded.nowPlayingView,
    volume: loaded.volume,
    loopMode: loaded.loopMode,
    shelfLens: loaded.shelfLens,
  };
  return cache;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const clean: Partial<Settings> = { ...patch };
  delete (clean as { musicDirs?: unknown }).musicDirs;
  const merged = { ...current, ...clean };
  cache = { ...merged, musicDirs: deriveDirs(merged.vaultPath) };
  writeFileSync(settingsPath(), JSON.stringify(cache, null, 2));
  return cache;
}
