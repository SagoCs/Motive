import { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell } from 'electron';
import { join } from 'node:path';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getSettings, saveSettings } from './settings';
import { scanLibrary, scanLibraryIncremental, loadCachedIndex, artCacheDir, runArtPass, forgetTrack, restoreTrack, deleteTrackFile, forgetArtist, restoreArtist, deleteArtistFiles, requestScanCancel, isScanCanceled, flushIndex } from './library';
import { resolveLyrics } from './lyrics';
import { kvGet, kvSet, flushKv } from './storage';
import { registerMediaScheme, attachMediaHandler } from './media';
import type { ArchiveAddResult, LibraryResult, LyricsPayload, LyricsResult, Settings, VaultChooseResult } from '../shared/types';

registerMediaScheme();
Menu.setApplicationMenu(null);
app.on('before-quit', () => {
  flushKv();
  flushIndex();
});

let mainWindow: BrowserWindow | null = null;

const userDirArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
if (userDirArg !== undefined) {
  app.setPath('userData', userDirArg.slice('--user-data-dir='.length));
} else {
  migrateLegacyUserData();
}

function remapArtPrefix(value: unknown, oldPrefix: string, newPrefix: string): unknown {
  if (typeof value !== 'string') return value;
  const normVal = value.toLowerCase().replace(/\/+/g, '\\');
  const normOld = oldPrefix.toLowerCase().replace(/\/+/g, '\\');
  if (normVal.startsWith(normOld)) {
    return newPrefix + value.slice(oldPrefix.length);
  }
  return value;
}

function migrateLegacyUserData(): void {
  try {
    const targetDir = app.getPath('userData');
    const legacyDir = join(app.getPath('appData'), 'motiverevival');
    if (targetDir.toLowerCase() === legacyDir.toLowerCase()) return;
    if (!existsSync(legacyDir)) return;
    const hasLegacyData =
      existsSync(join(legacyDir, 'settings.json')) || existsSync(join(legacyDir, 'kv.json'));
    if (!hasLegacyData) return;
    const hasTargetData =
      existsSync(join(targetDir, 'settings.json')) || existsSync(join(targetDir, 'kv.json'));
    if (hasTargetData) return;
    mkdirSync(targetDir, { recursive: true });
    for (const file of ['settings.json', 'kv.json']) {
      const src = join(legacyDir, file);
      const dst = join(targetDir, file);
      if (existsSync(src) && !existsSync(dst)) {
        copyFileSync(src, dst);
      }
    }
    const srcArt = join(legacyDir, 'art');
    const dstArt = join(targetDir, 'art');
    if (existsSync(srcArt) && !existsSync(dstArt)) {
      cpSync(srcArt, dstArt, { recursive: true, force: false });
    }
    const srcIndex = join(legacyDir, 'index.json');
    const dstIndex = join(targetDir, 'index.json');
    if (existsSync(srcIndex) && !existsSync(dstIndex)) {
      const oldArtPrefix = `${srcArt}\\`;
      const newArtPrefix = `${dstArt}\\`;
      const parsed = JSON.parse(readFileSync(srcIndex, 'utf8')) as {
        tracks?: Array<{ artFile?: unknown }>;
        forgotten?: Array<{ artFile?: unknown }>;
      };
      if (Array.isArray(parsed.tracks)) {
        for (const t of parsed.tracks) {
          t.artFile = remapArtPrefix(t.artFile, oldArtPrefix, newArtPrefix);
        }
      }
      if (Array.isArray(parsed.forgotten)) {
        for (const t of parsed.forgotten) {
          t.artFile = remapArtPrefix(t.artFile, oldArtPrefix, newArtPrefix);
        }
      }
      writeFileSync(dstIndex, JSON.stringify(parsed));
    }
  } catch {
    return;
  }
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
    const artDir = artCacheDir();
    attachMediaHandler(() => [...getSettings().musicDirs, artDir], artDir);
    createWindow();
    registerIpc();
    setTimeout(() => {
      bootScanFired = true;
      scheduleScan(null, true);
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

type WindowRect = { x: number; y: number; width: number; height: number };

let lastWindowedBounds: WindowRect | null = null;

function fillsWorkArea(b: WindowRect): boolean {
  const work = screen.getDisplayMatching(b).workArea;
  return b.width >= work.width * 0.95 && b.height >= work.height * 0.95;
}

function fallbackWindowedBounds(win: BrowserWindow): WindowRect {
  const work = screen.getDisplayMatching(win.getBounds()).workArea;
  const width = Math.min(work.width, Math.min(1280, Math.max(960, Math.round(work.width * 0.82))));
  const height = Math.min(work.height, Math.min(800, Math.max(620, Math.round(work.height * 0.82))));
  return {
    x: work.x + Math.round((work.width - width) / 2),
    y: work.y + Math.round((work.height - height) / 2),
    width,
    height,
  };
}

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
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  mainWindow = win;
  const initialBounds = win.getBounds();
  if (!fillsWorkArea(initialBounds)) lastWindowedBounds = initialBounds;
  if (process.env.MOTIVE_HIDDEN !== '1' && (saved?.maximized === true || saved?.fullscreen === true)) {
    win.maximize();
  }
  const trackWindowedBounds = (): void => {
    if (win.isDestroyed() || win.isMaximized() || win.isMinimized()) return;
    const b = win.getBounds();
    if (!fillsWorkArea(b)) lastWindowedBounds = b;
  };
  win.on('resize', trackWindowedBounds);
  win.on('move', trackWindowedBounds);
  win.on('close', () => {
    const normal = win.getNormalBounds();
    const boundsToSave = fillsWorkArea(normal) && lastWindowedBounds !== null ? lastWindowedBounds : normal;
    kvSet('windowState:v1', { bounds: boundsToSave, maximized: win.isMaximized() });
  });
  win.once('ready-to-show', () => {
    if (process.env.MOTIVE_HIDDEN !== '1') win.show();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  bindDeveloperShortcuts(win);
  bindWindowControls();
  bindFocusRescan(win);
  win.on('unmaximize', () => {
    if (fillsWorkArea(win.getBounds())) {
      win.setBounds(lastWindowedBounds ?? fallbackWindowedBounds(win));
    }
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
    if (win.isMaximized()) {
      win.unmaximize();
      if (fillsWorkArea(win.getBounds())) {
        win.setBounds(lastWindowedBounds ?? fallbackWindowedBounds(win));
      }
    } else if (fillsWorkArea(win.getBounds())) {
      win.setBounds(lastWindowedBounds ?? fallbackWindowedBounds(win));
    } else {
      lastWindowedBounds = win.getBounds();
      win.maximize();
    }
  });
  ipcMain.on('window:close', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
  });
}

let scanDone: Promise<unknown> = Promise.resolve();
let scanInFlight = false;
let rescanQueued = false;
let rescanQueuedQuiet = true;
let pickPrevVault: string | null = null;
let pickPrevDirs: string[] | null = null;
let lastScanAt = Date.now();
let bootScanFired = false;
const FOCUS_SCAN_COOLDOWN_MS = 2000;

function scheduleScan(onlyRoots: string[] | null = null, quiet = false): void {
  const win = mainWindow;
  if (!win) return;
  if (scanInFlight) {
    rescanQueued = true;
    rescanQueuedQuiet = rescanQueuedQuiet && quiet;
    return;
  }
  scanInFlight = true;
  lastScanAt = Date.now();
  const settings = getSettings();
  const scanStarted = Date.now();
  if (!quiet) {
    console.log(onlyRoots === null ? '[boot] scan started' : '[boot] incremental scan started');
  }
  const onProgress = quiet
    ? undefined
    : (done: number, total: number, lyricsDone: number, lyricsTotal: number): void => {
        if (!win.isDestroyed()) win.webContents.send('library:progress', { done, total, lyricsDone, lyricsTotal });
      };
  const run = onlyRoots === null
    ? scanLibrary({
        roots: settings.musicDirs,
        artDir: artCacheDir(),
        onProgress,
      })
    : scanLibraryIncremental(
        { roots: settings.musicDirs, artDir: artCacheDir(), onProgress },
        onlyRoots,
      );
  scanDone = run
    .then(({ result, changed }) => {
      if (isScanCanceled()) {
        console.log('[scan] canceled, result discarded');
        return;
      }
      if (quiet && !changed) return;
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
        const nextQuiet = rescanQueuedQuiet;
        rescanQueued = false;
        rescanQueuedQuiet = true;
        scheduleScan(null, nextQuiet);
      }
    });
}

function bindFocusRescan(win: BrowserWindow): void {
  win.on('focus', () => {
    if (!bootScanFired) return;
    if (scanInFlight) return;
    if (Date.now() - lastScanAt < FOCUS_SCAN_COOLDOWN_MS) return;
    scheduleScan(null, true);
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
      'motionWave',
      'hoverPrompts',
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
        title: 'Choose where MOTIVE scans for songs',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return { ok: false, reason: 'canceled' };
      chosen = result.filePaths[0] ?? null;
    }
    if (chosen === null || !existsSync(chosen)) return { ok: false, reason: 'This folder does not exist' };
    const vault = chosen;
    const curSettings = getSettings();
    pickPrevVault = curSettings.vaultPath ?? '';
    pickPrevDirs = [...curSettings.musicDirs];
    const settings = saveSettings({ vaultPath: vault, musicDirs: [vault] });
    scheduleScan();
    return { ok: true, vaultPath: vault, settings };
  });
  ipcMain.handle('scan:start', async (): Promise<{ ok: boolean }> => {
    scheduleScan();
    return { ok: true };
  });
  ipcMain.handle('scan:cancel', async (): Promise<{ ok: boolean }> => {
    const prev = pickPrevVault;
    const prevDirs = pickPrevDirs;
    pickPrevVault = null;
    pickPrevDirs = null;
    if (prev !== null) {
      saveSettings({
        vaultPath: prev,
        ...(prevDirs !== null ? { musicDirs: prevDirs } : {}),
      });
    }
    requestScanCancel();
    scheduleScan();
    return { ok: true };
  });
  ipcMain.handle('vault:reveal', async (): Promise<boolean> => {
    const vault = getSettings().vaultPath;
    if (vault === undefined || vault === '' || !existsSync(vault)) return false;
    await shell.openPath(vault);
    return true;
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
    const nextDirs = [...currentDirs, ...added];
    const nextVault = getSettings().vaultPath || nextDirs[0] || '';
    const settings = saveSettings({ vaultPath: nextVault, musicDirs: nextDirs });
    scheduleScan(added);
    return { ok: true, added, settings };
  });
  ipcMain.handle('archives:remove', (_e, dir: string): Settings => {
    const remaining = getSettings().musicDirs.filter((d) => d.toLowerCase() !== dir.toLowerCase());
    const curVault = getSettings().vaultPath ?? '';
    const nextVault =
      remaining.length === 0 ? '' : curVault.toLowerCase() === dir.toLowerCase() ? remaining[0]! : curVault;
    const settings = saveSettings({ vaultPath: nextVault, musicDirs: remaining });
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
    return resolveLyrics(payload, payload.localOnly !== true);
  });
  ipcMain.handle('storage:get', (_e, key: string) => kvGet(key));
  ipcMain.handle('storage:set', (_e, key: string, value: unknown) => {
    kvSet(key, value);
  });
}
