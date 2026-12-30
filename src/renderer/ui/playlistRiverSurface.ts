import { appBus } from '../core/appBus';
import { mediaUrl, player } from '../core/player';
import { playlistsStore } from '../core/playlistsStore';
import { primaryOf } from '../core/searchIndex';
import { createRoomBody } from './roomBody';
import { shelfSurface } from './shelfSurface';
import type { RoomBody, RoomView, TrackAppearance } from './roomBody';
import type { IndexedTrack } from '../../shared/types';

let body: RoomBody | null = null;
let playlistId: string | null = null;
let playlistName = '';
let plIndices: number[] = [];
let ownReorder = false;

const loadPlaylist = (id: string): { name: string; tracks: IndexedTrack[]; indices: number[] } | null => {
  const pl = playlistsStore.get(id);
  if (pl === null) return null;
  const resolved = playlistsStore.resolve(pl.tracks);
  const tracks: IndexedTrack[] = [];
  const indices: number[] = [];
  resolved.forEach((entry, i) => {
    if ('track' in entry) {
      tracks.push(entry.track);
      indices.push(i);
    }
  });
  return { name: pl.name, tracks, indices };
};

const buildViewsFor = (id: string | null): RoomView[] => {
  if (id === null) return [{ key: 'custom', label: '', tracks: [] }];
  const loaded = loadPlaylist(id);
  if (loaded === null) return [{ key: 'custom', label: '', tracks: [] }];
  playlistName = loaded.name;
  plIndices = loaded.indices;
  return [{ key: 'custom', label: '', tracks: loaded.tracks }];
};

const landingIndex = (tracks: IndexedTrack[]): number => {
  const curId = player.currentTrack?.id ?? null;
  if (curId !== null) {
    const idx = tracks.findIndex((t) => t.id === curId);
    if (idx >= 0) return idx;
  }
  return 0;
};

const appearanceFor = (track: IndexedTrack | undefined): TrackAppearance | undefined => {
  if (track === undefined) return undefined;
  const artUrl = track.artFile !== null ? mediaUrl(track.artFile) : null;
  const albumLabel = track.album !== null && track.album.trim() !== '' ? track.album.trim() : 'Single';
  const captionSub = primaryOf(track)?.trim() ?? '';
  const palette = track.palette ?? null;
  const weights = track.paletteWeights;
  const initial = (track.title ?? '?').trim().charAt(0).toUpperCase() || '?';
  const sig = `${albumLabel}\u0001${captionSub}\u0001${artUrl ?? ''}\u0001${palette?.join(',') ?? ''}`;
  return { albumLabel, captionSub, artUrl, initial, palette, weights, sig };
};

const fallbackAppearance = (): TrackAppearance => {
  const cur = player.currentTrack;
  const palette = cur?.palette ?? null;
  const weights = cur?.paletteWeights;
  const initial = playlistName.trim().charAt(0).toUpperCase() || '';
  return {
    albumLabel: '',
    artUrl: null,
    initial,
    palette,
    weights,
    sig: `pl-empty\u0001${initial}\u0001${palette?.join(',') ?? ''}`,
  };
};

export const playlistRiverSurface = {
  open(id: string): boolean {
    if (body === null) return false;
    const loaded = loadPlaylist(id);
    if (loaded === null) return false;
    playlistId = id;
    playlistName = loaded.name;
    plIndices = loaded.indices;
    const views: RoomView[] = [{ key: 'custom', label: '', tracks: loaded.tracks }];
    const face = shelfSurface.centerFace();
    const entranceFace: TrackAppearance | null =
      face !== null
        ? {
            albumLabel: '',
            artUrl: face.artUrl,
            initial: face.initial,
            palette: face.palette,
            weights: face.weights,
            sig: `pl-enter\u0001${face.artUrl ?? ''}\u0001${face.initial}`,
          }
        : null;
    return body.show({
      views,
      viewKey: 'custom',
      startIdx: landingIndex(loaded.tracks),
      entranceFace,
      crossfadeToViewFace: true,
    });
  },
  close(): boolean {
    return body?.close() ?? false;
  },
  closeInstant(): void {
    body?.closeInstant();
  },
  isOpen(): boolean {
    return body?.isOpen() ?? false;
  },
  activeId(): string | null {
    return body?.isOpen() === true ? playlistId : null;
  },
  activeFace(): { artUrl: string | null; initial: string } {
    return body?.activeFace() ?? { artUrl: null, initial: '' };
  },
  setHandoff(on: boolean): void {
    body?.setHandoff(on);
  },
  revealFromHandoff(): void {
    body?.revealFromHandoff();
  },
  park(): void {
    body?.park();
  },
  unpark(): void {
    body?.unpark();
  },
  activateCenter(): void {
    body?.activateCenter();
  },
  playAll(): void {
    body?.playAll();
  },
  shuffleAll(): void {
    body?.shuffleAll();
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    body?.arrowStep(dir, repeat);
  },
  arrowRelease(): void {
    body?.arrowRelease();
  },
};

export function initPlaylistRiverSurface(): void {
  if (body !== null) return;
  body = createRoomBody({
    rootId: 'playlist-room',
    rootExtraClass: 'playlist-room',
    dotsId: 'playlist-room-dots',
    bodyOpenClass: 'playlist-room-open',
    singleHeading: true,
    hideDots: true,
    allowEmpty: true,
    emptyTitle: 'No songs yet',
    emptySub: 'Right-click any song to add it',
    menuMode: 'playlist',
    excludePlaylistId: () => playlistId,
    views: () => buildViewsFor(playlistId),
    initialViewKey: () => 'custom',
    viewLandingIndex: landingIndex,
    headingLeft: () => playlistName,
    fallbackAppearance,
    appearanceFor,
    returnFace: () => {
      const face = shelfSurface.centerFace();
      if (face === null) return null;
      return {
        artUrl: face.artUrl,
        initial: face.initial,
        palette: face.palette,
        weights: face.weights,
        ring: face.ring,
        glow: face.glow,
      };
    },
    homeViewKey: () => 'custom',
    emitOpened: () => {
      appBus.emit('playlist-river-opened', { playlistId: playlistId ?? '' });
    },
    emitClosing: () => {
      appBus.emit('playlist-river-closing', { playlistId: playlistId ?? '' });
    },
    emitClosed: () => {
      const id = playlistId ?? '';
      playlistId = null;
      playlistName = '';
      plIndices = [];
      appBus.emit('playlist-river-closed', { playlistId: id });
    },
    onLibraryChange: () => {
      if (body === null || playlistId === null) return null;
      const loaded = loadPlaylist(playlistId);
      if (loaded === null) return 'close';
      playlistName = loaded.name;
      plIndices = loaded.indices;
      if (ownReorder) {
        body.updateHeading();
        return null;
      }
      body.refreshInPlace([{ key: 'custom', label: '', tracks: loaded.tracks }]);
      return null;
    },
    onRemoveTrack: (_track, index) => {
      if (playlistId === null) return;
      const plIdx = plIndices[index];
      if (plIdx === undefined) return;
      void playlistsStore.removeTrack(playlistId, plIdx);
    },
    onReorder: (fromIdx, dropIdx) => {
      if (playlistId === null) return;
      const plFrom = plIndices[fromIdx];
      const plDrop = plIndices[dropIdx];
      if (plFrom === undefined || plDrop === undefined) return;
      const gap = plDrop > plFrom ? plDrop + 1 : plDrop;
      ownReorder = true;
      void playlistsStore.reorderTrack(playlistId, plFrom, gap).finally(() => {
        if (playlistId !== null) {
          const loaded = loadPlaylist(playlistId);
          if (loaded !== null) plIndices = loaded.indices;
        }
        ownReorder = false;
      });
    },
  });

  playlistsStore.onChange(() => {
    if (body === null || !body.isOpen() || playlistId === null) return;
    const loaded = loadPlaylist(playlistId);
    if (loaded === null) {
      body.close();
      return;
    }
    playlistName = loaded.name;
    plIndices = loaded.indices;
    if (ownReorder) {
      body.updateHeading();
      return;
    }
    body.refreshInPlace([{ key: 'custom', label: '', tracks: loaded.tracks }]);
  });

  const debugHook = {
    open: (id: string) => playlistRiverSurface.open(id),
    close: () => playlistRiverSurface.close(),
    isOpen: () => body?.probe.isOpen() ?? false,
    closing: () => body?.probe.closing() ?? false,
    phase: () => body?.probe.phase() ?? 'closed',
    playlistId: () => playlistId,
    name: () => playlistName,
    centerIndex: () => body?.probe.centerIndex() ?? 0,
    counterText: () => body?.probe.counterText() ?? '',
    titles: () => body?.probe.titles() ?? [],
    ids: () => body?.probe.ids() ?? [],
    headingText: () => body?.probe.headingText() ?? '',
    albumLabel: () => body?.probe.albumLabel() ?? '',
    playAll: () => playlistRiverSurface.playAll(),
    shuffleAll: () => playlistRiverSurface.shuffleAll(),
  };

  (window as unknown as { __playlistRoom?: unknown; __playlistRiver?: unknown }).__playlistRoom = debugHook;
  (window as unknown as { __playlistRiver?: unknown }).__playlistRiver = debugHook;
}
