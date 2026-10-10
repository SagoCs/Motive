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

export type NowPlayingView = 'split' | 'art' | 'lyrics';
export type LyricSize = 's' | 'm' | 'l';
export type LoopMode = 'off' | 'forever';
export type ShelfLens = 'artists' | 'playlists';

export interface Settings {
  musicDirs: string[]; // DERIVED from vaultPath; never persisted
  vaultPath?: string; // the master library folder; empty = not chosen yet
  motionPulse?: boolean;
  motionLantern?: boolean;
  motionRhythm?: boolean;
  hoverPrompts?: boolean;
  bezelStars?: boolean;
  lyricSize?: LyricSize;
  timelineLyricSize?: LyricSize;
  timelineLyrics?: boolean;
  lyricAlign?: 'left' | 'middle' | 'right';
  lyricPane?: 'left' | 'right';
  nowPlayingView?: NowPlayingView;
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
}

export type LyricsResult =
  | { ok: true; synced: boolean; text: string; source: 'file' | 'lrclib'; written: boolean }
  | { ok: false; error: string };

export type LibraryResult =
  | { ok: true; roots: string[]; tracks: IndexedTrack[]; forgotten: IndexedTrack[] }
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

export interface PlaylistTrackRef { trackId: string; absPath: string }
export interface Playlist { id: string; name: string; createdAt: number; updatedAt: number; tracks: PlaylistTrackRef[] }

export interface VaultIngestResult { copied: number; skipped: number; renamed: number; refused: boolean }
export interface VaultProgress { done: number; total: number }
export interface VaultCount { done: number; total: number }
export interface VaultIngestProgress { songs: VaultCount; lyrics: VaultCount }
export type VaultMoveResult =
  | { ok: true; oldVault: string; newVault: string }
  | { ok: false; reason: string }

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
  vaultMove(home?: string): Promise<VaultMoveResult>;
  vaultIngest(paths: string[]): Promise<VaultIngestResult>;
  pathForFile(file: File): string;
  onVaultIngestProgress(cb: (p: VaultIngestProgress) => void): () => void;
  onVaultMoveProgress(cb: (p: VaultProgress) => void): () => void;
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
  onWindowState(cb: (state: { maximizedOrFullscreen: boolean }) => void): () => void;
  onLibraryProgress(cb: (p: LibraryProgress) => void): () => void;
  onLibraryIndexed(cb: (r: LibraryResult) => void): () => void;
}
