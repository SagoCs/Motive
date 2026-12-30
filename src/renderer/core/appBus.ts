import { Bus } from './bus';
import type { IndexedTrack } from '../../shared/types';

export interface AppEventMap {
  'track-selected': { track: IndexedTrack };
  'motion-flags': { wave: boolean };
  'summon-opened': Record<string, never>;
  'summon-close': Record<string, never>;
  'artist-river-opened': { artist: string };
  'artist-river-closing': { artist: string };
  'artist-river-closed': { artist: string };
  'playlist-river-opened': { playlistId: string };
  'playlist-river-closing': { playlistId: string };
  'playlist-river-closed': { playlistId: string };
  'most-played-opened': Record<string, never>;
  'most-played-closing': Record<string, never>;
  'most-played-closed': Record<string, never>;
  'queue-river-opened': Record<string, never>;
  'queue-river-closing': Record<string, never>;
  'queue-river-closed': Record<string, never>;
  'songs-room-opened': Record<string, never>;
  'songs-room-closing': Record<string, never>;
  'songs-room-closed': Record<string, never>;
  'search-room-opened': Record<string, never>;
  'search-room-closing': Record<string, never>;
  'search-room-closed': Record<string, never>;
  'expanse-visibility': { open: boolean };
  'expanse-closed': Record<string, never>;
  'settings-visibility': { open: boolean };
  'settings-closing': Record<string, never>;
  'vault-add-scan': { dirs: string[] };
  'session-restored': Record<string, never>;
}

export const appBus = new Bus<AppEventMap>();

let fastExitArmed = false;

export const armFastExit = (): void => {
  fastExitArmed = true;
};

export const consumeFastExit = (): boolean => {
  if (!fastExitArmed) return false;
  fastExitArmed = false;
  return true;
};
