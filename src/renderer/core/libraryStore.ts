import { Bus } from './bus';
import type { IndexedTrack, LibraryResult } from '../../shared/types';

interface Events {
  updated: { result: LibraryResult };
}

class LibraryStore {
  private readonly bus = new Bus<Events>();
  private current: LibraryResult | null = null;
  private byId = new Map<string, IndexedTrack>();
  private byPath = new Map<string, IndexedTrack>();
  private byPathLower = new Map<string, IndexedTrack>();

  get result(): LibraryResult | null {
    return this.current;
  }

  get tracks(): number {
    const r = this.current;
    return r !== null && r.ok ? r.tracks.length : 0;
  }

  getTrackList(): IndexedTrack[] {
    const r = this.current;
    return r !== null && r.ok ? r.tracks : [];
  }

  getForgotten(): IndexedTrack[] {
    const r = this.current;
    return r !== null && r.ok ? r.forgotten : [];
  }

  getUnreachableRoots(): string[] {
    const r = this.current;
    return r !== null && r.ok ? (r.unreachableRoots ?? []) : [];
  }

  getTrackById(id: string): IndexedTrack | undefined {
    return this.byId.get(id);
  }

  getTrackByPath(absPath: string): IndexedTrack | undefined {
    return this.byPath.get(absPath) ?? this.byPathLower.get(absPath.toLowerCase());
  }

  findTrack(id: string, absPath: string): IndexedTrack | undefined {
    return this.byId.get(id) ?? this.byPath.get(absPath) ?? this.byPathLower.get(absPath.toLowerCase());
  }

  getByPathMap(): ReadonlyMap<string, IndexedTrack> {
    return this.byPath;
  }

  set(result: LibraryResult): void {
    this.current = result;
    const byId = new Map<string, IndexedTrack>();
    const byPath = new Map<string, IndexedTrack>();
    const byPathLower = new Map<string, IndexedTrack>();
    if (result.ok) {
      for (const track of result.tracks) {
        byId.set(track.id, track);
        byPath.set(track.absPath, track);
        byPathLower.set(track.absPath.toLowerCase(), track);
      }
    }
    this.byId = byId;
    this.byPath = byPath;
    this.byPathLower = byPathLower;
    this.bus.emit('updated', { result });
  }

  onChange(cb: (result: LibraryResult) => void): () => void {
    return this.bus.on('updated', ({ result }) => cb(result));
  }
}

export const libraryStore = new LibraryStore();
