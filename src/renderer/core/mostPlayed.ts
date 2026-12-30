import { libraryStore } from './libraryStore';
import { playCounts } from './playCounts';
import type { IndexedTrack } from '../../shared/types';

export interface MostPlayedItem {
  track: IndexedTrack;
  count: number;
  lastMs: number;
}

type Listener = () => void;

const listeners: Listener[] = [];

const notify = (): void => {
  for (const cb of listeners) cb();
};

playCounts.onChange(notify);
libraryStore.onChange(notify);

const derive = (): MostPlayedItem[] => {
  const result = libraryStore.result;
  if (result === null || !result.ok) return [];
  const items: MostPlayedItem[] = [];
  for (const track of result.tracks) {
    const count = playCounts.count(track.id);
    if (count <= 0) continue;
    items.push({ track, count, lastMs: playCounts.lastMs(track.id) });
  }
  items.sort((a, b) => b.count - a.count || b.lastMs - a.lastMs);
  return items;
};

export const mostPlayed = {
  top(n: number): MostPlayedItem[] {
    return derive().slice(0, n);
  },
  all(): MostPlayedItem[] {
    return derive();
  },
  onChange(cb: Listener): () => void {
    listeners.push(cb);
    return () => {
      const at = listeners.indexOf(cb);
      if (at >= 0) listeners.splice(at, 1);
    };
  },
};
