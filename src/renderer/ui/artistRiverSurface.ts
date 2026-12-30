import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { primaryOf } from '../core/searchIndex';
import { playCounts } from '../core/playCounts';
import { createRoomBody } from './roomBody';
import { shelfSurface } from './shelfSurface';
import type { RoomBody, RoomView, TrackAppearance } from './roomBody';
import type { IndexedTrack } from '../../shared/types';

export type ArtistRoomMode = 'all' | 'albums' | 'most';

const PREFIX_ALBUM = 'artist-album:';
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const makeAlbumRowTrack = (album: ArtistAlbum): IndexedTrack => ({
  id: `${PREFIX_ALBUM}${album.rawAlbum ?? album.name}`,
  absPath: `${PREFIX_ALBUM}${album.rawAlbum ?? album.name}`,
  relPath: '',
  fileName: album.name,
  ext: '',
  sizeBytes: 0,
  mtimeMs: 0,
  title: album.name,
  artist: null,
  albumArtist: null,
  album: album.rawAlbum,
  trackNo: null,
  discNo: null,
  year: album.year > 0 ? album.year : null,
  bpm: null,
  durationSec: null,
  artFile: null,
  palette: album.palette !== null ? [...album.palette] : null,
  paletteWeights: album.weights !== undefined ? [...album.weights] : undefined,
});

interface ArtistAlbum {
  name: string;
  rawAlbum: string | null;
  year: number;
  artUrl: string | null;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  tracks: IndexedTrack[];
}

interface RawAlbumGroup {
  rawAlbum: string | null;
  year: number;
  first: number;
  artFile: string | null;
  faceTrack: IndexedTrack | undefined;
  tracks: IndexedTrack[];
}

interface ArtistSummary {
  tracks: IndexedTrack[];
  albums: ArtistAlbum[];
  trackAppearance: Map<string, TrackAppearance>;
  artUrl: string | null;
  initial: string;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
}

let body: RoomBody | null = null;
let summaryCache: ArtistSummary | null = null;
let artistName: string | null = null;
let dimAlbum: string | null = null;
let activeAlbum: ArtistAlbum | null = null;
let directAlbum = false;
let albumRowMap = new Map<string, ArtistAlbum>();
let mostList: IndexedTrack[] = [];
let lastFeedSig: string | null = null;
let closeCalls = 0;
const flight: string[] = [];
const noteFlight = (what: string, ok: boolean): void => {
  flight.push(`${Math.round(performance.now())}ms ${what} ${ok ? 'ok' : 'refused'}`);
  if (flight.length > 80) flight.shift();
};

const openArtistRiver = (name: string, opts?: { dimToAlbum?: string; focusTrackId?: string; seatedFromRoom?: boolean; autoPlay?: boolean }): boolean => {
  if (body === null) return false;
  const summary = buildArtistSummary(name);
  if (summary.tracks.length === 0) return false;
  summaryCache = summary;
  artistName = name;
  mostList = computeMostList(summary.tracks);
  dimAlbum = opts?.dimToAlbum ?? null;
  activeAlbum = null;
  directAlbum = false;
  lastFeedSig = feedSig(summary.tracks);
  let startViewKey = 'all';
  let startIdx = resolveInitialIndex(summary, opts);
  if (opts?.dimToAlbum !== undefined && opts.dimToAlbum.trim() !== '') {
    const target = opts.dimToAlbum.trim();
    const matched = summary.albums.find((a) => a.rawAlbum !== null && (a.rawAlbum === target || a.name === target));
    if (matched !== undefined) {
      activeAlbum = matched;
      directAlbum = true;
      startViewKey = 'album';
      startIdx = 0;
    }
  }
  if (opts?.autoPlay === true) {
    const list = activeAlbum !== null ? activeAlbum.tracks : summary.tracks;
    const track = list[startIdx];
    if (track !== undefined) {
      if (player.currentTrack?.id !== track.id) {
        player.setContext(list, startIdx);
      } else if (!player.playing) {
        player.play();
      }
    }
  }
  const leadFace = activeAlbum ?? null;
  const entranceFace: TrackAppearance = {
    albumLabel: leadFace?.name ?? summary.albums[0]?.name ?? '',
    artUrl: leadFace?.artUrl ?? summary.artUrl,
    initial: summary.initial,
    palette: leadFace?.palette ?? summary.palette,
    weights: leadFace?.weights ?? summary.weights,
    sig: `entrance\u0001${leadFace?.artUrl ?? summary.artUrl ?? ''}`,
  };
  const ok = body.show({
    views: buildViews(),
    viewKey: startViewKey,
    startIdx,
    entranceFace,
    crossfadeToViewFace: true,
    seatedFromRoom: opts?.seatedFromRoom,
  });
  if (ok) {
    syncAlbumChrome(startViewKey);
  }
  return ok;
};

const feedSig = (tracks: IndexedTrack[]): string =>
  tracks
    .map((t) => `${t.id}|${t.title}|${t.album ?? ''}|${t.artFile ?? ''}|${t.palette?.join(',') ?? ''}`)
    .join('\u0001');

const buildArtistSummary = (name: string): ArtistSummary => {
  const result = libraryStore.result;
  const collected: IndexedTrack[] = [];
  if (result !== null && result.ok) {
    for (const track of result.tracks) {
      const primary = primaryOf(track);
      if (primary !== null && primary.trim() !== '' && primary === name) collected.push(track);
    }
  }
  const albumMap = new Map<string, RawAlbumGroup>();
  collected.forEach((track, index) => {
    const raw = track.album !== null && track.album.trim() !== '' ? track.album.trim() : null;
    const key = raw ?? '';
    const year = track.year ?? -1;
    let group = albumMap.get(key);
    if (group === undefined) {
      group = { rawAlbum: raw, year, first: index, artFile: track.artFile, faceTrack: track, tracks: [] };
      albumMap.set(key, group);
    } else if (year > group.year) {
      group.year = year;
      group.artFile = track.artFile;
      group.faceTrack = track;
    }
    group.tracks.push(track);
  });
  const sortedGroups = [...albumMap.values()].sort((a, b) => b.year - a.year || a.first - b.first);
  const albums: ArtistAlbum[] = [];
  const ordered: IndexedTrack[] = [];
  const initial = name.charAt(0).toUpperCase();
  for (const group of sortedGroups) {
    const tracks = group.tracks
      .map((track, index) => ({ track, index }))
      .sort((a, b) => {
        const na = a.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        const nb = b.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        return na === nb ? a.index - b.index : na - nb;
      })
      .map(({ track }) => track);
    for (const track of tracks) ordered.push(track);
    const artTrack = tracks.find((t) => t.artFile !== null) ?? group.faceTrack;
    const palette = artTrack?.palette ?? null;
    const weights = artTrack?.paletteWeights;
    albums.push({
      name: group.rawAlbum ?? 'Single',
      rawAlbum: group.rawAlbum,
      year: group.year,
      artUrl: artTrack?.artFile != null ? mediaUrl(artTrack.artFile) : null,
      palette,
      weights,
      tracks,
    });
  }
  const lead = albums[0] ?? null;
  const fallbackArt = lead?.artUrl ?? null;
  const fallbackPalette = lead?.palette ?? null;
  const fallbackWeights = lead?.weights;

  const trackAppearance = new Map<string, TrackAppearance>();
  for (const album of albums) {
    for (const track of album.tracks) {
      const hasOwnAlbum = album.rawAlbum !== null;
      const ownArt = track.artFile !== null ? mediaUrl(track.artFile) : null;
      const artUrl = hasOwnAlbum ? (album.artUrl ?? ownArt ?? fallbackArt) : (ownArt ?? album.artUrl ?? fallbackArt);
      const palette = hasOwnAlbum
        ? (album.palette ?? track.palette ?? fallbackPalette)
        : (track.palette ?? album.palette ?? fallbackPalette);
      const weights = hasOwnAlbum
        ? (album.palette !== null ? album.weights : track.paletteWeights ?? fallbackWeights)
        : (track.palette !== null ? track.paletteWeights : album.weights ?? fallbackWeights);
      const albumLabel = album.rawAlbum ?? 'Single';
      const sig = `${albumLabel}\u0001${artUrl ?? ''}\u0001${palette?.join(',') ?? ''}`;
      trackAppearance.set(track.id, {
        albumLabel,
        artUrl,
        initial,
        palette,
        weights,
        sig,
      });
    }
  }

  return {
    tracks: ordered,
    albums,
    trackAppearance,
    artUrl: fallbackArt,
    initial,
    palette: fallbackPalette,
    weights: fallbackWeights,
  };
};

const computeMostList = (tracks: readonly IndexedTrack[]): IndexedTrack[] =>
  tracks
    .filter((t) => playCounts.count(t.id) > 0)
    .sort((a, b) => {
      const ca = playCounts.count(a.id);
      const cb = playCounts.count(b.id);
      if (cb !== ca) return cb - ca;
      return playCounts.lastMs(b.id) - playCounts.lastMs(a.id);
    })
    .slice(0, 25);

const taggedAlbums = (): ArtistAlbum[] =>
  (summaryCache?.albums ?? []).filter((a) => a.rawAlbum !== null);

const syncAlbumChrome = (viewKey?: string): void => {
  if (body === null) return;
  const inAlbum = activeAlbum !== null;
  body.setLevel2(inAlbum);
  body.setDotsHidden(inAlbum);
  const key = viewKey ?? body.activeViewKey() ?? 'all';
  body.setActionsHidden(!inAlbum && key === 'albums');
};

const enterAlbum = (album: ArtistAlbum): void => {
  if (body === null) return;
  activeAlbum = album;
  directAlbum = false;
  syncAlbumChrome('album');
  const nextViews = buildViews();
  body.setViews(nextViews);
  body.forceView('album', 0);
  body.updateHeading();
};

const exitAlbum = (): void => {
  if (body === null || activeAlbum === null) return;
  const prevRaw = activeAlbum.rawAlbum;
  activeAlbum = null;
  directAlbum = false;
  const nextViews = buildViews();
  const albums = taggedAlbums();
  const idx = prevRaw !== null ? Math.max(0, albums.findIndex((a) => a.rawAlbum === prevRaw)) : 0;
  const targetView = albums.length > 0 ? 'albums' : 'all';
  syncAlbumChrome(targetView);
  body.setViews(nextViews);
  body.forceView(targetView, targetView === 'albums' ? idx : 0);
  body.updateHeading();
};

const buildViews = (): RoomView[] => {
  albumRowMap.clear();
  if (activeAlbum !== null) {
    return [{ key: 'album', label: activeAlbum.name, tracks: activeAlbum.tracks }];
  }
  const views: RoomView[] = [{ key: 'all', label: 'All Songs', tracks: summaryCache?.tracks ?? [] }];
  const albums = taggedAlbums();
  if (albums.length > 0) {
    const albumTracks = albums.map((album) => {
      const row = makeAlbumRowTrack(album);
      albumRowMap.set(row.id, album);
      return row;
    });
    views.push({ key: 'albums', label: 'Albums', tracks: albumTracks });
  }
  views.push({ key: 'most', label: 'Top Songs', tracks: mostList, locked: mostList.length === 0 });
  return views;
};

const resolveInitialIndex = (
  summary: ArtistSummary,
  opts?: { dimToAlbum?: string; focusTrackId?: string },
): number => {
  if (opts?.focusTrackId !== undefined) {
    const idx = summary.tracks.findIndex((t) => t.id === opts.focusTrackId);
    if (idx >= 0) return idx;
  }
  if (opts?.dimToAlbum !== undefined && opts.dimToAlbum.trim() !== '') {
    const target = opts.dimToAlbum.trim();
    const album = summary.albums.find((a) => a.rawAlbum === target || a.name === target);
    const firstTrack = album?.tracks[0];
    if (firstTrack !== undefined) {
      const idx = summary.tracks.findIndex((t) => t.id === firstTrack.id);
      if (idx >= 0) return idx;
    }
  }
  const playingId = player.currentTrack?.id ?? null;
  if (playingId !== null) {
    const idx = summary.tracks.findIndex((t) => t.id === playingId);
    if (idx >= 0) return idx;
  }
  return 0;
};

export const artistRiverSurface = {
  prebuild(name: string): boolean {
    const summary = buildArtistSummary(name);
    if (summary.tracks.length === 0 || body === null) return false;
    summaryCache = summary;
    artistName = name;
    mostList = computeMostList(summary.tracks);
    body.primeEntrance({ views: buildViews(), viewKey: 'all', startIdx: resolveInitialIndex(summary) });
    return true;
  },
  open(name: string, opts?: { dimToAlbum?: string; focusTrackId?: string; seatedFromRoom?: boolean; autoPlay?: boolean }): boolean {
    const ok = openArtistRiver(name, opts);
    noteFlight('artist open', ok);
    return ok;
  },
  openDim(name: string, album: string): boolean {
    return this.open(name, { dimToAlbum: album });
  },
  removeDim(): boolean {
    if (dimAlbum === null) return false;
    dimAlbum = null;
    return true;
  },
  albumStep(dir: 1 | -1, _repeat = false): void {
    body?.stepView(dir);
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    body?.arrowStep(dir, repeat);
  },
  glideToTrack(id: string): boolean {
    return body?.glideToTrack(id) ?? false;
  },
  arrowRelease(): void {
    body?.arrowRelease();
  },
  activateCenter(): void {
    body?.activateCenter();
  },
  back(): boolean {
    if (body === null || !body.isOpen()) return false;
    if (activeAlbum !== null && !directAlbum) {
      exitAlbum();
      return true;
    }
    return this.close();
  },
  close(): boolean {
    closeCalls += 1;
    const did = body?.close() ?? false;
    noteFlight('artist close', did);
    return did;
  },
  closeInstant(): void {
    activeAlbum = null;
    directAlbum = false;
    dimAlbum = null;
    body?.closeInstant();
  },
  playAll(): void {
    body?.playAll();
  },
  shuffleAll(): void {
    body?.shuffleAll();
  },
  isOpen(): boolean {
    return body?.isOpen() ?? false;
  },
  isLevel2(): boolean {
    return activeAlbum !== null;
  },
  activeName(): string | null {
    return body?.isOpen() === true ? artistName : null;
  },
  activeFace(): { artUrl: string | null; initial: string } {
    return body?.activeFace() ?? { artUrl: null, initial: '' };
  },
  setHandoff(on: boolean): void {
    noteFlight(`artist handoff ${on ? 'on' : 'off'}`, true);
    body?.setHandoff(on);
  },
  revealFromHandoff(): void {
    noteFlight('artist reveal', true);
    body?.revealFromHandoff();
  },
  park(): void {
    body?.park();
  },
  unpark(): void {
    body?.unpark();
  },
};

export function initArtistRiverSurface(): void {
  if (body !== null) return;
  body = createRoomBody({
    rootId: 'artist-room',
    dotsId: 'artist-mode-dots',
    bodyOpenClass: 'artist-room-open',
    views: buildViews,
    initialViewKey: () => 'all',
    viewLandingIndex: (tracks) => {
      const cur = player.currentTrack;
      if (cur !== null) {
        if (tracks[0]?.id.startsWith(PREFIX_ALBUM) === true) {
          const rawAlbum = cur.album !== null && cur.album.trim() !== '' ? cur.album.trim() : null;
          if (rawAlbum !== null) {
            const targetId = `${PREFIX_ALBUM}${rawAlbum}`;
            const idx = tracks.findIndex((t) => t.id === targetId);
            if (idx >= 0) return idx;
          }
          return 0;
        }
        const idx = tracks.findIndex((t) => t.id === cur.id);
        if (idx >= 0) return idx;
      }
      return 0;
    },
    headingLeft: () => artistName ?? '',
    fallbackAppearance: () => ({
      albumLabel: summaryCache?.albums[0]?.name ?? '',
      artUrl: summaryCache?.artUrl ?? null,
      initial: summaryCache?.initial ?? '',
      palette: summaryCache?.palette ?? null,
      weights: summaryCache?.weights,
      sig: `summary\u0001${summaryCache?.artUrl ?? ''}\u0001${summaryCache?.palette?.join(',') ?? ''}`,
    }),
    appearanceFor: (track) => {
      if (track === undefined || summaryCache === null) return undefined;
      if (track.id.startsWith(PREFIX_ALBUM)) {
        const album = albumRowMap.get(track.id);
        if (album === undefined) return undefined;
        const countStr = plural(album.tracks.length, 'song');
        const captionSub = album.year > 0 ? `${album.year} · ${countStr}` : countStr;
        return {
          albumLabel: album.name,
          captionSub,
          artUrl: album.artUrl,
          initial: summaryCache.initial,
          palette: album.palette ?? summaryCache.palette,
          weights: album.palette !== null ? album.weights : summaryCache.weights,
          sig: `album\u0001${album.name}\u0001${captionSub}\u0001${album.artUrl ?? ''}`,
        };
      }
      return summaryCache.trackAppearance.get(track.id);
    },
    hasRowMenu: (track) => !track.id.startsWith(PREFIX_ALBUM),
    noDblClickFor: (track) => track.id.startsWith(PREFIX_ALBUM),
    isRowPlaying: (track, current) => {
      if (!track.id.startsWith(PREFIX_ALBUM)) return false;
      const album = albumRowMap.get(track.id);
      return album !== undefined && album.tracks.some((t) => t.id === current.id);
    },
    onViewChange: (viewKey) => {
      syncAlbumChrome(viewKey);
    },
    onRowActivate: (track) => {
      if (track.id.startsWith(PREFIX_ALBUM)) {
        const album = albumRowMap.get(track.id);
        if (album !== undefined) enterAlbum(album);
        return true;
      }
      return false;
    },
    returnFace: () => {
      const shelfFace = shelfSurface.centerFace();
      if (shelfFace !== null) {
        return {
          artUrl: shelfFace.artUrl,
          initial: shelfFace.initial,
          palette: shelfFace.palette,
          weights: shelfFace.weights,
          ring: shelfFace.ring,
          glow: shelfFace.glow,
        };
      }
      if (summaryCache === null) return null;
      return {
        artUrl: summaryCache.artUrl,
        initial: summaryCache.initial,
        palette: summaryCache.palette,
        weights: summaryCache.weights,
      };
    },
    homeViewKey: () => 'all',
    emitOpened: () => {
      appBus.emit('artist-river-opened', { artist: artistName ?? '' });
    },
    emitClosing: () => {
      appBus.emit('artist-river-closing', { artist: artistName ?? '' });
    },
    emitClosed: () => {
      const name = artistName ?? '';
      dimAlbum = null;
      activeAlbum = null;
      directAlbum = false;
      albumRowMap.clear();
      artistName = null;
      summaryCache = null;
      mostList = [];
      body?.setLevel2(false);
      body?.setDotsHidden(false);
      body?.setActionsHidden(false);
      appBus.emit('artist-river-closed', { artist: name });
    },
    onPlayCounts: () => {
      if (summaryCache === null || artistName === null || body === null) return;
      mostList = computeMostList(summaryCache.tracks);
      body.setViews(buildViews());
      if (body.activeViewKey() === 'most') {
        if (mostList.length === 0) body.forceView('all', 0);
        else body.rerenderCentered();
      }
    },
    onLibraryChange: () => {
      if (summaryCache === null || artistName === null || body === null) return null;
      const summary = buildArtistSummary(artistName);
      const sig = feedSig(summary.tracks);
      if (sig === lastFeedSig) return null;
      lastFeedSig = sig;
      if (summary.tracks.length === 0) return 'close';
      summaryCache = summary;
      mostList = computeMostList(summary.tracks);
      if (activeAlbum !== null) {
        const refreshed = summary.albums.find((a) => a.rawAlbum === activeAlbum?.rawAlbum);
        if (refreshed === undefined || refreshed.tracks.length === 0) {
          if (directAlbum) return 'close';
          activeAlbum = null;
          const nextKey = summary.albums.length > 0 ? 'albums' : 'all';
          syncAlbumChrome(nextKey);
          body.setViews(buildViews());
          body.forceView(nextKey, 0);
          return null;
        }
        activeAlbum = refreshed;
      }
      body.setViews(buildViews());
      return 'refresh';
    },
  });

  (window as unknown as { __artistRiver?: unknown }).__artistRiver = {
    open: (target: string) => artistRiverSurface.open(target),
    close: () => artistRiverSurface.close(),
    isOpen: () => artistRiverSurface.isOpen(),
    closing: () => body?.probe.closing() ?? false,
    closeCalls: () => closeCalls,
    flight: () => flight.join('\n'),
    dimAlbum: () => dimAlbum,
    openDim: (target: string, album: string) => artistRiverSurface.openDim(target, album),
    removeDim: () => artistRiverSurface.removeDim(),
    arrowStep: (dir: 1 | -1, repeat = false) => artistRiverSurface.arrowStep(dir, repeat),
    arrowRelease: () => artistRiverSurface.arrowRelease(),
    albumStep: (dir: 1 | -1) => artistRiverSurface.albumStep(dir),
    activateCenter: () => artistRiverSurface.activateCenter(),
    artist: () => artistName,
    mode: () => body?.activeViewKey() ?? null,
    setMode: (next: string) => body?.probe.setView(next),
    albumCount: () => summaryCache?.albums.length ?? 0,
    centerIndex: () => body?.probe.centerIndex() ?? 0,
    hoverIndex: () => body?.probe.hoverIndex() ?? null,
    albumLabel: () => body?.probe.albumLabel() ?? '',
    counterText: () => body?.probe.counterText() ?? '',
    jumpToPlaying: () => body?.probe.jumpToPlaying() ?? false,
    playAll: () => artistRiverSurface.playAll(),
    shuffleAll: () => artistRiverSurface.shuffleAll(),
    titles: () => body?.probe.titles() ?? [],
    allTitles: () => summaryCache?.tracks.map((t) => t.title) ?? [],
    ids: () => body?.probe.ids() ?? [],
    albums: () => summaryCache?.albums.map((a) => a.name) ?? [],
    years: () => summaryCache?.tracks.map((t) => t.year) ?? [],
    trackNos: () => summaryCache?.tracks.map((t) => t.trackNo) ?? [],
    cardRect: () => body?.probe.cardRect() ?? null,
    captionRect: () => body?.probe.captionRect() ?? null,
    headingText: () => body?.probe.headingText() ?? '',
    phase: () => body?.probe.phase() ?? 'closed',
  };
}
