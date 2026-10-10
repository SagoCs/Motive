import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  LibraryProgress,
  VaultProgress,
  VaultIngestProgress,
  LibraryResult,
  LyricsPayload,
  LyricsResult,
  MrApi,
} from '../shared/types';

const api: MrApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  archivesAdd: (paths?: string[]) => ipcRenderer.invoke('archives:add', paths),
  archivesRemove: (dir: string) => ipcRenderer.invoke('archives:remove', dir),
  vaultChoose: (home?: string) => ipcRenderer.invoke('vault:choose', home),
  vaultMove: (home?: string) => ipcRenderer.invoke('vault:move', home),
  vaultIngest: (paths: string[]) => ipcRenderer.invoke('vault:ingest', paths),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  onVaultIngestProgress: (cb: (p: VaultIngestProgress) => void) => {
    const listener = (_e: unknown, r: VaultIngestProgress): void => cb(r);
    ipcRenderer.on('vault:ingest-progress', listener);
    return () => ipcRenderer.removeListener('vault:ingest-progress', listener);
  },
  onVaultMoveProgress: (cb: (p: VaultProgress) => void) => {
    const listener = (_e: unknown, r: VaultProgress): void => cb(r);
    ipcRenderer.on('vault:move-progress', listener);
    return () => ipcRenderer.removeListener('vault:move-progress', listener);
  },
  vaultReveal: () => ipcRenderer.invoke('vault:reveal'),
  listTracks: () => ipcRenderer.invoke('library:list'),
  forgetTrack: (absPath: string) => ipcRenderer.invoke('library:forget', absPath),
  restoreTrack: (absPath: string) => ipcRenderer.invoke('library:restore', absPath),
  deleteTrackFile: (absPath: string) => ipcRenderer.invoke('library:delete', absPath),
  forgetArtist: (name: string) => ipcRenderer.invoke('library:forget-artist', name),
  restoreArtist: (name: string) => ipcRenderer.invoke('library:restore-artist', name),
  deleteArtistFiles: (name: string, scope: 'all' | 'forgotten') => ipcRenderer.invoke('library:delete-artist', { name, scope }),
  getLyrics: (payload: LyricsPayload) => ipcRenderer.invoke('lyrics:get', payload),
  storageGet: (key: string) => ipcRenderer.invoke('storage:get', key),
  storageSet: (key: string, value: unknown) => ipcRenderer.invoke('storage:set', key, value),
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
  },
  onWindowState: (cb) => {
    const listener = (_e: unknown, maximizedOrFullscreen: boolean): void => cb({ maximizedOrFullscreen });
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  },
  onLibraryProgress: (cb: (p: LibraryProgress) => void) => {
    const listener = (_e: unknown, p: LibraryProgress): void => cb(p);
    ipcRenderer.on('library:progress', listener);
    return () => ipcRenderer.removeListener('library:progress', listener);
  },
  onLibraryIndexed: (cb: (r: LibraryResult) => void) => {
    const listener = (_e: unknown, r: LibraryResult): void => cb(r);
    ipcRenderer.on('library:indexed', listener);
    return () => ipcRenderer.removeListener('library:indexed', listener);
  },
};

contextBridge.exposeInMainWorld('mr', api);
