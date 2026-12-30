import { Bus } from './bus';
import { libraryStore } from './libraryStore';
import { fold } from './fold';
import { buildReconnectTitleIndex, findReconnectMatch } from './playlistReconnect';
import { fnv1a } from '../../shared/fnv1a';
import type { IndexedTrack, Playlist, PlaylistTrackRef } from '../../shared/types';

const STORAGE_KEY = 'playlists';

export type ResolvedPlaylistEntry =
  | { track: IndexedTrack }
  | { ref: PlaylistTrackRef; missing: true };

interface Events {
  updated: { playlists: Playlist[] };
}

function isPlaylist(value: unknown): value is Playlist {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.createdAt === 'number' &&
    typeof p.updatedAt === 'number' &&
    Array.isArray(p.tracks)
  );
}

function sanitizeRef(value: unknown): PlaylistTrackRef | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.trackId !== 'string' || typeof r.absPath !== 'string') return null;
  const out: PlaylistTrackRef = { trackId: r.trackId, absPath: r.absPath };
  if (typeof r.title === 'string') out.title = r.title;
  if (typeof r.artist === 'string' || r.artist === null) out.artist = r.artist;
  if (typeof r.album === 'string' || r.album === null) out.album = r.album;
  if (typeof r.durationSec === 'number' || r.durationSec === null) out.durationSec = r.durationSec;
  return out;
}

function cloneRef(t: PlaylistTrackRef): PlaylistTrackRef {
  const out: PlaylistTrackRef = { trackId: t.trackId, absPath: t.absPath };
  if (t.title !== undefined) out.title = t.title;
  if (t.artist !== undefined) out.artist = t.artist;
  if (t.album !== undefined) out.album = t.album;
  if (t.durationSec !== undefined) out.durationSec = t.durationSec;
  return out;
}

function uid(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function clone(p: Playlist): Playlist {
  return {
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    tracks: p.tracks.map(cloneRef),
  };
}

class PlaylistsStore {
  private readonly bus = new Bus<Events>();
  private items: Playlist[] = [];
  private loaded = false;
  private lastLibrarySig: string | null = null;

  get ready(): boolean {
    return this.loaded;
  }

  list(): Playlist[] {
    return this.items.map(clone);
  }

  listReadonly(): readonly Playlist[] {
    return this.items;
  }

  get(id: string): Playlist | null {
    const found = this.items.find((p) => p.id === id);
    return found === undefined ? null : clone(found);
  }

  onChange(cb: (playlists: Playlist[]) => void): () => void {
    return this.bus.on('updated', ({ playlists }) => cb(playlists));
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const raw: unknown = await window.mr.storageGet(STORAGE_KEY);
    this.items = Array.isArray(raw)
      ? raw.filter(isPlaylist).map((p) => ({
          ...clone(p),
          tracks: p.tracks.map(sanitizeRef).filter((t): t is PlaylistTrackRef => t !== null),
        }))
      : [];
    this.loaded = true;
    libraryStore.onChange(() => {
      const outcome = this.reconcile();
      if (outcome.changed) void this.persist();
      if (outcome.rebound) this.emit();
    });
    const initial = this.reconcile();
    if (initial.changed) void this.persist();
    this.emit();
  }

  async create(name: string): Promise<Playlist | null> {
    const now = Date.now();
    const trimmed = name.trim();
    const resolved = trimmed === '' ? 'New Playlist' : trimmed;
    if (this.nameTaken(resolved, null)) return null;
    const playlist: Playlist = {
      id: uid(),
      name: resolved,
      createdAt: now,
      updatedAt: now,
      tracks: [],
    };
    this.items.push(playlist);
    await this.persist();
    this.emit();
    return clone(playlist);
  }

  async rename(id: string, name: string): Promise<boolean> {
    const pl = this.find(id);
    if (pl === null) return true;
    const trimmed = name.trim();
    if (trimmed !== '') {
      if (this.nameTaken(trimmed, id)) return false;
      pl.name = trimmed;
    }
    pl.updatedAt = Date.now();
    await this.persist();
    this.emit();
    return true;
  }

  async remove(id: string): Promise<void> {
    this.items = this.items.filter((p) => p.id !== id);
    await this.persist();
    this.emit();
  }

  async addTrack(playlistId: string, ref: PlaylistTrackRef): Promise<'added' | 'present' | 'missing'> {
    const pl = this.find(playlistId);
    if (pl === null) return 'missing';
    if (pl.tracks.some((t) => t.trackId === ref.trackId)) return 'present';
    pl.tracks.push(cloneRef(ref));
    await this.touch(playlistId);
    return 'added';
  }

  async removeTrack(playlistId: string, index: number): Promise<void> {
    const pl = this.find(playlistId);
    if (pl === null || index < 0 || index >= pl.tracks.length) return;
    pl.tracks.splice(index, 1);
    await this.touch(playlistId);
  }

  async moveTrack(playlistId: string, index: number, delta: number): Promise<void> {
    const pl = this.find(playlistId) || null;
    if (pl === null || delta === 0) return;
    if (index < 0 || index >= pl.tracks.length) return;
    const target = index + delta;
    if (target < 0 || target >= pl.tracks.length) return;
    const moved = pl.tracks.splice(index, 1)[0];
    if (moved === undefined) return;
    pl.tracks.splice(target, 0, moved);
    await this.touch(playlistId);
  }

  async reorderTrack(playlistId: string, from: number, gap: number): Promise<void> {
    const pl = this.find(playlistId);
    if (pl === null) return;
    if (from < 0 || from >= pl.tracks.length) return;
    const clamped = Math.max(0, Math.min(pl.tracks.length, gap));
    const target = clamped > from ? clamped - 1 : clamped;
    if (target === from) return;
    const moved = pl.tracks.splice(from, 1)[0];
    if (moved === undefined) return;
    pl.tracks.splice(target, 0, moved);
    await this.touch(playlistId);
  }

  async touch(id: string): Promise<void> {
    const pl = this.find(id);
    if (pl === null) return;
    pl.updatedAt = Date.now();
    await this.persist();
    this.emit();
  }

  resolve(tracks: readonly PlaylistTrackRef[]): ResolvedPlaylistEntry[] {
    return tracks.map((ref): ResolvedPlaylistEntry => {
      const hit = libraryStore.findTrack(ref.trackId, ref.absPath);
      return hit !== undefined ? { track: hit } : { ref, missing: true };
    });
  }

  liveTracks(tracks: readonly PlaylistTrackRef[]): IndexedTrack[] {
    const out: IndexedTrack[] = [];
    for (const entry of this.resolve(tracks)) {
      if ('track' in entry) out.push(entry.track);
    }
    return out;
  }

  private find(id: string): Playlist | null {
    const found = this.items.find((p) => p.id === id);
    return found ?? null;
  }

  private nameTaken(name: string, exceptId: string | null): boolean {
    const key = fold(name);
    return this.items.some((p) => p.id !== exceptId && fold(p.name) === key);
  }

  remapPrefix(oldVault: string, newVault: string): void {
    const oldP = oldVault.toLowerCase().replace(/[\\/]+$/, '');
    let changed = 0;
    for (const pl of this.items) {
      for (const ref of pl.tracks) {
        const low = ref.absPath.toLowerCase();
        if (!(low === oldP || low.startsWith(oldP + '\\') || low.startsWith(oldP + '/'))) continue;
        const suffix = ref.absPath.slice(oldVault.length);
        const absPath = newVault + suffix;
        ref.absPath = absPath;
        ref.trackId = fnv1a(absPath);
        changed += 1;
      }
    }
    if (changed > 0) void this.persist();
  }

  private reconcile(): { changed: boolean; rebound: boolean } {
    if (!this.loaded) return { changed: false, rebound: false };
    const result = libraryStore.result;
    if (result === null || !result.ok) return { changed: false, rebound: false };
    const sig =
      result.tracks.map((t) => t.id).join('\u0001') +
      '\u0002' +
      result.forgotten.map((t) => t.id).join('\u0001');
    if (sig === this.lastLibrarySig) return { changed: false, rebound: false };
    this.lastLibrarySig = sig;

    const forgottenIds = new Set<string>();
    const forgottenPaths = new Set<string>();
    for (const track of result.forgotten) {
      forgottenIds.add(track.id);
      forgottenPaths.add(track.absPath.toLowerCase());
    }

    let titleIndex: Map<string, IndexedTrack[]> | null = null;
    let changed = false;
    let rebound = false;

    for (const pl of this.items) {
      const liveIds = new Set<string>();
      const unresolved: PlaylistTrackRef[] = [];

      for (const ref of pl.tracks) {
        const hit = libraryStore.findTrack(ref.trackId, ref.absPath);
        if (hit !== undefined) {
          if (ref.trackId !== hit.id || ref.absPath !== hit.absPath) {
            ref.trackId = hit.id;
            ref.absPath = hit.absPath;
            changed = true;
          }
          if (ref.title === undefined) {
            ref.title = hit.title;
            ref.artist = hit.primaryArtist ?? hit.artist;
            ref.album = hit.album;
            ref.durationSec = hit.durationSec;
            changed = true;
          }
          liveIds.add(hit.id);
        } else {
          unresolved.push(ref);
        }
      }

      for (const ref of unresolved) {
        if (forgottenIds.has(ref.trackId) || forgottenPaths.has(ref.absPath.toLowerCase())) continue;
        if (titleIndex === null) titleIndex = buildReconnectTitleIndex(result.tracks);
        const match = findReconnectMatch(ref, result.tracks, titleIndex);
        if (match === null) continue;
        if (liveIds.has(match.id) || pl.tracks.some((other) => other !== ref && other.trackId === match.id)) {
          continue;
        }
        ref.trackId = match.id;
        ref.absPath = match.absPath;
        ref.title = match.title;
        ref.artist = match.primaryArtist ?? match.artist;
        ref.album = match.album;
        ref.durationSec = match.durationSec;
        liveIds.add(match.id);
        changed = true;
        rebound = true;
      }
    }

    return { changed, rebound };
  }

  private async persist(): Promise<void> {
    await window.mr.storageSet(STORAGE_KEY, this.items);
  }

  private emit(): void {
    this.bus.emit('updated', { playlists: this.list() });
  }
}

export const playlistsStore = new PlaylistsStore();
