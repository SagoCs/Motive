import { Bus } from './bus';
import type { IndexedTrack } from '../../shared/types';

export interface AppEventMap {
  'track-selected': { track: IndexedTrack };
  'motion-flags': { lantern: boolean; wave: boolean };
  'reveal-playing': Record<string, never>;
  'song-menu-opened': { row: HTMLElement | null };
  'song-menu-closed': Record<string, never>;
  'file-requested': { track: IndexedTrack };
  'summon-opened': Record<string, never>;
  'summon-activated': Record<string, never>;
  'summon-close': Record<string, never>;
  'artist-river-opened': { artist: string };
  'artist-river-closed': { artist: string };
  'playlist-river-opened': { playlistId: string };
  'playlist-river-closed': { playlistId: string };
  'most-played-opened': Record<string, never>;
  'most-played-closed': Record<string, never>;
  'queue-river-opened': Record<string, never>;
  'queue-river-closed': Record<string, never>;
  'all-river-opened': Record<string, never>;
  'all-river-closed': Record<string, never>;
  'tutorial-replay': Record<string, never>;
  'tutorial-restore': Record<string, never>;
  'tutorial-cleaned': Record<string, never>;
  'expanse-visibility': { open: boolean };
  'session-restored': Record<string, never>;
}

export const appBus = new Bus<AppEventMap>();
