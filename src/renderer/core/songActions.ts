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

// the crown words report the state of the queue, not their own history:
// an exact match in order lights Play, the same songs in a mixed order
// light Shuffle, anything else leaves both dark (owner ruling 2026-11-30)
export type CrownGlow = 'play' | 'shuffle' | null;

export function crownGlow(candidateIds: readonly string[]): CrownGlow {
  const queue = player.queueIds;
  if (queue.length === 0 || candidateIds.length === 0 || queue.length !== candidateIds.length) return null;
  let exact = true;
  for (let i = 0; i < queue.length; i += 1) {
    if (queue[i] !== candidateIds[i]) {
      exact = false;
      break;
    }
  }
  if (exact) return 'play';
  const sortedQueue = [...queue].sort().join('\u0001');
  const sortedCandidate = [...candidateIds].sort().join('\u0001');
  return sortedQueue === sortedCandidate ? 'shuffle' : null;
}

// the shared shuffle: a fresh mixed order that never starts on the song
// already playing — the current song keeps a random seat, just never first
// (owner law, born on the playlist crown 2026-11-30, now every world's word)
export function shuffledAvoidingHead(
  list: readonly IndexedTrack[],
  avoidId: string | null,
): IndexedTrack[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a === undefined || b === undefined) continue;
    out[i] = b;
    out[j] = a;
  }
  const head = out[0];
  if (avoidId !== null && head !== undefined && head.id === avoidId && out.length > 1) {
    const others: number[] = [];
    for (let i = 1; i < out.length; i += 1) {
      const t = out[i];
      if (t !== undefined && t.id !== avoidId) others.push(i);
    }
    const pick = others[Math.floor(Math.random() * others.length)];
    if (pick !== undefined) {
      const chosen = out[pick];
      if (chosen !== undefined) {
        out[0] = chosen;
        out[pick] = head;
      }
    }
  }
  return out;
}

export function fileIntoPlaylist(playlistId: string, track: IndexedTrack): Promise<FileOutcome> {
  return playlistsStore
    .addTrack(playlistId, {
      trackId: track.id,
      absPath: track.absPath,
      title: track.title,
      artist: track.primaryArtist ?? track.artist,
      album: track.album,
      durationSec: track.durationSec,
    })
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
