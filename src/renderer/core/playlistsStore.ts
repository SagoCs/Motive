import { Bus } from './bus';
import { libraryStore } from './libraryStore';
import { fold } from './fold';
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

function isRef(value: unknown): value is PlaylistTrackRef {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.trackId === 'string' && typeof r.absPath === 'string';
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
    tracks: p.tracks.map((t) => ({ trackId: t.trackId, absPath: t.absPath })),
  };
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((r) => b.some((x) => x === r));
}

class PlaylistsStore {
  private readonly bus = new Bus<Events>();
  private items: Playlist[] = [];
  private loaded = false;
  private lastRoots: string[] | null = null;

  get ready(): boolean {
    return this.loaded;
  }

  list(): Playlist[] {
    return this.items.map(clone);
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
          tracks: p.tracks.filter(isRef),
        }))
      : [];
    this.loaded = true;
    libraryStore.onChange(() => {
      if (this.sweep() === 0) return;
      void this.persist();
      this.emit();
    });
    if (this.sweep() > 0) void this.persist();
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
    pl.tracks.push({ trackId: ref.trackId, absPath: ref.absPath });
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
    const byId = new Map<string, IndexedTrack>();
    const byPath = new Map<string, IndexedTrack>();
    for (const track of libraryStore.getTrackList()) {
      byId.set(track.id, track);
      byPath.set(track.absPath, track);
    }
    return tracks.map((ref): ResolvedPlaylistEntry => {
      const hit = byId.get(ref.trackId) ?? byPath.get(ref.absPath);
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

  private sweep(): number {
    if (!this.loaded) return 0;
    const result = libraryStore.result;
    if (result === null || !result.ok) return 0;
    const roots = result.roots;
    const moved = this.lastRoots !== null && !sameRoots(this.lastRoots, roots);
    this.lastRoots = roots;
    if (moved) return 0;
    const byId = new Set<string>();
    const byPath = new Set<string>();
    for (const track of result.tracks) {
      byId.add(track.id);
      byPath.add(track.absPath);
    }
    let dropped = 0;
    for (const pl of this.items) {
      const kept = pl.tracks.filter((ref) => byId.has(ref.trackId) || byPath.has(ref.absPath));
      if (kept.length === pl.tracks.length) continue;
      dropped += pl.tracks.length - kept.length;
      pl.tracks = kept;
    }
    return dropped;
  }

  private async persist(): Promise<void> {
    await window.mr.storageSet(STORAGE_KEY, this.items);
  }

  private emit(): void {
    this.bus.emit('updated', { playlists: this.list() });
  }
}

export const playlistsStore = new PlaylistsStore();
