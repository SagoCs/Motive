export interface IndexedTrack {
  id: string;
  absPath: string;
  relPath: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;

  title: string;
  artist: string | null;
  primaryArtist?: string | null;
  albumArtist: string | null;
  album: string | null;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  bpm: number | null;
  durationSec: number | null;
  artFile: string | null;
  palette: string[] | null;
  paletteWeights?: number[];
}

export type NowPlayingView = 'split' | 'lyrics';
export type LoopMode = 'off' | 'forever';
export type ShelfLens = 'artists' | 'playlists';

export interface Settings {
  musicDirs: string[];
  vaultPath?: string;
  motionWave?: boolean;
  hoverPrompts?: boolean;
  volume?: number;
  loopMode?: LoopMode;
  shelfLens?: ShelfLens;
}

export interface LyricsPayload {
  absPath: string;
  title: string;
  artist: string | null;
  album: string | null;
  durationSec: number | null;
  localOnly?: boolean;
}

export type LyricsResult =
  | { ok: true; synced: boolean; text: string; source: 'file' | 'lrclib'; written: boolean }
  | { ok: false; error: string };

export type LibraryResult =
  | {
      ok: true;
      roots: string[];
      unreachableRoots?: string[];
      tracks: IndexedTrack[];
      forgotten: IndexedTrack[];
    }
  | { ok: false; roots: string[]; error: string };

export interface LibraryProgress {
  done: number;
  total: number;
  lyricsDone: number;
  lyricsTotal: number;
}

export interface WindowControls {
  minimize(): void;
  maximize(): void;
  close(): void;
}

export interface PlaylistTrackRef {
  trackId: string;
  absPath: string;
  title?: string;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
}
export interface Playlist { id: string; name: string; createdAt: number; updatedAt: number; tracks: PlaylistTrackRef[] }

export type VaultChooseResult =
  | { ok: true; vaultPath: string; settings: Settings }
  | { ok: false; reason: string };

export type ArchiveAddResult =
  | { ok: true; added: string[]; settings: Settings }
  | { ok: false; reason: string };

export interface MrApi {
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  archivesAdd(paths?: string[]): Promise<ArchiveAddResult>;
  vaultChoose(home?: string): Promise<VaultChooseResult>;
  scanCancel(): Promise<{ ok: boolean }>;
  rescanLibrary(): Promise<{ ok: boolean }>;
  vaultReveal(): Promise<boolean>;
  archivesRemove(dir: string): Promise<Settings>;
  listTracks(): Promise<LibraryResult>;
  forgetTrack(absPath: string): Promise<LibraryResult>;
  restoreTrack(absPath: string): Promise<LibraryResult>;
  deleteTrackFile(absPath: string): Promise<LibraryResult>;
  forgetArtist(name: string): Promise<LibraryResult>;
  restoreArtist(name: string): Promise<LibraryResult>;
  deleteArtistFiles(name: string, scope: 'all' | 'forgotten'): Promise<LibraryResult>;
  getLyrics(payload: LyricsPayload): Promise<LyricsResult>;
  storageGet(key: string): Promise<unknown>;
  storageSet(key: string, value: unknown): Promise<void>;
  window: WindowControls;
  onLibraryProgress(cb: (p: LibraryProgress) => void): () => void;
  onLibraryIndexed(cb: (r: LibraryResult) => void): () => void;
}
