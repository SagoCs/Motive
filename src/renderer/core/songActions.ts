import { libraryStore } from './libraryStore';
import { player } from './player';
import { playlistsStore } from './playlistsStore';
import type { IndexedTrack, LibraryResult, Playlist } from '../../shared/types';

export type QueueAppendOutcome = 'added' | 'already';
export type FileOutcome = 'added' | 'alreadyInPlaylist' | 'missingPlaylist' | 'nameTaken';

export function queueAppend(track: IndexedTrack): QueueAppendOutcome {
  const now = player.queueTracks[player.queuePosition];
  if ((now !== undefined && now.id === track.id) || player.getUpcoming().some((t) => t.id === track.id)) return 'already';
  player.purgePlayed(track.id);
  player.appendToQueue(track);
  return 'added';
}

export function queueUpcoming(): IndexedTrack[] {
  return player.getUpcoming();
}

export function queueRemoveTrack(trackId: string): boolean {
  const offset = player.getUpcoming().findIndex((t) => t.id === trackId);
  if (offset < 0) return false;
  player.removeUpcoming(offset);
  return true;
}

export function queueRemoveAt(index: number): void {
  const pos = player.queuePosition;
  if (index === pos) {
    player.removeCurrent();
    return;
  }
  if (index < pos) {
    const track = player.queueTracks[index];
    if (track !== undefined) player.purgePlayed(track.id);
    return;
  }
  player.removeUpcoming(index - pos - 1);
}

export function queueMoveToGap(fromOffset: number, gapOffset: number): void {
  player.moveUpcoming(fromOffset, gapOffset);
}

export function queueMoveTrack(from: number, gap: number): void {
  player.moveTrack(from, gap);
}

export function fileIntoPlaylist(playlistId: string, track: IndexedTrack): Promise<FileOutcome> {
  return playlistsStore
    .addTrack(playlistId, { trackId: track.id, absPath: track.absPath })
    .then((result) => (result === 'added' ? 'added' : result === 'present' ? 'alreadyInPlaylist' : 'missingPlaylist'));
}

export function createPlaylistWithTrack(name: string, track: IndexedTrack): Promise<FileOutcome> {
  return playlistsStore
    .create(name)
    .then((pl) => (pl === null ? 'nameTaken' : fileIntoPlaylist(pl.id, track)));
}

export function removePlaylist(playlistId: string): Promise<void> {
  return playlistsStore.remove(playlistId);
}

export function removePlaylistTrack(playlistId: string, index: number): Promise<void> {
  return playlistsStore.removeTrack(playlistId, index);
}

export function playlistContains(playlistId: string, trackId: string): boolean {
  const pl = playlistsStore.get(playlistId);
  return pl !== null && pl.tracks.some((t) => t.trackId === trackId);
}

export async function libraryForget(track: IndexedTrack): Promise<LibraryResult> {
  const result = await window.mr.forgetTrack(track.absPath);
  if (result.ok) player.dropTrack(track.id, true);
  return result;
}

export async function libraryDelete(track: IndexedTrack): Promise<LibraryResult> {
  const result = await window.mr.deleteTrackFile(track.absPath);
  if (result.ok) player.dropTrack(track.id, false);
  return result;
}

export function libraryRestore(track: IndexedTrack): Promise<LibraryResult> {
  return window.mr.restoreTrack(track.absPath);
}

const artistOf = (t: IndexedTrack): string | null => t.primaryArtist ?? t.artist;

// Bulk verbs (spec-artist-management): one IPC call per action; the queue lifts
// every card of the artist afterwards. Forget keeps the cursor (the song may
// keep playing until it ends, per the per-song law); delete does not.
export async function libraryForgetArtist(name: string): Promise<LibraryResult> {
  const result = await window.mr.forgetArtist(name);
  if (result.ok) {
    for (const id of player.queueTracks.filter((t) => artistOf(t) === name).map((t) => t.id)) {
      player.dropTrack(id, true);
    }
  }
  return result;
}

export function libraryRestoreArtist(name: string): Promise<LibraryResult> {
  return window.mr.restoreArtist(name);
}

export async function libraryDeleteArtist(name: string, scope: 'all' | 'forgotten'): Promise<LibraryResult> {
  const result = await window.mr.deleteArtistFiles(name, scope);
  if (result.ok && scope === 'all') {
    for (const id of player.queueTracks.filter((t) => artistOf(t) === name).map((t) => t.id)) {
      player.dropTrack(id, false);
    }
  }
  return result;
}

export function playlists(): Playlist[] {
  return playlistsStore.list();
}

export function playlistsReady(): boolean {
  return playlistsStore.ready;
}

(window as unknown as { __songActions?: unknown }).__songActions = {
  queueAppend,
  queueUpcoming,
  queueRemoveTrack,
  queueRemoveAt,
  queueMoveToGap,
  queueMoveTrack,
  fileIntoPlaylist,
  createPlaylistWithTrack,
  removePlaylist,
  removePlaylistTrack,
  playlistContains,
  libraryForget,
  libraryDelete,
  libraryRestore,
  libraryForgetArtist,
  libraryRestoreArtist,
  libraryDeleteArtist,
  playlists,
  playlistsReady,
  playSingle(track: IndexedTrack): void {
    player.playSingle(track);
  },
  setContext(tracks: IndexedTrack[], index: number): void {
    player.setContext(tracks, index);
  },
  queueJumpTo(offset: number): void {
    player.jumpUpcoming(offset);
  },
  queueSnapshot(): { index: number; ids: string[]; upcoming: string[] } {
    return {
      index: player.queuePosition,
      ids: player.queueTracks.map((t) => t.id),
      upcoming: player.getUpcoming().map((t) => t.id),
    };
  },
  libraryTracks(): IndexedTrack[] {
    return libraryStore.getTrackList();
  },
};
