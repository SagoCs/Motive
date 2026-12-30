import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { primaryOf } from '../core/searchIndex';
import { fold } from '../core/fold';
import { createRoomBody } from './roomBody';
import { shelfSurface } from './shelfSurface';
import type { RoomBody, RoomView, TrackAppearance } from './roomBody';
import type { IndexedTrack } from '../../shared/types';

interface SongsAlbum {
  key: string;
  name: string;
  artist: string;
  artUrl: string | null;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  tracks: IndexedTrack[];
}

const PREFIX_ALBUM = 'songs-album:';
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

let body: RoomBody | null = null;
let sortKey: string = 'title';
let activeAlbum: SongsAlbum | null = null;
let albumsCache: SongsAlbum[] = [];
const albumRowMap = new Map<string, SongsAlbum>();
let lastSig: string | null = null;
let closeCalls = 0;
const flight: string[] = [];
const noteFlight = (what: string, ok: boolean): void => {
  flight.push(`${Math.round(performance.now())}ms ${what} ${ok ? 'ok' : 'refused'}`);
  if (flight.length > 80) flight.shift();
};

const SORTS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'title', label: 'Title A-Z' },
  { key: 'artist', label: 'Artist A-Z' },
  { key: 'albums', label: 'Albums' },
];

const makeAlbumRowTrack = (album: SongsAlbum): IndexedTrack => ({
  id: `${PREFIX_ALBUM}${album.key}`,
  absPath: `${PREFIX_ALBUM}${album.key}`,
  relPath: '',
  fileName: album.name,
  ext: '',
  sizeBytes: 0,
  mtimeMs: 0,
  title: album.name,
  artist: album.artist || null,
  albumArtist: null,
  album: album.name,
  trackNo: null,
  discNo: null,
  year: null,
  bpm: null,
  durationSec: null,
  artFile: null,
  palette: album.palette !== null ? [...album.palette] : null,
  paletteWeights: album.weights !== undefined ? [...album.weights] : undefined,
});

const buildAlbumsList = (tracks: IndexedTrack[]): SongsAlbum[] => {
  interface RawGroup {
    key: string;
    name: string;
    artist: string;
    members: Array<{ track: IndexedTrack; index: number }>;
  }
  const groups = new Map<string, RawGroup>();
  tracks.forEach((track, index) => {
    const rawAlbum = track.album !== null && track.album.trim() !== '' ? track.album.trim() : null;
    if (rawAlbum === null) return;
    const artist = (primaryOf(track) ?? track.artist ?? '').trim();
    const key = `${fold(rawAlbum)}\u0001${fold(artist)}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, name: rawAlbum, artist, members: [] };
      groups.set(key, group);
    }
    group.members.push({ track, index });
  });
  const list: SongsAlbum[] = [];
  for (const group of groups.values()) {
    const ordered = group.members
      .slice()
      .sort((a, b) => {
        const na = a.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        const nb = b.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        return na === nb ? a.index - b.index : na - nb;
      })
      .map((m) => m.track);
    const artTrack = ordered.find((t) => t.artFile !== null) ?? ordered[0];
    list.push({
      key: group.key,
      name: group.name,
      artist: group.artist,
      artUrl: artTrack?.artFile != null ? mediaUrl(artTrack.artFile) : null,
      palette: artTrack?.palette ?? null,
      weights: artTrack?.paletteWeights,
      tracks: ordered,
    });
  }
  const keyed = list.map((album) => ({
    album,
    nameKey: fold(album.name),
    artistKey: fold(album.artist),
  }));
  keyed.sort((a, b) => (a.nameKey !== b.nameKey ? cmpStr(a.nameKey, b.nameKey) : cmpStr(a.artistKey, b.artistKey)));
  return keyed.map((k) => k.album);
};

const libraryTracks = (): IndexedTrack[] => {
  const result = libraryStore.result;
  if (result === null || !result.ok) return [];
  return result.tracks;
};

const librarySig = (tracks: IndexedTrack[]): string =>
  tracks.map((t) => `${t.id}|${t.title}|${t.artFile ?? ''}|${t.palette?.join(',') ?? ''}`).join('\u0001');

const cmpStr = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

const titleKey = (track: IndexedTrack): string => fold(track.title ?? '');

const artistKey = (track: IndexedTrack): string => {
  const name = primaryOf(track) ?? track.artist ?? '';
  return name.trim() === '' ? '\uFFFF' : fold(name);
};

const albumRankOf = (tracks: IndexedTrack[], artistKeys: Map<string, string>): Map<string, number> => {
  interface AlbumGroup {
    year: number;
    first: number;
    members: Array<{ track: IndexedTrack; index: number }>;
  }
  const groups = new Map<string, AlbumGroup>();
  tracks.forEach((track, index) => {
    const raw = track.album !== null && track.album.trim() !== '' ? track.album.trim() : null;
    const artist = artistKeys.get(track.id) ?? '\uFFFF';
    const key = `${artist}\u0001${raw ?? ''}`;
    const year = track.year ?? -1;
    let group = groups.get(key);
    if (group === undefined) {
      group = { year, first: index, members: [] };
      groups.set(key, group);
    } else if (year > group.year) {
      group.year = year;
    }
    group.members.push({ track, index });
  });
  const rank = new Map<string, number>();
  const sorted = [...groups.values()].sort((a, b) => b.year - a.year || a.first - b.first);
  let next = 0;
  for (const group of sorted) {
    const ordered = group.members.slice().sort((a, b) => {
      const na = a.track.trackNo ?? Number.MAX_SAFE_INTEGER;
      const nb = b.track.trackNo ?? Number.MAX_SAFE_INTEGER;
      return na === nb ? a.index - b.index : na - nb;
    });
    for (const { track } of ordered) {
      rank.set(track.id, next);
      next += 1;
    }
  }
  return rank;
};

const buildViews = (): RoomView[] => {
  albumRowMap.clear();
  if (activeAlbum !== null) {
    return [{ key: 'album', label: activeAlbum.name, tracks: activeAlbum.tracks }];
  }
  const tracks = libraryTracks();
  const titleKeys = new Map<string, string>();
  const artistKeys = new Map<string, string>();
  const indexOf = new Map<string, number>();
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i]!;
    titleKeys.set(track.id, titleKey(track));
    artistKeys.set(track.id, artistKey(track));
    indexOf.set(track.id, i);
  }
  const ranks = albumRankOf(tracks, artistKeys);

  const byTitle = tracks.slice().sort((a, b) => {
    const ta = titleKeys.get(a.id) ?? '';
    const tb = titleKeys.get(b.id) ?? '';
    if (ta !== tb) return cmpStr(ta, tb);
    const aa = artistKeys.get(a.id) ?? '';
    const ab = artistKeys.get(b.id) ?? '';
    if (aa !== ab) return cmpStr(aa, ab);
    const ra = ranks.get(a.id) ?? 0;
    const rb = ranks.get(b.id) ?? 0;
    if (ra !== rb) return ra - rb;
    return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
  });

  const byArtist = tracks.slice().sort((a, b) => {
    const aa = artistKeys.get(a.id) ?? '';
    const ab = artistKeys.get(b.id) ?? '';
    if (aa !== ab) return cmpStr(aa, ab);
    const ra = ranks.get(a.id) ?? 0;
    const rb = ranks.get(b.id) ?? 0;
    if (ra !== rb) return ra - rb;
    const ta = titleKeys.get(a.id) ?? '';
    const tb = titleKeys.get(b.id) ?? '';
    if (ta !== tb) return cmpStr(ta, tb);
    return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
  });

  albumsCache = buildAlbumsList(tracks);
  const albumRows = albumsCache.map((album) => {
    const row = makeAlbumRowTrack(album);
    albumRowMap.set(row.id, album);
    return row;
  });

  return SORTS.map((sort) => {
    if (sort.key === 'title') return { key: sort.key, label: sort.label, tracks: byTitle };
    if (sort.key === 'artist') return { key: sort.key, label: sort.label, tracks: byArtist };
    return { key: sort.key, label: sort.label, tracks: albumRows, locked: albumRows.length === 0 };
  });
};

const landingIndex = (tracks: IndexedTrack[]): number => {
  const cur = player.currentTrack;
  if (cur !== null) {
    if (tracks[0]?.id.startsWith(PREFIX_ALBUM) === true) {
      const rawAlbum = cur.album !== null && cur.album.trim() !== '' ? cur.album.trim() : null;
      if (rawAlbum !== null) {
        const artist = (primaryOf(cur) ?? cur.artist ?? '').trim();
        const targetId = `${PREFIX_ALBUM}${fold(rawAlbum)}\u0001${fold(artist)}`;
        const idx = tracks.findIndex((t) => t.id === targetId);
        if (idx >= 0) return idx;
      }
      return 0;
    }
    const idx = tracks.findIndex((t) => t.id === cur.id);
    if (idx >= 0) return idx;
  }
  return 0;
};

const syncAlbumChrome = (viewKey?: string): void => {
  if (body === null) return;
  const inAlbum = activeAlbum !== null;
  body.setLevel2(inAlbum);
  body.setDotsHidden(inAlbum);
  const key = viewKey ?? body.activeViewKey() ?? sortKey;
  body.setActionsHidden(!inAlbum && key === 'albums');
};

const enterAlbum = (album: SongsAlbum): void => {
  if (body === null) return;
  activeAlbum = album;
  syncAlbumChrome('album');
  const nextViews = buildViews();
  body.setViews(nextViews);
  body.forceView('album', 0);
  body.updateHeading();
};

const exitAlbum = (): void => {
  if (body === null || activeAlbum === null) return;
  const prevKey = activeAlbum.key;
  activeAlbum = null;
  const nextViews = buildViews();
  const idx = Math.max(0, albumsCache.findIndex((a) => a.key === prevKey));
  const targetView = albumsCache.length > 0 ? 'albums' : 'title';
  sortKey = targetView;
  syncAlbumChrome(targetView);
  body.setViews(nextViews);
  body.forceView(targetView, targetView === 'albums' ? idx : 0);
  body.updateHeading();
};

const appearanceFor = (track: IndexedTrack | undefined): TrackAppearance | undefined => {
  if (track === undefined) return undefined;
  if (track.id.startsWith(PREFIX_ALBUM)) {
    const album = albumRowMap.get(track.id);
    if (album === undefined) return undefined;
    const countStr = plural(album.tracks.length, 'song');
    const captionSub = album.artist !== '' ? `${album.artist} · ${countStr}` : countStr;
    const initial = (album.name || '?').trim().charAt(0).toUpperCase() || '?';
    const sig = `album\u0001${album.key}\u0001${captionSub}\u0001${album.artUrl ?? ''}`;
    return {
      albumLabel: album.name,
      captionSub,
      artUrl: album.artUrl,
      initial,
      palette: album.palette,
      weights: album.weights,
      sig,
    };
  }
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
  return { albumLabel: '', artUrl: null, initial: '', palette: null, weights: undefined, sig: 'songs-fallback' };
};

const applySort = (key: string): boolean => {
  const ok = body?.probe.setView(key) ?? false;
  if (ok) sortKey = key;
  return ok;
};

export const songsRoomSurface = {
  open(): boolean {
    if (body === null) return false;
    activeAlbum = null;
    const views = buildViews();
    const total = views.reduce((acc, v) => acc + v.tracks.length, 0);
    if (total === 0) {
      noteFlight('songs open', false);
      return false;
    }
    const view = views.find((v) => v.key === sortKey && v.locked !== true) ?? views[0];
    if (view === undefined) {
      noteFlight('songs open', false);
      return false;
    }
    sortKey = view.key;
    lastSig = librarySig(libraryTracks());
    const ok = body.show({ views, viewKey: sortKey, startIdx: landingIndex(view.tracks) });
    if (ok) syncAlbumChrome(sortKey);
    noteFlight('songs open', ok);
    return ok;
  },
  back(): boolean {
    if (body === null || !body.isOpen()) return false;
    if (activeAlbum !== null) {
      exitAlbum();
      return true;
    }
    return this.close();
  },
  close(): boolean {
    const key = body?.activeViewKey();
    if (key !== null && key !== undefined && key !== 'album') sortKey = key;
    const did = body?.close() ?? false;
    if (did) closeCalls += 1;
    noteFlight('songs close', did);
    return did;
  },
  closeInstant(): void {
    const key = body?.activeViewKey();
    if (key !== null && key !== undefined && key !== 'album') sortKey = key;
    activeAlbum = null;
    body?.closeInstant();
  },
  isOpen(): boolean {
    return body?.isOpen() ?? false;
  },
  isLevel2(): boolean {
    return activeAlbum !== null;
  },
  activeFace(): { artUrl: string | null; initial: string } {
    return body?.activeFace() ?? { artUrl: null, initial: '' };
  },
  setHandoff(on: boolean): void {
    noteFlight(`songs handoff ${on ? 'on' : 'off'}`, true);
    body?.setHandoff(on);
  },
  revealFromHandoff(): void {
    noteFlight('songs reveal', true);
    body?.revealFromHandoff();
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    body?.arrowStep(dir, repeat);
  },
  arrowRelease(): void {
    body?.arrowRelease();
  },
  stepSort(dir: 1 | -1): void {
    body?.stepView(dir);
  },
  setSort(key: string): boolean {
    return applySort(key);
  },
  sortKey(): string {
    return sortKey;
  },
  glideToTrack(id: string): boolean {
    return body?.glideToTrack(id) ?? false;
  },
  activateCenter(): void {
    body?.activateCenter();
  },
  jumpToPlaying(): boolean {
    return body?.jumpToPlayingTrack() ?? false;
  },
  playAll(): void {
    body?.playAll();
  },
  shuffleAll(): void {
    body?.shuffleAll();
  },
  park(): void {
    body?.park();
  },
  unpark(): void {
    body?.unpark();
  },
};

export function initSongsRoomSurface(): void {
  if (body !== null) return;
  body = createRoomBody({
    rootId: 'songs-room',
    rootExtraClass: 'songs-room',
    dotsId: 'songs-sort-dots',
    bodyOpenClass: 'songs-room-open',
    views: buildViews,
    initialViewKey: () => sortKey,
    viewLandingIndex: landingIndex,
    headingLeft: () => (activeAlbum !== null ? activeAlbum.artist || 'Songs' : 'Songs'),
    fallbackAppearance,
    appearanceFor,
    hasRowMenu: (track) => !track.id.startsWith(PREFIX_ALBUM),
    noDblClickFor: (track) => track.id.startsWith(PREFIX_ALBUM),
    isRowPlaying: (track, current) => {
      if (!track.id.startsWith(PREFIX_ALBUM)) return false;
      const album = albumRowMap.get(track.id);
      return album !== undefined && album.tracks.some((t) => t.id === current.id);
    },
    onViewChange: (viewKey) => {
      if (viewKey !== 'album') sortKey = viewKey;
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
    // the dissolve hands the room back to the shelf's centered card: the
    // room's cover and colors melt to that square so card and square read as
    // one object on the way down (owner ruling 2026-12-11: Songs is always
    // on a song, and the shelf always has a centered card to receive it)
    returnFace: () => {
      shelfSurface.syncReturnArtistFromSongs();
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
    homeViewKey: () => null,
    emitOpened: () => {
      appBus.emit('songs-room-opened', {});
    },
    emitClosing: () => {
      appBus.emit('songs-room-closing', {});
    },
    emitClosed: () => {
      activeAlbum = null;
      albumRowMap.clear();
      body?.setLevel2(false);
      body?.setDotsHidden(false);
      body?.setActionsHidden(false);
      appBus.emit('songs-room-closed', {});
    },
    onLibraryChange: () => {
      if (body === null) return null;
      const tracks = libraryTracks();
      const sig = librarySig(tracks);
      if (sig === lastSig) return null;
      lastSig = sig;
      if (tracks.length === 0) return 'close';
      if (activeAlbum !== null) {
        const albums = buildAlbumsList(tracks);
        const refreshed = albums.find((a) => a.key === activeAlbum?.key);
        if (refreshed === undefined || refreshed.tracks.length === 0) {
          activeAlbum = null;
          const nextKey = albums.length > 0 ? 'albums' : 'title';
          sortKey = nextKey;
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

  (window as unknown as { __songsRoom?: unknown }).__songsRoom = {
    open: () => songsRoomSurface.open(),
    close: () => songsRoomSurface.close(),
    isOpen: () => songsRoomSurface.isOpen(),
    closing: () => body?.probe.closing() ?? false,
    closeCalls: () => closeCalls,
    flight: () => flight.join('\n'),
    sort: () => body?.activeViewKey() ?? null,
    setSort: (key: string) => applySort(key),
    sorts: () => SORTS.map((s) => s.key),
    labels: () => SORTS.map((s) => s.label),
    centerIndex: () => body?.probe.centerIndex() ?? 0,
    hoverIndex: () => body?.probe.hoverIndex() ?? null,
    counterText: () => body?.probe.counterText() ?? '',
    headingText: () => body?.probe.headingText() ?? '',
    albumLabel: () => body?.probe.albumLabel() ?? '',
    titles: () => body?.probe.titles() ?? [],
    ids: () => body?.probe.ids() ?? [],
    cardRect: () => body?.probe.cardRect() ?? null,
    captionRect: () => body?.probe.captionRect() ?? null,
    jumpToPlaying: () => songsRoomSurface.jumpToPlaying(),
    playAll: () => songsRoomSurface.playAll(),
    shuffleAll: () => songsRoomSurface.shuffleAll(),
    phase: () => body?.probe.phase() ?? 'closed',
  };
}
