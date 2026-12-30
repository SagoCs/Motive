import { appBus } from '../core/appBus';
import { mediaUrl, player } from '../core/player';
import { mostPlayed } from '../core/mostPlayed';
import { primaryOf } from '../core/searchIndex';
import { createRoomBody } from './roomBody';
import { shelfSurface } from './shelfSurface';
import type { RoomBody, RoomView, TrackAppearance } from './roomBody';
import type { IndexedTrack } from '../../shared/types';

const WORLD_SIZE = 25;

let body: RoomBody | null = null;

const topTracks = (): IndexedTrack[] => mostPlayed.top(WORLD_SIZE).map((item) => item.track);

const buildViews = (): RoomView[] => [{ key: 'orbit', label: '', tracks: topTracks() }];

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
  const app = appearanceFor(player.currentTrack ?? undefined);
  if (app !== undefined) return app;
  return { albumLabel: '', artUrl: null, initial: '', palette: null, weights: undefined, sig: 'orbit-fallback' };
};

export const mostPlayedRiverSurface = {
  open(): boolean {
    if (body === null) return false;
    const tracks = topTracks();
    if (tracks.length === 0) return false;
    const face = shelfSurface.centerFace();
    const entranceFace: TrackAppearance | null =
      face !== null
        ? {
            albumLabel: '',
            artUrl: face.artUrl,
            initial: face.initial,
            palette: face.palette,
            weights: face.weights,
            sig: `orbit-enter\u0001${face.artUrl ?? ''}\u0001${face.initial}`,
          }
        : null;
    return body.show({
      views: [{ key: 'orbit', label: '', tracks }],
      viewKey: 'orbit',
      startIdx: landingIndex(tracks),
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

export function initMostPlayedRiverSurface(): void {
  if (body !== null) return;
  body = createRoomBody({
    rootId: 'most-played-room',
    rootExtraClass: 'most-played-room',
    dotsId: 'most-played-room-dots',
    bodyOpenClass: 'most-played-room-open',
    singleHeading: true,
    hideDots: true,
    views: buildViews,
    initialViewKey: () => 'orbit',
    viewLandingIndex: landingIndex,
    headingLeft: () => 'In Orbit',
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
    homeViewKey: () => 'orbit',
    emitOpened: () => {
      appBus.emit('most-played-opened', {});
    },
    emitClosing: () => {
      appBus.emit('most-played-closing', {});
    },
    emitClosed: () => {
      appBus.emit('most-played-closed', {});
    },
    onLibraryChange: () => {
      if (topTracks().length === 0) return 'close';
      return 'refresh';
    },
  });

  mostPlayed.onChange(() => {
    if (body === null || !body.isOpen()) return;
    const tracks = topTracks();
    if (tracks.length === 0) {
      body.close();
      return;
    }
    body.refreshInPlace([{ key: 'orbit', label: '', tracks }]);
  });

  const debugHook = {
    open: () => mostPlayedRiverSurface.open(),
    close: () => mostPlayedRiverSurface.close(),
    isOpen: () => body?.probe.isOpen() ?? false,
    closing: () => body?.probe.closing() ?? false,
    phase: () => body?.probe.phase() ?? 'closed',
    centerIndex: () => body?.probe.centerIndex() ?? 0,
    counterText: () => body?.probe.counterText() ?? '',
    titles: () => body?.probe.titles() ?? [],
    ids: () => body?.probe.ids() ?? [],
    headingText: () => body?.probe.headingText() ?? '',
    albumLabel: () => body?.probe.albumLabel() ?? '',
    playAll: () => mostPlayedRiverSurface.playAll(),
    shuffleAll: () => mostPlayedRiverSurface.shuffleAll(),
  };

  (window as unknown as { __mostPlayed?: unknown; __inOrbitRoom?: unknown }).__mostPlayed = debugHook;
  (window as unknown as { __inOrbitRoom?: unknown }).__inOrbitRoom = debugHook;
}
