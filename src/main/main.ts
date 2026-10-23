import { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell } from 'electron';
import { join } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { getSettings, saveSettings } from './settings';
import { scanLibrary, scanLibraryIncremental, loadCachedIndex, artCacheDir, runArtPass, forgetTrack, restoreTrack, deleteTrackFile, forgetArtist, restoreArtist, deleteArtistFiles } from './library';
import { resolveLyrics } from './lyrics';
import { kvGet, kvSet, flushKv } from './storage';
import { registerMediaScheme, attachMediaHandler } from './media';
import { ingestIntoVault, moveVault, type IngestResult } from './vault';
import { remapForgottenPaths } from './library';
import type { ArchiveAddResult, LibraryResult, LyricsPayload, LyricsResult, Settings, VaultChooseResult, VaultMoveResult } from '../shared/types';

registerMediaScheme();
Menu.setApplicationMenu(null);
app.on('before-quit', () => flushKv());

let mainWindow: BrowserWindow | null = null;

const userDirArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
if (userDirArg !== undefined) {
  app.setPath('userData', userDirArg.slice('--user-data-dir='.length));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  void app.whenReady().then(() => {
    attachMediaHandler(() => [...getSettings().musicDirs, artCacheDir()]);
    createWindow();
    registerIpc();
    setTimeout(() => {
      bootScanFired = true;
      scheduleScan();
    }, 8000);
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

interface SavedWindowState {
  bounds?: { x: number; y: number; width: number; height: number };
  maximized?: boolean;
  fullscreen?: boolean;
}

function loadWindowState(): SavedWindowState | null {
  try {
    const raw = kvGet('windowState:v1') as SavedWindowState | null;
    if (raw === null || typeof raw !== 'object' || raw.bounds === undefined) return null;
    const b = raw.bounds;
    if (![b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n))) return null;
    const display = screen.getDisplayMatching(b);
    const intersects =
      b.x < display.bounds.x + display.bounds.width &&
      b.x + b.width > display.bounds.x &&
      b.y < display.bounds.y + display.bounds.height &&
      b.y + b.height > display.bounds.y;
    if (!intersects) return null;
    const work = display.workArea;
    const width = Math.min(b.width, work.width);
    const height = Math.min(b.height, work.height);
    const x = Math.max(work.x, Math.min(b.x, work.x + work.width - width));
    const y = Math.max(work.y, Math.min(b.y, work.y + work.height - height));
    return { bounds: { x, y, width, height }, maximized: raw.maximized === true, fullscreen: raw.fullscreen === true };
  } catch {
    return null;
  }
}

// the window's intended state — what the app DECIDED, not what the OS
// reports mid-transition. Announcing the live flag sent yesterday's truth:
// every toggle left the drag strip one press behind (owner report 2026-10-22).
let intendedFullscreen = false;
// the windowed size, kept fresh — leaving fullscreen on a frameless window
// sometimes stays at the fullscreen SIZE until the window is nudged, so the
// app re-asserts this itself instead of waiting for a drag
let windowedBounds: { x: number; y: number; width: number; height: number } | null = null;

function createWindow(): void {
  const saved = loadWindowState();
  const win = new BrowserWindow({
    width: saved?.bounds?.width ?? 1280,
    height: saved?.bounds?.height ?? 800,
    x: saved?.bounds?.x,
    y: saved?.bounds?.y,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#05070f',
    icon: join(__dirname, 'icon.ico'),
    title: 'Motive',
    show: false,
    frame: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  mainWindow = win;
  windowedBounds = win.getBounds();
  // the app remembers fullscreen: closed fullscreen, opened fullscreen. Old
  // saves' maximized flag maps to fullscreen too — "they wanted big" — for
  // the framed OS-maximize middle ground is deleted by ruling (owner
  // 2026-10-22): windowed and fullscreen are the app's only two states.
  if (process.env.MOTIVE_HIDDEN !== '1' && (saved?.fullscreen === true || saved?.maximized === true)) {
    intendedFullscreen = true;
    win.setFullScreen(true);
  }
  win.on('close', () => {
    kvSet('windowState:v1', { bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
  });
  win.once('ready-to-show', () => {
    if (process.env.MOTIVE_HIDDEN !== '1') win.show();
    announceWindowState();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  bindDeveloperShortcuts(win);
  bindWindowControls();
  bindFocusRescan(win);
  const announceWindowState = (): void => {
    win.webContents.send('window:state', intendedFullscreen);
  };
  win.on('maximize', announceWindowState);
  win.on('unmaximize', announceWindowState);
  win.on('enter-full-screen', announceWindowState);
  win.on('leave-full-screen', announceWindowState);
  win.on('resize', () => {
    // a maximized or fullscreen size is a temporary state, never "your
    // windowed size" — the memory only records what windowed really was
    if (!win.isFullScreen() && !win.isMaximized()) windowedBounds = win.getBounds();
  });
  void win.loadFile(join(__dirname, 'index.html'));
}

function bindWindowControls(): void {
  ipcMain.on('window:minimize', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.minimize();
  });
  ipcMain.on('window:maximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win === null) return;
    // the big-window button toggles REAL fullscreen — the framed OS-maximize
    // middle ground is deleted; windowed and fullscreen are the only states
    intendedFullscreen = !intendedFullscreen;
    if (intendedFullscreen) {
      const b = win.getBounds();
      if (b.width > 200 && b.height > 150) windowedBounds = b;
      win.setFullScreen(true);
    } else {
      win.setFullScreen(false);
      // Windows sometimes leaves the window at the fullscreen SIZE until the
      // window is nudged — re-assert the windowed size once the transition
      // settles, so windowed is windowed the instant you leave fullscreen
      if (windowedBounds !== null) {
        const b = windowedBounds;
        setTimeout(() => {
          const w = BrowserWindow.fromWebContents(e.sender);
          if (w !== null && !w.isFullScreen()) w.setBounds(b);
        }, 220);
      }
    }
  });
  ipcMain.on('window:close', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
  });
}

let scanDone: Promise<unknown> = Promise.resolve();
let scanInFlight = false;
let rescanQueued = false;
let lastScanAt = Date.now();
let bootScanFired = false;
const FOCUS_SCAN_COOLDOWN_MS = 2000;

function scheduleScan(onlyRoots: string[] | null = null): void {
  const win = mainWindow;
  if (!win) return;
  if (scanInFlight) {
    rescanQueued = true;
    return;
  }
  scanInFlight = true;
  lastScanAt = Date.now();
  const settings = getSettings();
  const scanStarted = Date.now();
  console.log(onlyRoots === null ? '[boot] scan started' : '[boot] incremental scan started');
  const onProgress = (done: number, total: number, lyricsDone: number, lyricsTotal: number): void => {
    if (!win.isDestroyed()) win.webContents.send('library:progress', { done, total, lyricsDone, lyricsTotal });
  };
  const cached = loadCachedIndex(settings.musicDirs);
  const cachedTracks = cached !== null && cached.ok ? cached.tracks : [];
  const run = onlyRoots === null
    ? scanLibrary({
        roots: settings.musicDirs,
        artDir: artCacheDir(),
        onProgress,
      })
    : scanLibraryIncremental(
        { roots: settings.musicDirs, artDir: artCacheDir(), onProgress },
        onlyRoots,
        cachedTracks,
      );
  scanDone = run
    .then((result) => {
      console.log(`[boot] scan done ${Date.now() - scanStarted}ms`);
      if (!win.isDestroyed()) win.webContents.send('library:indexed', result);
      runArtPass(result.roots, (r) => {
        if (!win.isDestroyed()) win.webContents.send('library:indexed', r);
      });
    })
    .catch((err) => {
      if (!win.isDestroyed()) {
        win.webContents.send('library:indexed', {
          ok: false,
          roots: settings.musicDirs,
          error: String(err),
        } satisfies LibraryResult);
      }
    })
    .finally(() => {
      scanInFlight = false;
      if (rescanQueued) {
        rescanQueued = false;
        scheduleScan(null);
      }
    });
}

function bindFocusRescan(win: BrowserWindow): void {
  win.on('focus', () => {
    if (!bootScanFired) return;
    if (scanInFlight) return;
    if (Date.now() - lastScanAt < FOCUS_SCAN_COOLDOWN_MS) return;
    console.log('[scan] started (focus)');
    scheduleScan();
  });
}

function bindDeveloperShortcuts(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (input.key === 'F12' || (input.control && input.shift && key === 'i')) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    } else if (input.key === 'F5' || (input.control && key === 'r')) {
      win.webContents.reload();
      event.preventDefault();
    }
  });
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>): Settings => {
    const allowed: Partial<Settings> = {};
    const keys: Array<keyof Settings> = [
      'motionPulse',
      'motionLantern',
      'motionRhythm',
      'hoverPrompts',
      'bezelStars',
      'lyricSize',
      'timelineLyricSize',
      'timelineLyrics',
      'lyricAlign',
      'lyricPane',
      'nowPlayingView',
      'volume',
      'loopMode',
      'shelfLens',
    ];
    for (const key of keys) {
      if (patch[key] !== undefined) (allowed as Record<string, unknown>)[key] = patch[key];
    }
    return saveSettings(allowed);
  });
  ipcMain.handle('vault:choose', async (_e, home?: string): Promise<VaultChooseResult> => {
    let chosen: string | null = null;
    if (typeof home === 'string' && home.trim().length > 1) {
      chosen = home.trim();
    } else {
      const result = await dialog.showOpenDialog({
        title: 'Choose where MOTIVE keeps your music',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return { ok: false, reason: 'canceled' };
      chosen = result.filePaths[0] ?? null;
    }
    if (chosen === null || !existsSync(chosen)) return { ok: false, reason: 'This folder does not exist' };
    const vault = join(chosen, 'Motive');
    try {
      mkdirSync(vault, { recursive: true });
    } catch {
      return { ok: false, reason: 'This folder could not be used' };
    }
    const settings = saveSettings({ vaultPath: vault });
    scheduleScan();
    return { ok: true, vaultPath: vault, settings };
  });
  ipcMain.handle('vault:reveal', async (): Promise<boolean> => {
    const vault = getSettings().vaultPath;
    if (vault === undefined || vault === '' || !existsSync(vault)) return false;
    await shell.openPath(vault);
    return true;
  });
  ipcMain.handle('vault:ingest', (_e, paths: unknown): IngestResult => {
    const vault = getSettings().vaultPath;
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
    if (vault === undefined || vault === '' || !existsSync(vault) || list.length === 0) {
      return { copied: 0, skipped: 0, renamed: 0, refused: list.length === 0 };
    }
    const win = mainWindow;
    const result = ingestIntoVault(vault, list, (p) => {
      if (win !== null && !win.isDestroyed()) win.webContents.send('vault:ingest-progress', p);
    });
    if (result.copied > 0 || result.renamed > 0) scheduleScan();
    return result;
  });
  ipcMain.handle('vault:move', async (_e, home?: string): Promise<VaultMoveResult> => {
    const oldVault = getSettings().vaultPath;
    if (oldVault === undefined || oldVault === '' || !existsSync(oldVault)) {
      return { ok: false, reason: 'There is no library folder to move yet' };
    }
    let chosen: string | null = typeof home === 'string' && home.trim().length > 1 ? home.trim() : null;
    if (chosen === null) {
      const result = await dialog.showOpenDialog({
        title: 'Change where MOTIVE stores music',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return { ok: false, reason: 'canceled' };
      chosen = result.filePaths[0] ?? null;
    }
    if (chosen === null || !existsSync(chosen)) return { ok: false, reason: 'This folder does not exist' };
    const win = mainWindow;
    const outcome = moveVault(oldVault, chosen, (done, total) => {
      if (win !== null && !win.isDestroyed()) win.webContents.send('vault:move-progress', { done, total });
    });
    if (!outcome.ok || outcome.newVault === undefined) {
      return { ok: false, reason: outcome.error ?? 'The move could not finish' };
    }
    remapForgottenPaths(oldVault, outcome.newVault, [outcome.newVault]);
    saveSettings({ vaultPath: outcome.newVault });
    scheduleScan();
    return { ok: true, oldVault, newVault: outcome.newVault };
  });
  ipcMain.handle('archives:add', async (_e, picked?: string[]): Promise<ArchiveAddResult> => {
    const requested = Array.isArray(picked) ? picked.filter((p): p is string => typeof p === 'string') : undefined;
    const currentDirs = getSettings().musicDirs;
    let chosen = requested;
    if (chosen === undefined) {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory', 'multiSelections'],
        ...(currentDirs[0] === undefined ? {} : { defaultPath: currentDirs[0] }),
      });
      if (result.canceled) return { ok: true, added: [], settings: getSettings() };
      chosen = result.filePaths;
    }
    if (chosen !== undefined && chosen.length === 0) return { ok: false, reason: 'No folder to add' };
    const fold = (p: string): string => p.toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
    const existing = currentDirs.map(fold);
    const added: string[] = [];
    let reason: string | null = null;
    for (const dir of chosen) {
      const n = fold(dir);
      if (!existsSync(dir)) {
        reason = 'This folder does not exist';
        break;
      }
      if (existing.includes(n)) {
        reason = 'Already in your libraries';
        break;
      }
      if (existing.some((r) => n.startsWith(`${r}\\`))) {
        reason = 'This folder is already inside your library';
        break;
      }
      if (existing.some((r) => r.startsWith(`${n}\\`))) {
        reason = 'This folder already contains one of your libraries';
        break;
      }
      existing.push(n);
      added.push(dir);
    }
    if (reason !== null) return { ok: false, reason };
    if (added.length === 0) return { ok: true, added: [], settings: getSettings() };
    const settings = saveSettings({ musicDirs: [...currentDirs, ...added] });
    scheduleScan(added);
    return { ok: true, added, settings };
  });
  ipcMain.handle('archives:remove', (_e, dir: string): Settings => {
    const remaining = getSettings().musicDirs.filter((d) => d.toLowerCase() !== dir.toLowerCase());
    const settings = saveSettings({ musicDirs: remaining });
    scheduleScan();
    return settings;
  });
  ipcMain.handle('library:forget', async (_e, absPath: string): Promise<LibraryResult> => {
    await scanDone;
    const result = forgetTrack(String(absPath), getSettings().musicDirs);
    if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library:indexed', result);
    }
    return result;
  });
  ipcMain.handle('library:restore', async (_e, absPath: string): Promise<LibraryResult> => {
    await scanDone;
    const result = restoreTrack(String(absPath), getSettings().musicDirs);
    if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library:indexed', result);
    }
    return result;
  });
  ipcMain.handle('library:delete', async (_e, absPath: string): Promise<LibraryResult> => {
    await scanDone;
    const result = await deleteTrackFile(String(absPath), getSettings().musicDirs);
    if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library:indexed', result);
    }
    return result;
  });
  ipcMain.handle('library:forget-artist', async (_e, name: string): Promise<LibraryResult> => {
    await scanDone;
    const result = forgetArtist(String(name), getSettings().musicDirs);
    if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library:indexed', result);
    }
    return result;
  });
  ipcMain.handle('library:restore-artist', async (_e, name: string): Promise<LibraryResult> => {
    await scanDone;
    const result = restoreArtist(String(name), getSettings().musicDirs);
    if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library:indexed', result);
    }
    return result;
  });
  ipcMain.handle(
    'library:delete-artist',
    async (_e, payload: { name: string; scope: 'all' | 'forgotten' }): Promise<LibraryResult> => {
      await scanDone;
      const name = typeof payload?.name === 'string' ? payload.name : String(payload?.name);
      const scope = payload?.scope === 'forgotten' ? 'forgotten' : 'all';
      const result = await deleteArtistFiles(name, scope, getSettings().musicDirs);
      if (result.ok && mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('library:indexed', result);
      }
      return result;
    },
  );
  ipcMain.handle('library:list', async (): Promise<LibraryResult> => {
    const started = Date.now();
    const roots = getSettings().musicDirs;
    const result = loadCachedIndex(roots) ?? { ok: true, roots, tracks: [], forgotten: [] };
    console.log(`[boot] library:list ${Date.now() - started}ms`);
    const win = mainWindow;
    if (win !== null) {
      runArtPass(roots, (r) => {
        if (!win.isDestroyed()) win.webContents.send('library:indexed', r);
      });
    }
    return result;
  });
  ipcMain.handle('lyrics:get', async (_e, payload: LyricsPayload): Promise<LyricsResult> => {
    return resolveLyrics(payload, true);
  });
  ipcMain.handle('storage:get', (_e, key: string) => kvGet(key));
  ipcMain.handle('storage:set', (_e, key: string, value: unknown) => {
    kvSet(key, value);
  });
}
