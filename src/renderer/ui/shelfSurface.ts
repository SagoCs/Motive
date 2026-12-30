import '../styles/shelf.css';
import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { primaryOf } from '../core/searchIndex';
import { playlistsStore } from '../core/playlistsStore';
import { playCounts } from '../core/playCounts';
import { fold } from '../core/fold';
import { shakeReject } from '../core/dom';
import { mark } from '../core/bootMarks';
import { uiTheme } from '../core/uiTheme';
import { deriveAccent, deriveArtistRoom, deriveSecondaryAccent } from '../core/palette';
import { removePlaylist, libraryForgetArtist, libraryDeleteArtist } from '../core/songActions';
import { buildStarfield } from './starfield';
import { createShelf, SHELF_MOST_PLAYED_ID } from './shelf';
import type { ShelfEntry, ShelfRegion } from './shelf';
import { artistRiverSurface } from './artistRiverSurface';
import { songsRoomSurface } from './songsRoomSurface';
import { playlistRiverSurface } from './playlistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { mostPlayed } from '../core/mostPlayed';
import { cachedMosaicFace, mosaicFace } from '../core/mosaicFace';
import { queueRiverSurface } from './queueRiverSurface';
import type { IndexedTrack, LibraryResult } from '../../shared/types';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const RULER_LETTERS: string[] = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];
const SCENE_CONTEXT_COOLDOWN_MS = 400;
type SceneFocus = 'rename' | 'delete' | 'close';
const SCENE_ORDER: readonly SceneFocus[] = ['rename', 'delete', 'close'];

type Lens = 'artists' | 'playlists';

interface FaceTone {
  palette: string[] | null;
  weights: number[] | undefined;
}

let shelf: ReturnType<typeof createShelf> | null = null;
let browserVisible = false;
let artistRiverOpen = false;
let playlistRiverOpen = false;
let songsRoomOpen = false;
let searchRoomOpen = false;
let queueRoomOpen = false;
let mostPlayedOpen = false;
let settingsOpen = false;
let overlayOpen = false;
let active = false;
let lens: Lens = 'artists';
let selectedId: string | null = null;
let artistEntries: ShelfEntry[] = [];
let artistTones = new Map<string, FaceTone>();
let artistLetters = new Map<string, string>();
let artistAwake = new Set<string>();
let artistsDirty = true;
let playlistEntries: ShelfEntry[] = [];
let playlistTones = new Map<string, FaceTone>();
let playlistLetters = new Map<string, string>();
let playlistAwake = new Set<string>();
let playlistsDirty = true;
let playlistBuildGen = 0;
let worldTone: FaceTone | null = null;
let litLetters = new Set<string>();
let rulerKeys = new Map<string, HTMLButtonElement>();
let lensBeforeSongs: Lens | null = null;
let trackIdBeforeSongs: string | null = null;
let commitPending = false;
let sceneOpen = false;
let sceneId: string | null = null;
let sceneIdx = -1;
let sceneFocus: SceneFocus | null = null;
let sceneMode: 'playlist' | 'artist' = 'playlist';
let manageBarEl: HTMLDivElement | null = null;
let manageSubEl: HTMLDivElement | null = null;
let renameEl: HTMLButtonElement | null = null;
let deleteEl: HTMLButtonElement | null = null;
let closeEl: HTMLButtonElement | null = null;
let deleteArmed = false;
let suppressNextTap = false;
let inlineRenameInput: HTMLInputElement | null = null;
let inlineRenameField: HTMLDivElement | null = null;
let inlineRenameActive = false;
let departWordEl: HTMLDivElement | null = null;
let dissolveTimers = new Map<string, number>();
let departure: { cut: () => void } | null = null;
let shelfStale = false;
let abandonedDepart: { id: string; idx: number } | null = null;
let renameTargetId: string | null = null;
let originalName = '';
let lastContextAt = -SCENE_CONTEXT_COOLDOWN_MS;
let lastTapId: string | null = null;
let contextLog: Array<{ at: number; id: string; took: string; open: boolean }> = [];
let lensNav: HTMLElement | null = null;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const toneOf = (track: IndexedTrack | undefined): FaceTone => ({
  palette: track?.palette ?? null,
  weights: track?.paletteWeights,
});

const byName = (a: string, b: string): number => {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return la === lb ? (a < b ? -1 : a > b ? 1 : 0) : la < lb ? -1 : 1;
};

const letterOf = (name: string): string => {
  const folded = fold(name.trim());
  const ch = (folded.charAt(0) || '#').toUpperCase();
  return ch >= 'A' && ch <= 'Z' ? ch : '#';
};

const entryLetterOf = (entry: ShelfEntry): string => {
  const map = lens === 'artists' ? artistLetters : playlistLetters;
  return map.get(entry.id) ?? letterOf(entry.name);
};

const awakeLetters = (): Set<string> => (lens === 'artists' ? artistAwake : playlistAwake);

const realEntries = (): ShelfEntry[] =>
  allEntriesForLens().filter((e) => e.id !== SHELF_MOST_PLAYED_ID);

const vaultState = (): 'none' | 'empty' | 'filled' => {
  const r = libraryStore.result;
  if (r === null || !r.ok || r.roots.length === 0) return 'none';
  return r.tracks.length === 0 ? 'empty' : 'filled';
};

const buildArtistEntries = (): void => {
  artistsDirty = false;
  const result = libraryStore.result;
  artistEntries = [];
  artistTones = new Map();
  artistLetters = new Map();
  artistAwake = new Set();
  if (result === null || !result.ok) return;
  interface AlbumFace {
    year: number;
    artFile: string | null;
    track: IndexedTrack | undefined;
  }
  const groups = new Map<
    string,
    { songs: number; albums: Map<string, AlbumFace> }
  >();
  for (const track of result.tracks) {
    const name = primaryOf(track);
    if (name === null || name.trim() === '') continue;
    let g = groups.get(name);
    if (g === undefined) {
      g = { songs: 0, albums: new Map() };
      groups.set(name, g);
    }
    g.songs += 1;
    const albumKey = track.album !== null && track.album.trim() !== '' ? track.album : '';
    const year = track.year ?? -1;
    const face = g.albums.get(albumKey);
    if (face === undefined) {
      g.albums.set(albumKey, { year, artFile: track.artFile, track });
    } else if (year > face.year) {
      face.year = year;
      face.artFile = track.artFile;
      face.track = track;
    }
  }
  const keyed = [...groups.keys()].map((name) => {
    const letter = letterOf(name);
    return { name, letter, bucket: letter === '#' ? 1 : 0, lower: name.toLowerCase() };
  });
  keyed.sort((a, b) => a.bucket - b.bucket || (a.lower === b.lower ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.lower < b.lower ? -1 : 1));
  for (const { name, letter } of keyed) {
    const g = groups.get(name);
    if (g === undefined) continue;
    let face: AlbumFace | null = null;
    for (const album of g.albums.values()) {
      if (face === null || album.year > face.year) face = album;
    }
    const tone = toneOf(face?.track);
    const entry: ShelfEntry = {
      id: `artist:${name}`,
      name,
      ledger: `${plural(g.albums.size, 'album')} · ${plural(g.songs, 'song')}`,
      art: face?.artFile != null ? mediaUrl(face.artFile) : null,
      initial: name.charAt(0).toUpperCase(),
    };
    artistEntries.push(entry);
    artistTones.set(entry.id, tone);
    artistLetters.set(entry.id, letter);
    artistAwake.add(letter);
  }
};

const playlistDuration = (resolved: ReturnType<typeof playlistsStore.resolve>): string => {
  const total = resolved.reduce(
    (acc, r) => ('track' in r && r.track.durationSec !== null ? acc + r.track.durationSec : acc),
    0,
  );
  if (total <= 0) return '';
  const mins = Math.round(total / 60);
  return mins >= 60 ? `${Math.floor(mins / 60)} hr ${mins % 60} min` : mins >= 1 ? `${mins} min` : '<1 min';
};

const buildPlaylistEntries = (): void => {
  playlistsDirty = false;
  const myGen = ++playlistBuildGen;
  playlistEntries = [];
  playlistTones = new Map();
  playlistLetters = new Map();
  playlistAwake = new Set();
  const faceJobs: Promise<void>[] = [];
  let facesReady = false;
  const keyed = playlistsStore.listReadonly().map((pl) => {
    const letter = letterOf(pl.name);
    return { pl, letter, bucket: letter === '#' ? 1 : 0, lower: pl.name.toLowerCase() };
  });
  keyed.sort((a, b) => a.bucket - b.bucket || (a.lower === b.lower ? (a.pl.name < b.pl.name ? -1 : a.pl.name > b.pl.name ? 1 : 0) : a.lower < b.lower ? -1 : 1));
  for (const { pl, letter } of keyed) {
    const resolved = playlistsStore.resolve(pl.tracks);
    const tracks = resolved.flatMap((r) => ('track' in r ? [r.track] : []));
    const first = tracks[0];
    const tone = toneOf(first);
    const dur = playlistDuration(resolved);
    const cached = cachedMosaicFace(tracks);
    const entry: ShelfEntry = {
      id: `playlist:${pl.id}`,
      name: pl.name,
      ledger: tracks.length === 0 ? '' : dur !== '' ? `${plural(tracks.length, 'song')} · ${dur}` : plural(tracks.length, 'song'),
      art: cached?.url ?? (first?.artFile != null ? mediaUrl(first.artFile) : null),
      initial: pl.name.charAt(0).toUpperCase(),
      ref: pl.id,
    };
    playlistEntries.push(entry);
    playlistTones.set(entry.id, tone);
    playlistLetters.set(entry.id, letter);
    playlistAwake.add(letter);
    if (cached === null || cached.url === null) {
      faceJobs.push(
        mosaicFace(tracks).then((face) => {
          if (myGen !== playlistBuildGen || face.url === null) return;
          const seat = playlistEntries.find((e) => e.id === entry.id);
          if (seat === undefined || seat.art === face.url) return;
          seat.art = face.url;
          facesReady = true;
        }),
      );
    }
  }
  const top = mostPlayed.top(25).map((i) => i.track);
  if (top.length > 0) {
    const cachedFace = cachedMosaicFace(top);
    const topArt = top.find((t) => t.artFile !== null)?.artFile ?? null;
    const entry: ShelfEntry = {
      id: SHELF_MOST_PLAYED_ID,
      name: 'In Orbit',
      ledger: 'Your top songs',
      art: cachedFace?.url ?? (topArt !== null ? mediaUrl(topArt) : null),
      initial: '',
    };
    let at = playlistEntries.length;
    for (let i = 0; i < playlistEntries.length; i++) {
      if (byName('In Orbit', playlistEntries[i]!.name) < 0) {
        at = i;
        break;
      }
    }
    playlistEntries.splice(at, 0, entry);
    playlistTones.set(SHELF_MOST_PLAYED_ID, toneOf(top[0]));
    if (cachedFace === null || cachedFace.url === null) {
      faceJobs.push(
        mosaicFace(top).then((face) => {
          if (myGen !== playlistBuildGen || face.url === null) return;
          const seat = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
          if (seat === undefined || seat.art === face.url) return;
          seat.art = face.url;
          facesReady = true;
        }),
      );
    }
  }
  if (faceJobs.length > 0) {
    void Promise.all(faceJobs).then(() => {
      if (myGen !== playlistBuildGen || !facesReady || lens !== 'playlists') return;
      if (commitPending || sceneOpen || inlineRenameActive || departure !== null) {
        shelfStale = true;
        return;
      }
      const entries = currentEntries();
      const keepId = entries[shelf?.centerIndex() ?? -1]?.id ?? selectedId;
      const kept = keepId === null ? -1 : entries.findIndex((e) => e.id === keepId);
      applyEntries(kept >= 0 ? kept : undefined);
    });
  }
};

let playlistPrewarmTimer = 0;
let playlistPrewarmGen = 0;

const schedulePlaylistMosaicPrewarm = (delayMs = 1200): void => {
  ++playlistPrewarmGen;
  if (playlistPrewarmTimer !== 0) {
    window.clearTimeout(playlistPrewarmTimer);
    playlistPrewarmTimer = 0;
  }
  const myGen = playlistPrewarmGen;
  playlistPrewarmTimer = window.setTimeout(() => {
    playlistPrewarmTimer = 0;
    if (myGen !== playlistPrewarmGen || document.hidden || vaultState() !== 'filled') return;
    const queue: IndexedTrack[][] = [];
    const top = mostPlayed.top(25).map((i) => i.track);
    if (top.length > 0 && cachedMosaicFace(top) === null) queue.push(top);
    for (const pl of playlistsStore.listReadonly()) {
      const tracks = playlistsStore.liveTracks(pl.tracks);
      if (tracks.length > 0 && cachedMosaicFace(tracks) === null) queue.push(tracks);
    }
    if (queue.length === 0) return;
    let cursor = 0;
    const pump = (): void => {
      playlistPrewarmTimer = 0;
      if (myGen !== playlistPrewarmGen || document.hidden) return;
      while (cursor < queue.length && cachedMosaicFace(queue[cursor]!) !== null) cursor += 1;
      if (cursor >= queue.length) return;
      const tracks = queue[cursor++]!;
      void mosaicFace(tracks).finally(() => {
        if (myGen !== playlistPrewarmGen || document.hidden) return;
        if (cursor < queue.length) {
          playlistPrewarmTimer = window.setTimeout(pump, 60);
        }
      });
    };
    pump();
  }, delayMs);
};

const rebuildActiveLens = (): void => {
  if (lens === 'playlists') {
    artistsDirty = true;
    buildPlaylistEntries();
  } else {
    playlistsDirty = true;
    buildArtistEntries();
    schedulePlaylistMosaicPrewarm();
  }
};

const allEntriesForLens = (): ShelfEntry[] => {
  if (lens === 'artists') return artistEntries;
  return playlistEntries;
};

const currentEntries = (): ShelfEntry[] => {
  const base = allEntriesForLens();
  if (litLetters.size === 0) return base;
  return base.filter((e) => e.id !== SHELF_MOST_PLAYED_ID && litLetters.has(entryLetterOf(e)));
};

const currentTones = (): Map<string, FaceTone> => (lens === 'artists' ? artistTones : playlistTones);

const focusIndex = (): number => {
  const entries = currentEntries();
  const n = entries.length;
  if (n === 0) return 0;
  if (litLetters.size > 0) return 0;
  if (lens === 'artists') {
    const cur = player.currentTrack;
    if (cur !== null) {
      const name = primaryOf(cur);
      if (name !== null) {
        const idx = entries.findIndex((e) => e.name === name);
        if (idx >= 0) return idx;
      }
    }
    return 0;
  }
  if (lens === 'playlists') {
    const orbit = entries.findIndex((e) => e.id === SHELF_MOST_PLAYED_ID);
    if (orbit >= 0) return orbit;
  }
  return 0;
};

const applyEntries = (
  forcedTarget?: number,
  gap?: { dir: 1 | -1; onArrived?: () => void },
): void => {
  if (shelf === null) return;
  const entries = currentEntries();
  const rawTarget = forcedTarget ?? focusIndex();
  const target = entries.length > 0 ? Math.max(0, Math.min(entries.length - 1, rawTarget)) : 0;
  if (gap !== undefined) {
    shelf.setEntries(entries, target, { fromIdx: target, dir: gap.dir, onArrived: gap.onArrived });
  } else {
    shelf.setEntries(entries, target);
    shelf.scrollTo(target);
  }
  const targetId = entries[target]?.id ?? null;
  if (selectedId !== targetId) {
    selectedId = targetId;
    syncSelectionBloom();
  }
  syncRuler();
  syncLit();
  emptyPlaylistsEl?.classList.toggle(
    'on',
    active && lens === 'playlists' && !addScan && playlistEntries.length === 0,
  );
};

let bootSettled = false;
let bootSettleTimer = 0;
let bootLens: Lens | null = null;

// The saved lens must survive the boot race: settings, the library list, and
// the shelf settle land in unknown order, and the old one-shot application
// silently dropped the lens whenever the library hadn't loaded yet (owner
// report 2026-10-10). It now applies only once the library is real, and every
// landing site retries until then. Any manual lens choice cancels it.
const applyBootLens = (): void => {
  if (bootLens !== 'playlists' || !bootSettled) return;
  bootLens = null;
  setLens('playlists');
};

const settleBoot = (): void => {
  if (bootSettled || shelf === null) return;
  bootSettled = true;
  if (bootSettleTimer !== 0) {
    window.clearTimeout(bootSettleTimer);
    bootSettleTimer = 0;
  }
  if (bootLens === 'playlists') {
    applyBootLens();
  } else {
    rebuildActiveLens();
    applyEntries();
  }
  mark('shelf-built');
};

const shelfFieldSig = (): string =>
  currentEntries()
    .map((e) => `${e.id}|${e.name}|${e.ledger}|${e.art ?? ''}|${e.icon ?? ''}|${currentTones().get(e.id)?.palette?.join(',') ?? ''}`)
    .join('\u0001');

const landingIndex = (keepId: string | null, oldIdx: number): number | undefined => {
  const entries = currentEntries();
  const kept = keepId !== null ? entries.findIndex((e) => e.id === keepId) : -1;
  if (kept >= 0) return kept;
  if (abandonedDepart !== null && abandonedDepart.id === keepId && entries.length > 0) {
    abandonedDepart = null;
    return Math.max(0, Math.min(entries.length - 1, oldIdx));
  }
  return undefined;
};

const shelfBusy = (): boolean =>
  commitPending || sceneOpen || inlineRenameActive || departure !== null;

const catchUpShelf = (): void => {
  if (!shelfStale || !bootSettled || shelf === null) return;
  if (shelfBusy() || addFlow || addScan) return;
  shelfStale = false;
  const before = shelfFieldSig();
  const centerIdx = shelf.centerIndex();
  const centerId = currentEntries()[centerIdx]?.id ?? null;
  rebuildActiveLens();
  for (const letter of [...litLetters]) {
    if (!awakeLetters().has(letter)) litLetters.delete(letter);
  }
  if (shelfFieldSig() === before) return;
  applyBootLens();
  applyEntries(landingIndex(centerId, centerIdx));
};

const syncHaloPose = (forceHome = false): void => {
  const haloLeft =
    !forceHome && (artistRiverOpen || playlistRiverOpen || mostPlayedOpen || songsRoomOpen || searchRoomOpen);
  const haloRight = !forceHome && !haloLeft && (queueRoomOpen || overlayOpen);
  document.body.classList.toggle('shelf-halo-left', haloLeft);
  document.body.classList.toggle('shelf-halo-right', haloRight);
};

const pushTone = (): void => {
  if (selectedId === null) {
    uiTheme.clearShelfSelection();
    uiTheme.popSelection();
    return;
  }
  const tone = currentTones().get(selectedId);
  if (tone === undefined || tone.palette === null) {
    uiTheme.clearShelfSelection();
    uiTheme.popSelection();
    return;
  }
  uiTheme.setShelfSelection(tone.palette, tone.weights);
  uiTheme.pushSelection(tone.palette, tone.weights);
};

const applyWorldTone = (): void => {
  if (worldTone !== null && worldTone.palette !== null) {
    uiTheme.pushSelection(worldTone.palette, worldTone.weights);
  }
};

const syncAllIconTone = (): void => {
  const cur = player.currentTrack;
  const accent = deriveAccent(cur?.palette ?? null, cur?.paletteWeights);
  const room = deriveArtistRoom(cur?.palette ?? null, cur?.paletteWeights);
  document.documentElement.style.setProperty('--all-icon', accent.a);
  document.documentElement.style.setProperty('--plus-face', room.spineMuted);
  document.documentElement.style.setProperty('--plus-ink', accent.b);
  document.documentElement.style.setProperty('--shelf-plain-face', room.cardFace);
  document.documentElement.style.setProperty('--shelf-plain-ink', room.cardInk);
};

// The selection bloom's colors are re-derived, not a snapshot: an artist square
// keeps its own tone, an artless square follows the playing song —
// so a track change cannot leave the glow wearing the previous song's colors.
const syncSelectionBloom = (): void => {
  if (selectedId === null) return;
  const tone = currentTones().get(selectedId);
  const own = tone?.palette ?? null;
  const cur = player.currentTrack;
  const accent = deriveSecondaryAccent(own ?? cur?.palette ?? null, own !== null ? tone?.weights : cur?.paletteWeights);
  shelf?.setSelected(selectedId, { ledger: accent.b, ring: accent.a, glow: accent.g });
  if (manageSubEl !== null) manageSubEl.style.color = accent.b;
};

const seatArtistOnShelf = (artistName: string): void => {
  if (shelf === null || lens !== 'artists') return;
  if (litLetters.size > 0 && !litLetters.has(letterOf(artistName))) {
    litLetters.clear();
    const entries = currentEntries();
    const idx = entries.findIndex((e) => e.name === artistName);
    if (idx < 0) return;
    applyEntries(idx);
    selectedId = entries[idx]?.id ?? null;
    syncSelectionBloom();
    syncRuler();
    pushTone();
    return;
  }
  const entries = currentEntries();
  const idx = entries.findIndex((e) => e.name === artistName);
  if (idx < 0) return;
  const entry = entries[idx];
  if (entry === undefined) return;
  if (shelf.centerIndex() === idx && selectedId === entry.id) return;
  shelf.scrollTo(idx);
  selectedId = entry.id;
  syncSelectionBloom();
  syncRuler();
  pushTone();
};

const highlight = (index: number): void => {
  const entry = currentEntries()[index];
  if (entry === undefined) {
    selectedId = null;
    shelf?.setSelected(null);
    pushTone();
    syncRuler();
    return;
  }
  selectedId = entry.id;
  syncSelectionBloom();
  pushTone();
  syncRuler();
};

let lensButtons: { artists: HTMLButtonElement; playlists: HTMLButtonElement } | null = null;
let songsDoorBtn: HTMLButtonElement | null = null;

const syncLensButtons = (): void => {
  if (lensButtons === null) return;
  lensButtons.artists.classList.toggle('on', lens === 'artists');
  lensButtons.playlists.classList.toggle('on', lens === 'playlists');
};

const buildLensSwitcher = (root: HTMLElement): void => {
  const nav = document.createElement('nav');
  nav.id = 'shelf-lens';
  const artists = document.createElement('button');
  artists.type = 'button';
  artists.textContent = 'Artists';
  const songs = document.createElement('button');
  songs.type = 'button';
  songs.id = 'shelf-songs-door';
  songs.textContent = 'Songs';
  const playlists = document.createElement('button');
  playlists.type = 'button';
  playlists.textContent = 'Playlists';
  artists.addEventListener('click', () => setLens('artists'));
  playlists.addEventListener('click', () => {
    if (playlists.classList.contains('dead')) return;
    setLens('playlists');
  });
  songs.addEventListener('click', () => {
    songs.blur();
    if (songs.classList.contains('dead')) return;
    if (!active || sceneOpen) return;
    cutDeparture();
    closeManagement();
    songsRoomSurface.open();
  });
  nav.append(artists, songs, playlists);
  root.append(nav);
  lensButtons = { artists, playlists };
  songsDoorBtn = songs;
  lensNav = nav;
  syncLensButtons();
};

let rulerBar: HTMLDivElement | null = null;

const syncRuler = (): void => {
  const awake = awakeLetters();
  const centered = selectedId !== null ? currentEntries().find((e) => e.id === selectedId) : undefined;
  const centeredLetter = centered !== undefined ? entryLetterOf(centered) : null;
  const activeLetter =
    centered !== undefined && centered.id !== SHELF_MOST_PLAYED_ID && centeredLetter !== null && awake.has(centeredLetter)
      ? centeredLetter
      : null;
  rulerBar?.classList.toggle('filtering', litLetters.size > 0);
  for (const [letter, key] of rulerKeys) {
    key.classList.toggle('dead', !awake.has(letter));
    key.classList.toggle('lit', litLetters.has(letter));
    key.classList.toggle('current', activeLetter === letter);
  }
};

const syncLit = (): void => {
  shelf?.setLitIds(null);
};

const clearLit = (reapply = true): void => {
  if (litLetters.size === 0) return;
  const keepId = currentEntries()[shelf?.centerIndex() ?? -1]?.id ?? null;
  litLetters.clear();
  if (!reapply) {
    syncRuler();
    syncLit();
    return;
  }
  const entries = currentEntries();
  const kept = keepId !== null ? entries.findIndex((e) => e.id === keepId) : -1;
  applyEntries(kept >= 0 ? kept : undefined);
};

const onLetterClick = (letter: string): void => {
  if (!active) return;
  if (!awakeLetters().has(letter)) return;
  const keepId = currentEntries()[shelf?.centerIndex() ?? -1]?.id ?? null;
  if (litLetters.has(letter)) {
    litLetters.delete(letter);
    const entries = currentEntries();
    const kept = keepId !== null ? entries.findIndex((e) => e.id === keepId) : -1;
    applyEntries(kept >= 0 ? kept : 0);
    return;
  }
  litLetters.clear();
  litLetters.add(letter);
  const entries = currentEntries();
  const idx = entries.findIndex((e) => entryLetterOf(e) === letter);
  applyEntries(idx >= 0 ? idx : 0);
};

const buildLetterRuler = (root: HTMLElement): void => {
  const bar = document.createElement('div');
  bar.id = 'shelf-ruler';
  rulerBar = bar;
  for (const letter of RULER_LETTERS) {
    const key = document.createElement('button');
    key.type = 'button';
    key.className = 'shelf-ruler-key';
    key.dataset.letter = letter;
    key.textContent = letter;
    key.addEventListener('click', () => onLetterClick(letter));
    bar.append(key);
    rulerKeys.set(letter, key);
  }
  root.append(bar);
};

const setLens = (next: Lens, force = false, persist = true): void => {
  bootLens = null;
  if (lens === next || shelf === null) return;
  if (!force && (artistRiverOpen || playlistRiverOpen || songsRoomOpen || searchRoomOpen || queueRoomOpen || mostPlayedOpen || settingsOpen)) return;
  cutDeparture();
  lens = next;
  clearLit(false);
  if (next === 'playlists') {
    if (playlistsDirty || playlistEntries.length === 0) buildPlaylistEntries();
  } else if (artistsDirty || artistEntries.length === 0) {
    buildArtistEntries();
  }
  syncLensButtons();
  applyEntries();
  syncLibraryGuidance();
  if (persist) void window.mr.updateSettings({ shelfLens: next });
};

const currentRegion = (): ShelfRegion => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const anyRoomOpen = (): boolean =>
  artistRiverOpen || playlistRiverOpen || mostPlayedOpen || songsRoomOpen || searchRoomOpen || queueRoomOpen || settingsOpen;

const anySurfaceOpen = (): boolean => anyRoomOpen() || overlayOpen;

const freezeShelfForRoom = (): void => {
  if (shelf !== null) {
    const entries = currentEntries();
    if (entries.length > 0) {
      const idx = shelf.centerIndex();
      if (shelf.isBusy()) shelf.scrollTo(idx);
      const entry = entries[idx];
      if (entry !== undefined && selectedId !== entry.id) {
        selectedId = entry.id;
        syncSelectionBloom();
        syncRuler();
      }
    }
    shelf.setFrozen(true);
  }
  setChromeHidden(true);
};

const applyVisibility = (): void => {
  active = browserVisible && !anyRoomOpen();
  const show = browserVisible || anyRoomOpen();
  shelf?.setVisible(show);
  shelfRoot?.classList.toggle(
    'room-card-handoff',
    artistRiverOpen || playlistRiverOpen || mostPlayedOpen || songsRoomOpen || searchRoomOpen || queueRoomOpen || settingsOpen,
  );
  document.body.classList.toggle('shelf-active', active);
  syncHaloPose();
  syncLibraryGuidance();
  if (!active) {
    pendingGesture = null;
    cancelPendingEnter();
  } else {
    const entries = currentEntries();
    if (entries.length > 0 && (selectedId === null || !entries.some((e) => e.id === selectedId))) {
      highlight(shelf?.centerIndex() ?? 0);
    } else {
      syncSelectionBloom();
      pushTone();
      syncRuler();
    }
  }
};

const setCardDissolved = (id: string, dissolved: boolean): void => {
  const el = document.querySelector(`#shelf .shelf-card[data-id="${id}"]`);
  if (el === null || !(el instanceof HTMLElement)) return;
  const prev = dissolveTimers.get(id);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    dissolveTimers.delete(id);
  }
  el.style.transition = 'opacity 300ms var(--ease-drift)';
  el.style.opacity = dissolved ? '0' : '1';
  if (dissolved) return;
  const timer = window.setTimeout(() => {
    dissolveTimers.delete(id);
    el.style.transition = '';
    el.style.opacity = '';
  }, 330);
  dissolveTimers.set(id, timer);
};

const syncManageLook = (): void => {
  if (renameEl === null || deleteEl === null || closeEl === null) return;
  renameEl.classList.toggle('focused', sceneFocus === 'rename');
  deleteEl.classList.toggle('focused', sceneFocus === 'delete');
  closeEl.classList.toggle('focused', sceneFocus === 'close');
  deleteEl.classList.toggle('armed', deleteArmed);
  deleteEl.textContent = deleteArmed ? 'Confirm?' : 'Delete';
};

const setSceneFocus = (next: SceneFocus | null): void => {
  if (sceneFocus !== next && next !== 'delete') deleteArmed = false;
  sceneFocus = next;
  syncManageLook();
};

const triggerLeftAction = (): void => {
  if (!sceneOpen) return;
  if (sceneMode === 'artist') performForget();
  else startRename();
};

const triggerRightAction = (): void => {
  if (!sceneOpen) return;
  if (!deleteArmed) {
    deleteArmed = true;
    syncManageLook();
    return;
  }
  if (sceneMode === 'artist') performArtistDelete();
  else performDelete();
};

const sceneArrow = (dir: 1 | -1, repeat = false): void => {
  if (!sceneOpen || repeat) return;
  const cur = sceneFocus === null ? (dir > 0 ? -1 : SCENE_ORDER.length) : SCENE_ORDER.indexOf(sceneFocus);
  const nextIdx = (cur + dir + SCENE_ORDER.length) % SCENE_ORDER.length;
  setSceneFocus(SCENE_ORDER[nextIdx]!);
};

const sceneEnter = (): void => {
  if (!sceneOpen || sceneFocus === null) return;
  if (sceneFocus === 'rename') triggerLeftAction();
  else if (sceneFocus === 'delete') triggerRightAction();
  else closeManagement();
};

const isArtistId = (id: string): boolean => id.startsWith('artist:');

const closeInlineRename = (): void => {
  if (!inlineRenameActive) return;
  inlineRenameActive = false;
  renameTargetId = null;
  inlineRenameInput?.remove();
  inlineRenameInput = null;
  inlineRenameField?.remove();
  inlineRenameField = null;
  shelfRoot?.classList.remove('shelf-renaming');
  captionHost?.classList.remove('shelf-renaming');
  const nameNode = captionHost?.querySelector<HTMLElement>('.shelf-center-caption .shelf-name');
  if (nameNode != null) nameNode.style.display = '';
};

const openManagement = (idx: number, id: string): void => {
  if (sceneOpen || inlineRenameActive) return;
  const entry = currentEntries()[idx];
  if (entry === undefined) return;
  const artist = isArtistId(id);
  if (!artist && entry.ref === undefined) return;
  sceneOpen = true;
  sceneId = id;
  sceneIdx = idx;
  sceneMode = artist ? 'artist' : 'playlist';
  sceneFocus = null;
  deleteArmed = false;
  if (renameEl !== null) renameEl.textContent = artist ? 'Hide' : 'Rename';
  highlight(idx);
  if (manageSubEl !== null) {
    manageSubEl.textContent = entry.name;
    const ledgerNode = captionHost?.querySelector<HTMLElement>('.shelf-center-caption .shelf-ledger');
    if (ledgerNode != null && ledgerNode.style.color !== '') {
      manageSubEl.style.color = ledgerNode.style.color;
    }
  }
  syncManageLook();
  shelfRoot?.classList.add('shelf-managing');
  captionHost?.classList.add('shelf-managing');
  shelf?.setWheelLocked(true);
};

const closeSceneState = (): void => {
  sceneOpen = false;
  sceneId = null;
  sceneIdx = -1;
  sceneFocus = null;
  renameTargetId = null;
  deleteArmed = false;
  shelfRoot?.classList.remove('shelf-managing');
  captionHost?.classList.remove('shelf-managing');
  renameEl?.classList.remove('focused');
  deleteEl?.classList.remove('focused');
  closeEl?.classList.remove('focused');
};

const closeManagement = (): void => {
  const wasActive = inlineRenameActive || sceneOpen;
  if (inlineRenameActive) closeInlineRename();
  if (sceneOpen) closeSceneState();
  if (wasActive) shelf?.setWheelLocked(false);
  catchUpShelf();
};

const DEPART_WORD_IN_MS = 100;
const DEPART_HOLD_MS = 500;
const DEPART_SLOW_SAVE_MS = 4000;
const DEPART_WORD_OUT_MS = 260;
const DEPART_GLIDE_GUARD_MS = 1600;

const snapDepartWord = (change: (el: HTMLDivElement) => void): void => {
  if (departWordEl === null) return;
  departWordEl.classList.add('cut');
  change(departWordEl);
  void departWordEl.offsetWidth;
  departWordEl.classList.remove('cut');
};

const dropDepartWord = (instant: boolean): void => {
  if (departWordEl === null) return;
  if (instant) snapDepartWord((el) => el.classList.remove('on'));
  else departWordEl.classList.remove('on');
};

const cutDeparture = (): void => {
  departure?.cut();
};

const departCenterCard = (
  id: string,
  idx: number,
  word: string,
  danger: boolean,
  action: () => Promise<LibraryResult>,
  rebuild: () => void,
  landed: () => void,
): void => {
  if (departure !== null) {
    landed();
    return;
  }
  const departEntry = currentEntries()[idx];
  const oldCount = currentEntries().length;
  abandonedDepart = null;
  setCardDissolved(id, true);
  setCaptionOff(true);
  const rect = shelf?.entryRect(id);
  const showWord = departWordEl !== null && rect != null;
  if (showWord && rect != null) {
    snapDepartWord((el) => {
      el.classList.remove('on');
      el.textContent = word;
      el.classList.toggle('danger', danger);
      el.style.left = `${rect.left + rect.width / 2}px`;
      el.style.top = `${rect.top + rect.height / 2}px`;
    });
  }
  closeSceneState();
  shelf?.setWheelLocked(true);

  let phase: 'waiting' | 'gliding' | 'done' = 'waiting';
  let saved = false;
  let holdDone = false;
  let glideTarget: number | undefined;
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => {
    timers.push(window.setTimeout(fn, ms));
  };
  const clearTimers = (): void => {
    for (const t of timers) window.clearTimeout(t);
    timers.length = 0;
  };
  const revealCaption = (): void => {
    if (!artistRiverOpen && !playlistRiverOpen && !mostPlayedOpen && !songsRoomOpen && !searchRoomOpen && !queueRoomOpen && !overlayOpen) {
      setCaptionOff(false);
    }
  };

  const finish = (applyTarget: number | undefined, instantWord: boolean): void => {
    if (phase === 'done') return;
    phase = 'done';
    departure = null;
    clearTimers();
    dropDepartWord(instantWord);
    if (applyTarget !== undefined) {
      applyEntries(applyTarget);
      if (active) highlight(applyTarget);
    }
    if (currentEntries().some((e) => e.id === id)) setCardDissolved(id, false);
    revealCaption();
    landed();
    shelf?.setWheelLocked(false);
    catchUpShelf();
  };

  const restore = (reopen: boolean, instantWord: boolean): void => {
    if (phase === 'done') return;
    phase = 'done';
    departure = null;
    clearTimers();
    dropDepartWord(instantWord);
    setCardDissolved(id, false);
    revealCaption();
    if (reopen) {
      sceneOpen = true;
      sceneId = id;
      sceneIdx = idx;
      sceneFocus = null;
      deleteArmed = false;
      if (renameEl !== null) renameEl.textContent = isArtistId(id) ? 'Hide' : 'Rename';
      if (manageSubEl !== null && departEntry !== undefined) manageSubEl.textContent = departEntry.name;
      syncManageLook();
      shelfRoot?.classList.add('shelf-managing');
      captionHost?.classList.add('shelf-managing');
      shelf?.setWheelLocked(true);
      landed();
      return;
    }
    shelf?.setWheelLocked(false);
    landed();
    catchUpShelf();
  };

  const abandon = (instantWord: boolean): void => {
    if (phase !== 'waiting') return;
    abandonedDepart = { id, idx };
    shelfStale = true;
    restore(false, instantWord);
  };

  const land = (instant: boolean): void => {
    if (phase !== 'waiting') return;
    rebuild();
    for (const letter of [...litLetters]) {
      if (!awakeLetters().has(letter)) litLetters.delete(letter);
    }
    const entries = currentEntries();
    const target = entries.length === 0 ? 0 : Math.min(Math.max(idx, 0), entries.length - 1);
    if (instant) {
      finish(target, true);
      return;
    }
    phase = 'gliding';
    glideTarget = target;
    dropDepartWord(false);
    if (entries.length === 0 || oldCount <= 1) {
      later(DEPART_WORD_OUT_MS, () => finish(target, false));
      return;
    }
    const dir: 1 | -1 = idx < oldCount - 1 ? 1 : -1;
    later(DEPART_GLIDE_GUARD_MS, () => finish(undefined, false));
    applyEntries(target, {
      dir,
      onArrived: () => {
        if (active) highlight(target);
        finish(undefined, false);
      },
    });
  };

  const tryLand = (): void => {
    if (holdDone && saved) land(false);
  };

  departure = {
    cut: () => {
      if (phase === 'gliding') {
        finish(glideTarget, true);
        return;
      }
      if (phase !== 'waiting') return;
      if (saved) land(true);
      else abandon(true);
    },
  };

  if (showWord) later(DEPART_WORD_IN_MS, () => departWordEl?.classList.add('on'));
  later(DEPART_HOLD_MS, () => {
    holdDone = true;
    tryLand();
  });
  later(DEPART_SLOW_SAVE_MS, () => {
    if (!saved) abandon(false);
  });

  void action().then(
    (result) => {
      if (phase !== 'waiting') return;
      if (!result.ok) {
        restore(active, false);
        return;
      }
      saved = true;
      tryLand();
    },
    () => {
      if (phase === 'waiting') restore(active, false);
    },
  );
};

const performForget = (): void => {
  if (sceneId === null || !isArtistId(sceneId)) return;
  const name = sceneId.slice('artist:'.length);
  const idx = sceneIdx;
  const id = sceneId;
  commitPending = true;
  departCenterCard(id, idx, 'Hidden', false, () => libraryForgetArtist(name), () => buildArtistEntries(), () => {
    commitPending = false;
  });
};

const performArtistDelete = (): void => {
  if (sceneId === null || !isArtistId(sceneId)) return;
  const name = sceneId.slice('artist:'.length);
  const idx = sceneIdx;
  const id = sceneId;
  commitPending = true;
  departCenterCard(id, idx, 'Deleted', true, () => libraryDeleteArtist(name, 'all'), () => buildArtistEntries(), () => {
    commitPending = false;
  });
};

const startRename = (): void => {
  if (sceneId === null || inlineRenameActive) return;
  const entry = currentEntries().find((e) => e.id === sceneId);
  if (entry === undefined || entry.ref === undefined) return;
  const targetId = entry.ref;
  const idx = sceneIdx;
  originalName = entry.name;
  closeSceneState();
  const cap = captionHost?.querySelector<HTMLElement>('.shelf-center-caption');
  const nameNode = cap?.querySelector<HTMLElement>('.shelf-name');
  if (cap == null || nameNode == null) {
    shelf?.setWheelLocked(false);
    return;
  }
  inlineRenameActive = true;
  renameTargetId = targetId;
  shelfRoot?.classList.add('shelf-renaming');
  captionHost?.classList.add('shelf-renaming');
  nameNode.style.display = 'none';
  const field = document.createElement('div');
  field.className = 'shelf-rename-field';
  const ghost = document.createElement('span');
  ghost.className = 'shelf-rename-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.textContent = originalName;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'shelf-rename-input';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Rename playlist');
  field.append(ghost, input);
  inlineRenameField = field;
  inlineRenameInput = input;
  cap.insertBefore(field, nameNode);

  const refuse = (): void => {
    input.classList.remove('refused');
    void input.offsetWidth;
    input.classList.add('refused');
    window.setTimeout(() => input.classList.remove('refused'), 480);
    input.focus();
  };

  const commitInline = (): void => {
    if (!inlineRenameActive) return;
    const nextName = input.value.trim();
    if (nextName === '') return;
    if (nextName === originalName) {
      closeManagement();
      return;
    }
    commitPending = true;
    void playlistsStore.rename(targetId, nextName).then((ok) => {
      commitPending = false;
      if (!ok) {
        refuse();
        return;
      }
      closeManagement();
      buildPlaylistEntries();
      for (const letter of [...litLetters]) {
        if (!awakeLetters().has(letter)) litLetters.delete(letter);
      }
      const entries = currentEntries();
      const newIdx = entries.findIndex((e) => e.id === `playlist:${targetId}`);
      const target = newIdx >= 0 ? newIdx : Math.min(Math.max(idx, 0), Math.max(0, entries.length - 1));
      applyEntries(target);
      highlight(target);
    });
  };

  field.addEventListener('pointerdown', (e) => {
    if (e.target === input) return;
    e.preventDefault();
    e.stopPropagation();
    input.focus({ preventScroll: true });
  });
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  input.addEventListener('input', () => {
    ghost.classList.toggle('melted', input.value.length > 0);
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commitInline();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeManagement();
    }
  });
  requestAnimationFrame(() => {
    input.focus({ preventScroll: true });
  });
};

const performDelete = (): void => {
  if (sceneId === null) return;
  const removedId = sceneId;
  const plId = removedId.slice('playlist:'.length);
  const idx = sceneIdx;
  commitPending = true;
  departCenterCard(
    removedId,
    idx,
    'Deleted',
    true,
    () => removePlaylist(plId).then(() => ({ ok: true, roots: [], tracks: [], forgotten: [] })),
    () => buildPlaylistEntries(),
    () => {
      commitPending = false;
    },
  );
};

export const shelfSurface = {
  setBrowserVisible(next: boolean): void {
    if (browserVisible === next) return;
    browserVisible = next;
    if (!next) cutDeparture();
    if (sceneOpen && !next) closeManagement();
    applyVisibility();
  },
  isManaging(): boolean {
    return sceneOpen || inlineRenameActive;
  },
  clearOnEscape(): boolean {
    if (!active) return false;
    if (departure !== null) {
      cutDeparture();
      return true;
    }
    if (inlineRenameActive) {
      closeManagement();
      return true;
    }
    if (sceneOpen) {
      closeManagement();
      return true;
    }
    if (litLetters.size === 0) return false;
    clearLit();
    return true;
  },
  step(dir: 1 | -1, repeat = false): void {
    if (!active) return;
    cancelPendingEnter();
    if (sceneOpen) {
      sceneArrow(dir, repeat);
      return;
    }
    if (repeat) {
      shelf?.stepHold(dir);
      return;
    }
    if (shelf?.isBusy() === true) return;
    const entries = currentEntries();
    const n = entries.length;
    if (n === 0) return;
    const idx = shelf?.centerIndex() ?? 0;
    const next = Math.max(0, Math.min(n - 1, idx + dir));
    if (next === idx) return;
    const entry = entries[next];
    if (entry === undefined) return;
    shelf?.stepTap(dir, next);
  },
  stepRelease(dir?: 1 | -1): void {
    shelf?.stepRelease(dir);
  },
  summonEnterPlaylist(id: string): boolean {
    cutDeparture();
    closeManagement();
    if (artistRiverSurface.isOpen()) {
      artistRiverSurface.close();
      window.setTimeout(() => {
        if (lens !== 'playlists') setLens('playlists', true);
        shelfSurface.summonEnterPlaylist(id);
      }, 460);
      return true;
    }
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.close();
      window.setTimeout(() => {
        if (lens !== 'playlists') setLens('playlists', true);
        shelfSurface.summonEnterPlaylist(id);
      }, 460);
      return true;
    }
    if (mostPlayedRiverSurface.isOpen()) {
      mostPlayedRiverSurface.close();
      window.setTimeout(() => {
        if (lens !== 'playlists') setLens('playlists', true);
        shelfSurface.summonEnterPlaylist(id);
      }, 460);
      return true;
    }
    if (shelf === null || !active) return false;
    if (lens !== 'playlists') {
      setLens('playlists');
      window.setTimeout(() => {
        shelfSurface.summonEnterPlaylist(id);
      }, 480);
      return true;
    }
    if (litLetters.size > 0) clearLit();
    const entries = currentEntries();
    const idx = entries.findIndex((e) => e.ref === id);
    if (idx < 0) return false;
    const entry = entries[idx];
    if (entry === undefined) return false;
    pendingGesture = { name: entry.name, idx };
    highlight(idx);
    shelf?.glideTo(idx, 1.9, 500);
    return true;
  },
  activateCenter(): void {
    if (!active) return;
    if (sceneOpen) {
      sceneEnter();
      return;
    }
    if (shelf?.isBusy() === true) return;
    const idx = shelf?.centerIndex() ?? -1;
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    if (lens === 'playlists' && entry.ref === undefined && entry.id !== SHELF_MOST_PLAYED_ID) return;
    if (litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
    enterCurrent(entry, idx);
  },
  isActiveAtRest(): boolean {
    return (
      active &&
      !sceneOpen &&
      shelf !== null &&
      selectedId !== null &&
      currentEntries().length > 0
    );
  },
  centerFace(): {
    artUrl: string | null;
    initial: string;
    icon?: string;
    ring: string;
    glow: string;
    palette: readonly string[] | null;
    weights: readonly number[] | undefined;
  } | null {
    if (shelf === null || selectedId === null) return null;
    const entry = currentEntries()[shelf.centerIndex()];
    if (entry === undefined || entry.id !== selectedId) return null;
    const tone = currentTones().get(entry.id);
    const own = tone?.palette ?? null;
    const cur = player.currentTrack;
    const accent = deriveSecondaryAccent(
      own ?? cur?.palette ?? null,
      own !== null ? tone?.weights : cur?.paletteWeights,
    );
    return {
      artUrl: entry.art,
      initial: entry.initial,
      icon: entry.icon,
      ring: accent.a,
      glow: accent.g,
      palette: own,
      weights: tone?.weights,
    };
  },
  syncReturnArtistFromSongs(): void {
    if (lens !== 'artists') return;
    const cur = player.currentTrack;
    if (cur === null || cur.id === trackIdBeforeSongs) return;
    const name = primaryOf(cur);
    if (name !== null && name.trim() !== '') seatArtistOnShelf(name);
  },
  setOverlayHandoff(on: boolean): void {
    shelfRoot?.classList.toggle('overlay-handoff', on);
    if (on) {
      freezeShelfForRoom();
    } else if (!anyRoomOpen()) {
      setChromeHidden(false);
      shelf?.setFrozen(false);
    }
  },
  revealInstruments(): void {
    setChromeHidden(false);
  },
  goToPlayingArtist(): void {
    if (!active || shelf === null) return;
    cutDeparture();
    cancelPendingEnter();
    if (sceneOpen || inlineRenameActive) closeManagement();
    const cur = player.currentTrack;
    const name = cur !== null ? primaryOf(cur) : null;
    if (name === null || name.trim() === '') return;
    if (lens !== 'artists') {
      setLens('artists');
      return;
    }
    if (litLetters.size > 0 && !litLetters.has(letterOf(name))) clearLit();
    const idx = currentEntries().findIndex((e) => e.name === name);
    if (idx < 0) return;
    pendingGesture = null;
    if (idx === shelf.centerIndex() && Math.abs(shelf.scrollPosition() - idx) < 0.04) {
      highlight(idx);
      return;
    }
    shelf.glideTo(idx, 1.9, 500);
  },
  goToPlayingSong(): void {
    if (!active || shelf === null) return;
    cutDeparture();
    cancelPendingEnter();
    if (sceneOpen || inlineRenameActive) closeManagement();
    const cur = player.currentTrack;
    const name = cur !== null ? primaryOf(cur) : null;
    if (cur === null || name === null || name.trim() === '') return;
    if (lens !== 'artists') {
      setLens('artists');
      const idx = currentEntries().findIndex((e) => e.name === name);
      const entry = currentEntries()[idx];
      if (entry !== undefined) {
        pendingEnterTimer = window.setTimeout(() => {
          pendingEnterTimer = 0;
          if (!active || sceneOpen) return;
          const live = currentEntries()[idx];
          if (live === undefined || live.id !== entry.id) return;
          enterCurrent(live, idx, { focusTrackId: cur.id });
        }, 260);
      }
      return;
    }
    if (litLetters.size > 0 && !litLetters.has(letterOf(name))) clearLit();
    const idx = currentEntries().findIndex((e) => e.name === name);
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    if (idx === shelf.centerIndex() && Math.abs(shelf.scrollPosition() - idx) < 0.04) {
      enterCurrent(entry, idx, { focusTrackId: cur.id });
      return;
    }
    pendingGesture = { name: entry.name, idx, focus: { focusTrackId: cur.id } };
    shelf.glideTo(idx, 1.9, 500);
  },
};

let pendingGesture: { name: string; idx: number; focus?: { dimToAlbum?: string; focusTrackId?: string } } | null = null;
let pendingEnterTimer = 0;

const cancelPendingEnter = (): void => {
  if (pendingEnterTimer !== 0) {
    window.clearTimeout(pendingEnterTimer);
    pendingEnterTimer = 0;
  }
};
let shelfRoot: HTMLElement | null = null;
let captionHost: HTMLElement | null = null;

const setCaptionOff = (off: boolean): void => {
  shelfRoot?.classList.toggle('caption-off', off);
  captionHost?.classList.toggle('caption-off', off);
};

const setChromeHidden = (off: boolean): void => {
  shelfRoot?.classList.toggle('instruments-off', off);
  setCaptionOff(off);
};
let artistRevealTimer = 0;
let playlistRevealTimer = 0;
let mostPlayedRevealTimer = 0;
let songsRevealTimer = 0;
let searchRevealTimer = 0;
let queueRevealTimer = 0;
let settingsRevealTimer = 0;
let guidanceEl: HTMLElement | null = null;
let guidanceTitle: HTMLDivElement | null = null;
let emptyPlaylistsEl: HTMLDivElement | null = null;
let guidanceSubline: HTMLDivElement | null = null;
let guidanceChooseBtn: HTMLButtonElement | null = null;
let guidanceRestoreBtn: HTMLButtonElement | null = null;

const syncLibraryGuidance = (): void => {
  const state = vaultState();
  const fresh = state === 'none' && !addScan;
  const empty = state === 'empty' && !addScan;
  const songless = addScan || state !== 'filled';
  shelfRoot?.classList.toggle('library-empty', fresh || empty);
  shelfRoot?.classList.toggle('library-fresh', fresh);
  if (songless && lens === 'playlists') setLens('artists');
  songsDoorBtn?.classList.toggle('dead', songless);
  lensButtons?.playlists.classList.toggle('dead', songless);
  guidanceEl?.classList.toggle('on', active && lens === 'artists' && (fresh || empty));
  if (
    guidanceTitle === null ||
    guidanceSubline === null ||
    guidanceChooseBtn === null ||
    guidanceRestoreBtn === null
  )
    return;
  const hiddenAll = empty && libraryStore.getForgotten().length > 0;
  guidanceTitle.textContent = fresh
    ? "Let's get started."
    : hiddenAll
      ? 'No songs accessible.'
      : 'No music found.';
  guidanceChooseBtn.textContent =
    fresh || hiddenAll ? 'Add music folder' : 'Add a different folder';
  guidanceRestoreBtn.hidden = !hiddenAll;
  guidanceSubline.hidden = !hiddenAll;
};

const vaultOf = (): string => {
  const r = libraryStore.result;
  return r === null ? '' : (r.roots[0] ?? '');
};

let addFlow = false;
let addScan = false;
let scanEnding = false;
let addRoots: string[] = [];
let scanLine: HTMLDivElement | null = null;
let scanCrownEl: HTMLDivElement | null = null;
let scanSubEl: HTMLDivElement | null = null;
let scanLineTimer = 0;
let scanHoldTimer = 0;
let scanShownAt = 0;
let scanFinishTimer = 0;
let scanBarFillEl: HTMLDivElement | null = null;
let scanCancelBtn: HTMLButtonElement | null = null;

const ensureScanLine = (): HTMLDivElement => {
  if (scanLine !== null) return scanLine;
  const node = document.createElement('div');
  node.id = 'shelf-add-scan';
  const crown = document.createElement('div');
  crown.className = 'scan-crown';
  const bar = document.createElement('div');
  bar.className = 'scan-bar';
  scanBarFillEl = document.createElement('div');
  scanBarFillEl.className = 'scan-bar-fill';
  bar.append(scanBarFillEl);
  const sub = document.createElement('div');
  sub.className = 'scan-sub';
  scanCancelBtn = document.createElement('button');
  scanCancelBtn.type = 'button';
  scanCancelBtn.className = 'shelf-cta';
  scanCancelBtn.textContent = 'Cancel';
  scanCancelBtn.addEventListener('click', () => cancelPickScan());
  node.append(crown, bar, sub, scanCancelBtn);
  shelfRoot?.append(node);
  scanCrownEl = crown;
  scanSubEl = sub;
  scanLine = node;
  return node;
};

const scanSubText = (done: number, total: number): string =>
  total > 0 ? `${done}/${total} songs loaded.` : '';

const SCAN_MIN_SHOW_MS = 600;

const scanRemaining = (): number => Math.max(0, scanShownAt + SCAN_MIN_SHOW_MS - Date.now());

const showScanLine = (text: string, sub = ''): void => {
  const line = ensureScanLine();
  if (scanLineTimer !== 0) {
    window.clearTimeout(scanLineTimer);
    scanLineTimer = 0;
  }
  if (scanHoldTimer !== 0) {
    window.clearTimeout(scanHoldTimer);
    scanHoldTimer = 0;
  }
  if (scanCrownEl !== null) scanCrownEl.textContent = text;
  if (scanSubEl !== null) {
    scanSubEl.textContent = sub;
    scanSubEl.classList.toggle('on', sub !== '');
  }
  if (scanBarFillEl !== null) scanBarFillEl.style.width = '0%';
  line.classList.add('on');
  scanShownAt = Date.now();
};

const updateScanProgress = (done: number, total: number): void => {
  const line = ensureScanLine();
  const sub = scanSubText(done, total);
  if (scanCrownEl !== null && scanCrownEl.textContent !== 'Scanning.') scanCrownEl.textContent = 'Scanning.';
  if (scanSubEl !== null) {
    scanSubEl.textContent = sub;
    scanSubEl.classList.toggle('on', sub !== '');
  }
  if (scanBarFillEl !== null && total > 0) {
    scanBarFillEl.style.width = `${Math.round((done / total) * 100)}%`;
  }
  if (!line.classList.contains('on')) {
    line.classList.add('on');
    scanShownAt = Date.now();
  }
};

const cancelPickScan = (): void => {
  if (!addScan) return;
  addScan = false;
  addFlow = false;
  scanEnding = false;
  if (scanHoldTimer !== 0) {
    window.clearTimeout(scanHoldTimer);
    scanHoldTimer = 0;
  }
  if (scanLineTimer !== 0) {
    window.clearTimeout(scanLineTimer);
    scanLineTimer = 0;
  }
  if (scanFinishTimer !== 0) {
    window.clearTimeout(scanFinishTimer);
    scanFinishTimer = 0;
  }
  scanLine?.classList.remove('on');
  shelfRoot?.classList.remove('add-scanning');
  void window.mr.scanCancel();
  syncLibraryGuidance();
};

const hideScanLine = (): void => {
  if (scanHoldTimer !== 0) return;
  if (scanLineTimer !== 0) {
    window.clearTimeout(scanLineTimer);
    scanLineTimer = 0;
  }
  const remaining = scanRemaining();
  if (remaining > 0) {
    scanHoldTimer = window.setTimeout(() => {
      scanHoldTimer = 0;
      scanLine?.classList.remove('on');
    }, remaining);
    return;
  }
  scanLine?.classList.remove('on');
};

const rebuildShelfEntries = (forcedTarget?: number): void => {
  rebuildActiveLens();
  for (const letter of [...litLetters]) {
    if (!awakeLetters().has(letter)) litLetters.delete(letter);
  }
  applyEntries(forcedTarget);
  syncLibraryGuidance();
};

const finishAddFlow = (reveal?: number): void => {
  addScan = false;
  addFlow = false;
  scanEnding = false;
  if (scanFinishTimer !== 0) {
    window.clearTimeout(scanFinishTimer);
    scanFinishTimer = 0;
  }
  shelfRoot?.classList.remove('add-scanning');
  rebuildShelfEntries(reveal);
};

const resultCoversAdd = (result: LibraryResult): boolean => {
  if (addRoots.length === 0) return false;
  const roots = result.roots ?? [];
  return addRoots.every((a) =>
    roots.some((r) => {
      const f = `${r.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')}\\`;
      return f.startsWith(a) || a.startsWith(f);
    }),
  );
};

const beginVaultChoose = (home?: string): void => {
  if (addFlow) return;
  addFlow = true;
  void window.mr.vaultChoose(home).then((result) => {
    if (!addFlow) return;
    if (!result.ok) {
      addFlow = false;
      hideScanLine();
      return;
    }
    const vault = result.vaultPath;
    addRoots = [`${vault.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')}\\`];
    addScan = true;
    scanEnding = false;
    shelfRoot?.classList.add('add-scanning');
    syncLibraryGuidance();
    showScanLine('Scanning.');
  });
};

const triggerAddMusic = (paths?: string[]): boolean => {
  if (addFlow) return false;
  if (vaultOf() !== '') {
    void window.mr.vaultReveal();
    return true;
  }
  beginVaultChoose(Array.isArray(paths) && typeof paths[0] === 'string' ? paths[0] : undefined);
  return true;
};

const enterCurrent = (entry: ShelfEntry, idx: number, focus?: { dimToAlbum?: string; focusTrackId?: string }): void => {
  cancelPendingEnter();
  if (shelf !== null && Math.abs(shelf.scrollPosition() - idx) > 1e-4) {
    shelf.scrollTo(idx);
  }
  highlight(idx);
  if (entry.id === SHELF_MOST_PLAYED_ID) {
    shelf?.setFrozen(true);
    setChromeHidden(true);
    mostPlayedRiverSurface.open();
    return;
  }
  if (lens === 'artists') {
    shelf?.setFrozen(true);
    setChromeHidden(true);
    artistRiverSurface.open(entry.name, focus);
    return;
  }
  if (entry.ref !== undefined) {
    shelf?.setFrozen(true);
    setChromeHidden(true);
    playlistRiverSurface.open(entry.ref);
  }
};

export function initShelfSurface(): void {
  if (shelf !== null) return;
  shelf = createShelf({ mode: 'pages' });
  shelf.onEntryContext((id) => {
    const noteContext = (took: string): void => {
      contextLog.push({ at: Math.round(performance.now()), id, took, open: sceneOpen });
      if (contextLog.length > 8) contextLog.shift();
    };
    if (!active) {
      noteContext('guard');
      return;
    }
    pendingGesture = null;
    cancelPendingEnter();
    if (sceneOpen) {
      const now = performance.now();
      if (sceneId === id && now - lastContextAt >= SCENE_CONTEXT_COOLDOWN_MS) {
        lastContextAt = now;
        noteContext('close');
        closeManagement();
      } else {
        noteContext('cooldown');
      }
      return;
    }
    if (lens === 'artists') {
      if (!isArtistId(id)) {
        noteContext('lens');
        return;
      }
    } else if (lens !== 'playlists') {
      noteContext('lens');
      return;
    }
    const idx = currentEntries().findIndex((e) => e.id === id);
    const entry = currentEntries()[idx];
    if (entry === undefined) {
      noteContext('ghost');
      return;
    }
    if (lens === 'playlists' && entry.ref === undefined) {
      noteContext('derived');
      return;
    }
    if (idx !== shelf?.centerIndex()) {
      noteContext('side');
      return;
    }
    const now = performance.now();
    if (now - lastContextAt < SCENE_CONTEXT_COOLDOWN_MS) {
      noteContext('cooldown');
      return;
    }
    lastContextAt = now;
    noteContext('open');
    openManagement(idx, id);
  });
  shelf.onEntryTap((id) => {
    if (suppressNextTap) {
      suppressNextTap = false;
      return;
    }
    lastTapId = id;
    if (!active) return;
    const idx = currentEntries().findIndex((e) => e.id === id);
    if (idx < 0) return;
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    const centeredAtRest =
      idx === shelf?.centerIndex() && Math.abs((shelf?.scrollPosition() ?? idx) - idx) < 0.04;
    if (centeredAtRest) {
      if (lens === 'playlists' && entry.ref === undefined && entry.id !== SHELF_MOST_PLAYED_ID) return;
      if (entry.id !== SHELF_MOST_PLAYED_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
      if (shelf?.isBusy() === true) return;
      enterCurrent(entry, idx);
      return;
    }
    if (entry.id !== SHELF_MOST_PLAYED_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
    pendingGesture = null;
    cancelPendingEnter();
    shelf?.glideTo(idx);
  });
  shelf.onSettle((index) => {
    if (!active) return;
    highlight(index);
    const pending = pendingGesture;
    if (pending !== null) {
      pendingGesture = null;
      if (index === pending.idx && !sceneOpen) {
        const entry = currentEntries()[index];
        if (entry !== undefined && (lens === 'artists' || entry.ref !== undefined || entry.id === SHELF_MOST_PLAYED_ID)) {
          cancelPendingEnter();
          pendingEnterTimer = window.setTimeout(() => {
            pendingEnterTimer = 0;
            if (!active || sceneOpen) return;
            const live = currentEntries()[index];
            if (live === undefined || live.id !== entry.id) return;
            enterCurrent(live, index, pending.focus);
          }, 280);
        }
      }
    }
  });
  shelf.mount(currentRegion(), window.devicePixelRatio || 1);
  const rootEl = document.getElementById('shelf');
  shelfRoot = rootEl;
  captionHost = document.getElementById('shelf-caption-host');
  if (rootEl !== null) {
    const sky = buildStarfield({ count: 40, seed: 20261012, exclude: { x: 50, y: 52, rx: 26, ry: 30 } });
    sky.classList.add('library-sky');
    rootEl.append(sky);
    buildLetterRuler(rootEl);
    buildLensSwitcher(rootEl);
    manageBarEl = document.createElement('div');
    manageBarEl.className = 'shelf-manage-bar';
    renameEl = document.createElement('button');
    renameEl.type = 'button';
    renameEl.className = 'shelf-manage-opt';
    renameEl.textContent = 'Rename';
    const sep1 = document.createElement('span');
    sep1.className = 'shelf-manage-sep';
    sep1.setAttribute('aria-hidden', 'true');
    sep1.textContent = '·';
    deleteEl = document.createElement('button');
    deleteEl.type = 'button';
    deleteEl.className = 'shelf-manage-opt danger';
    deleteEl.textContent = 'Delete';
    const sep2 = document.createElement('span');
    sep2.className = 'shelf-manage-sep';
    sep2.setAttribute('aria-hidden', 'true');
    sep2.textContent = '·';
    closeEl = document.createElement('button');
    closeEl.type = 'button';
    closeEl.className = 'shelf-manage-opt close';
    closeEl.textContent = 'Close';
    manageBarEl.append(renameEl, sep1, deleteEl, sep2, closeEl);
    manageSubEl = document.createElement('div');
    manageSubEl.className = 'shelf-manage-sub';
    const capEl = captionHost?.querySelector<HTMLElement>('.shelf-center-caption');
    capEl?.append(manageBarEl, manageSubEl);
    renameEl.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerLeftAction();
    });
    deleteEl.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerRightAction();
    });
    closeEl.addEventListener('click', (e) => {
      e.stopPropagation();
      closeManagement();
    });
    const clearKeyFocus = (): void => {
      if (sceneFocus === null) return;
      sceneFocus = null;
      syncManageLook();
    };
    renameEl.addEventListener('mouseenter', clearKeyFocus);
    deleteEl.addEventListener('mouseenter', clearKeyFocus);
    closeEl.addEventListener('mouseenter', clearKeyFocus);
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        const target = e.target as Node | null;
        if (inlineRenameActive) {
          if (inlineRenameField !== null && target !== null && inlineRenameField.contains(target)) return;
          suppressNextTap = true;
          closeManagement();
          return;
        }
        if (!sceneOpen) return;
        if (target !== null && manageBarEl !== null && manageBarEl.contains(target)) return;
        suppressNextTap = true;
        closeManagement();
      },
      true,
    );
    window.addEventListener(
      'pointerup',
      () => {
        if (!suppressNextTap) return;
        window.setTimeout(() => {
          suppressNextTap = false;
        }, 0);
      },
      true,
    );
    window.addEventListener(
      'wheel',
      () => {
        if (!sceneOpen && !inlineRenameActive) return;
        closeManagement();
      },
      { capture: true, passive: true },
    );
    departWordEl = document.createElement('div');
    departWordEl.id = 'shelf-depart-word';
    (rootEl.querySelector('.shelf-world') ?? rootEl).append(departWordEl);
    const guidance = document.createElement('div');
    guidance.className = 'shelf-guidance';
    guidanceTitle = document.createElement('div');
    guidanceTitle.className = 'shelf-guidance-title';
    guidanceSubline = document.createElement('div');
    guidanceSubline.className = 'shelf-guidance-subline';
    guidanceSubline.textContent = 'Restore your hidden songs, or pick a new folder.';
    const guidanceLine = document.createElement('div');
    guidanceLine.className = 'shelf-guidance-line';
    guidanceChooseBtn = document.createElement('button');
    guidanceChooseBtn.type = 'button';
    guidanceChooseBtn.className = 'shelf-cta';
    guidanceChooseBtn.textContent = 'Add music folder';
    guidanceChooseBtn.addEventListener('click', () => beginVaultChoose());
    guidanceRestoreBtn = document.createElement('button');
    guidanceRestoreBtn.type = 'button';
    guidanceRestoreBtn.className = 'shelf-cta';
    guidanceRestoreBtn.textContent = 'Restore songs';
    guidanceRestoreBtn.addEventListener('click', () => {
      document.getElementById('btn-settings')?.click();
    });
    guidanceLine.append(guidanceChooseBtn, guidanceRestoreBtn);
    guidance.append(guidanceTitle, guidanceSubline, guidanceLine);
    rootEl.append(guidance);
    guidanceEl = guidance;
    const emptyPlaylists = document.createElement('div');
    emptyPlaylists.id = 'shelf-empty-playlists';
    const emptyTitle = document.createElement('div');
    emptyTitle.className = 'shelf-empty-title';
    emptyTitle.textContent = 'No playlists yet.';
    emptyPlaylists.append(emptyTitle);
    rootEl.append(emptyPlaylists);
    emptyPlaylistsEl = emptyPlaylists;
  }
  buildArtistEntries();
  playlistsDirty = true;
  syncLibraryGuidance();
  applyVisibility();
  syncAllIconTone();
  bootSettleTimer = window.setTimeout(settleBoot, 2000);
  appBus.on('session-restored', settleBoot);

  void window.mr.getSettings().then((s) => {
    if (s.shelfLens !== 'playlists') return;
    bootLens = 'playlists';
    applyBootLens();
  });

  appBus.on('track-selected', () => {
    syncAllIconTone();
    syncSelectionBloom();
  });

  window.addEventListener('resize', () => {
    shelf?.setRegion(currentRegion(), window.devicePixelRatio || 1);
  });

  libraryStore.onChange(syncLibraryGuidance);

  libraryStore.onChange(() => {
    if (!addFlow || !addScan || scanEnding) return;
    const result = libraryStore.result;
    if (result === null || !resultCoversAdd(result)) return;
    if (!result.ok) {
      scanEnding = true;
      showScanLine('Folder is unreachable');
      scanLineTimer = window.setTimeout(() => {
        hideScanLine();
        finishAddFlow();
      }, 1600);
      return;
    }
    scanEnding = true;
    const reveal = result.tracks.length > 0 ? 0 : undefined;
    scanFinishTimer = window.setTimeout(() => {
      scanFinishTimer = 0;
      hideScanLine();
      finishAddFlow(reveal);
    }, scanRemaining());
  });

  window.mr.onLibraryProgress(({ done, total }) => {
    if (!addScan || scanEnding) return;
    updateScanProgress(done, total);
  });

  appBus.on('vault-add-scan', ({ dirs }) => {
    if (addFlow || dirs.length === 0 || libraryStore.getTrackList().length > 0) return;
    addFlow = true;
    addScan = true;
    scanEnding = false;
    addRoots = dirs.map((d) => `${d.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')}\\`);
    shelfRoot?.classList.add('add-scanning');
    syncLibraryGuidance();
    showScanLine('Scanning.');
  });


  libraryStore.onChange(() => {
    if (!bootSettled) return;
    if (addFlow || addScan) return;
    // close-the-gap law (owner ruling 2026-10-10): while a management scene is
    // out — or its depart is in flight — the scene owns the shelf. The library
    // listener stands down (the playlist listener's guard, mirrored); otherwise
    // it would kill the return slide and yank the field to a random seat or to
    // the playing artist mid-scene.
    if (sceneOpen || inlineRenameActive || commitPending || departure !== null) {
      shelfStale = true;
      return;
    }
    const before = shelfFieldSig();
    const oldEntries = currentEntries();
    const centerIdx = shelf?.centerIndex() ?? -1;
    const centerId = oldEntries[centerIdx]?.id ?? null;
    const rightNeighborId = centerIdx >= 0 ? oldEntries[centerIdx + 1]?.id ?? null : null;
    const leftNeighborId = centerIdx > 0 ? oldEntries[centerIdx - 1]?.id ?? null : null;
    const fullOldIdx = centerId !== null ? artistEntries.findIndex((e) => e.id === centerId) : -1;
    const fullRightId = fullOldIdx >= 0 ? artistEntries[fullOldIdx + 1]?.id ?? null : null;
    const fullLeftId = fullOldIdx > 0 ? artistEntries[fullOldIdx - 1]?.id ?? null : null;
    rebuildActiveLens();
    for (const letter of [...litLetters]) {
      if (!awakeLetters().has(letter)) litLetters.delete(letter);
    }
    if (shelfFieldSig() === before) return;
    applyBootLens();
    const newEntries = currentEntries();
    if (artistRiverOpen && lens === 'artists' && centerId !== null && !newEntries.some((e) => e.id === centerId)) {
      let targetIdx = -1;
      for (const candidate of [rightNeighborId, leftNeighborId, fullRightId, fullLeftId]) {
        if (candidate === null) continue;
        const found = newEntries.findIndex((e) => e.id === candidate);
        if (found >= 0) {
          targetIdx = found;
          break;
        }
      }
      if (targetIdx < 0) {
        targetIdx = newEntries.length > 0 ? Math.min(Math.max(centerIdx, 0), newEntries.length - 1) : 0;
      }
      applyEntries(targetIdx);
      selectedId = newEntries[targetIdx]?.id ?? null;
      syncSelectionBloom();
      return;
    }
    applyEntries(landingIndex(centerId, centerIdx));
  });

  playlistsStore.onChange(() => {
    if (!bootSettled) return;
    if (lens !== 'playlists') {
      playlistsDirty = true;
      schedulePlaylistMosaicPrewarm();
      return;
    }
    if (commitPending || sceneOpen || inlineRenameActive || departure !== null) {
      shelfStale = true;
      return;
    }
    const keepIdx = shelf?.centerIndex() ?? -1;
    const keepId = currentEntries()[keepIdx]?.id ?? selectedId;
    buildPlaylistEntries();
    for (const letter of [...litLetters]) {
      if (!awakeLetters().has(letter)) litLetters.delete(letter);
    }
    applyEntries(landingIndex(keepId, keepIdx));
  });

  playCounts.onChange(() => {
    if (!bootSettled) return;
    if (lens !== 'playlists') {
      playlistsDirty = true;
      return;
    }
    if (commitPending || sceneOpen || departure !== null) {
      shelfStale = true;
      return;
    }
    const keepIdx = shelf?.centerIndex() ?? -1;
    const keepId = currentEntries()[keepIdx]?.id ?? selectedId;
    const before = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
    buildPlaylistEntries();
    const after = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
    if (before === undefined && after === undefined) return;
    applyEntries(landingIndex(keepId, keepIdx));
  });

  appBus.on('artist-river-opened', ({ artist }) => {
    cutDeparture();
    if (artistRevealTimer !== 0) {
      window.clearTimeout(artistRevealTimer);
      artistRevealTimer = 0;
    }
    artistRiverOpen = true;
    freezeShelfForRoom();
    if (artist !== '') seatArtistOnShelf(artist);
    applyVisibility();
    if (artistsDirty) buildArtistEntries();
    worldTone = artistTones.get(`artist:${artist}`) ?? null;
    applyWorldTone();
  });

  appBus.on('artist-river-closing', () => {
    syncHaloPose(true);
    if (artistRevealTimer !== 0) window.clearTimeout(artistRevealTimer);
    artistRevealTimer = window.setTimeout(() => {
      artistRevealTimer = 0;
      if (!artistRiverOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('playlist-river-opened', ({ playlistId }) => {
    cutDeparture();
    if (sceneOpen) closeManagement();
    if (playlistRevealTimer !== 0) {
      window.clearTimeout(playlistRevealTimer);
      playlistRevealTimer = 0;
    }
    playlistRiverOpen = true;
    freezeShelfForRoom();
    applyVisibility();
    let tone = playlistTones.get(`playlist:${playlistId}`) ?? null;
    if (tone === null || playlistsDirty) {
      const pl = playlistsStore.get(playlistId);
      const first = pl !== null ? playlistsStore.liveTracks(pl.tracks)[0] : undefined;
      tone = toneOf(first);
    }
    worldTone = tone;
    applyWorldTone();
  });

  appBus.on('playlist-river-closing', () => {
    syncHaloPose(true);
    if (playlistRevealTimer !== 0) window.clearTimeout(playlistRevealTimer);
    playlistRevealTimer = window.setTimeout(() => {
      playlistRevealTimer = 0;
      if (!playlistRiverOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('queue-river-opened', () => {
    cutDeparture();
    if (sceneOpen) closeManagement();
    if (queueRevealTimer !== 0) {
      window.clearTimeout(queueRevealTimer);
      queueRevealTimer = 0;
    }
    queueRoomOpen = true;
    if (!queueRiverSurface.isSeatedOver()) {
      freezeShelfForRoom();
    }
    applyVisibility();
  });

  appBus.on('queue-river-closing', () => {
    if (queueRiverSurface.isSeatedOver()) return;
    syncHaloPose(true);
    if (queueRevealTimer !== 0) window.clearTimeout(queueRevealTimer);
    queueRevealTimer = window.setTimeout(() => {
      queueRevealTimer = 0;
      if (!queueRoomOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('queue-river-closed', () => {
    if (queueRevealTimer !== 0) {
      window.clearTimeout(queueRevealTimer);
      queueRevealTimer = 0;
    }
    queueRoomOpen = false;
    if (!artistRiverOpen && !playlistRiverOpen && !mostPlayedOpen && !songsRoomOpen && !searchRoomOpen && !overlayOpen && !settingsOpen) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  appBus.on('settings-closing', () => {
    if (artistRiverOpen || playlistRiverOpen || mostPlayedOpen || songsRoomOpen || searchRoomOpen || queueRoomOpen || overlayOpen) {
      return;
    }
    if (settingsRevealTimer !== 0) window.clearTimeout(settingsRevealTimer);
    settingsRevealTimer = window.setTimeout(() => {
      settingsRevealTimer = 0;
      if (!settingsOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('settings-visibility', ({ open }) => {
    if (settingsRevealTimer !== 0) {
      window.clearTimeout(settingsRevealTimer);
      settingsRevealTimer = 0;
    }
    if (open) {
      cutDeparture();
      if (sceneOpen) closeManagement();
      settingsOpen = true;
      freezeShelfForRoom();
      applyVisibility();
      return;
    }
    settingsOpen = false;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  appBus.on('summon-opened', () => {
    cutDeparture();
    if (sceneOpen) closeManagement();
  });

  appBus.on('artist-river-closed', () => {
    if (artistRevealTimer !== 0) {
      window.clearTimeout(artistRevealTimer);
      artistRevealTimer = 0;
    }
    artistRiverOpen = false;
    worldTone = null;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  appBus.on('playlist-river-closed', () => {
    if (playlistRevealTimer !== 0) {
      window.clearTimeout(playlistRevealTimer);
      playlistRevealTimer = 0;
    }
    playlistRiverOpen = false;
    worldTone = null;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  appBus.on('most-played-opened', () => {
    cutDeparture();
    if (sceneOpen) closeManagement();
    if (mostPlayedRevealTimer !== 0) {
      window.clearTimeout(mostPlayedRevealTimer);
      mostPlayedRevealTimer = 0;
    }
    mostPlayedOpen = true;
    freezeShelfForRoom();
    applyVisibility();
    worldTone = playlistsDirty
      ? toneOf(mostPlayed.top(1)[0]?.track)
      : (playlistTones.get(SHELF_MOST_PLAYED_ID) ?? toneOf(mostPlayed.top(1)[0]?.track));
    applyWorldTone();
  });

  appBus.on('most-played-closing', () => {
    syncHaloPose(true);
    if (mostPlayedRevealTimer !== 0) window.clearTimeout(mostPlayedRevealTimer);
    mostPlayedRevealTimer = window.setTimeout(() => {
      mostPlayedRevealTimer = 0;
      if (!mostPlayedOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('most-played-closed', () => {
    if (mostPlayedRevealTimer !== 0) {
      window.clearTimeout(mostPlayedRevealTimer);
      mostPlayedRevealTimer = 0;
    }
    mostPlayedOpen = false;
    worldTone = null;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  appBus.on('songs-room-opened', () => {
    cutDeparture();
    if (sceneOpen) closeManagement();
    if (songsRevealTimer !== 0) {
      window.clearTimeout(songsRevealTimer);
      songsRevealTimer = 0;
    }
    songsRoomOpen = true;
    lensBeforeSongs = lens;
    trackIdBeforeSongs = player.currentTrack?.id ?? null;
    freezeShelfForRoom();
    applyVisibility();
  });

  appBus.on('songs-room-closing', () => {
    syncHaloPose(true);
    if (songsRevealTimer !== 0) window.clearTimeout(songsRevealTimer);
    songsRevealTimer = window.setTimeout(() => {
      songsRevealTimer = 0;
      if (!songsRoomOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('songs-room-closed', () => {
    if (songsRevealTimer !== 0) {
      window.clearTimeout(songsRevealTimer);
      songsRevealTimer = 0;
    }
    songsRoomOpen = false;
    trackIdBeforeSongs = null;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
    if (lensBeforeSongs !== null) {
      const restore = lensBeforeSongs;
      lensBeforeSongs = null;
      if (restore === 'playlists' && playlistsDirty) buildPlaylistEntries();
      const target = restore === 'playlists' && playlistEntries.length === 0 ? 'artists' : restore;
      if (lens !== target) setLens(target, true, false);
    }
  });

  appBus.on('search-room-opened', () => {
    cutDeparture();
    if (sceneOpen) closeManagement();
    if (searchRevealTimer !== 0) {
      window.clearTimeout(searchRevealTimer);
      searchRevealTimer = 0;
    }
    searchRoomOpen = true;
    freezeShelfForRoom();
    applyVisibility();
  });

  appBus.on('search-room-closing', () => {
    if (artistRiverOpen || playlistRiverOpen || mostPlayedOpen || songsRoomOpen || queueRoomOpen || settingsOpen || overlayOpen) {
      return;
    }
    syncHaloPose(true);
    if (searchRevealTimer !== 0) window.clearTimeout(searchRevealTimer);
    searchRevealTimer = window.setTimeout(() => {
      searchRevealTimer = 0;
      if (!searchRoomOpen) return;
      setChromeHidden(false);
    }, 150);
  });

  appBus.on('expanse-visibility', ({ open }) => {
    overlayOpen = open;
    syncHaloPose();
  });

  appBus.on('search-room-closed', () => {
    if (searchRevealTimer !== 0) {
      window.clearTimeout(searchRevealTimer);
      searchRevealTimer = 0;
    }
    searchRoomOpen = false;
    if (!anySurfaceOpen()) {
      shelf?.setFrozen(false);
      setChromeHidden(false);
    }
    applyVisibility();
  });

  (window as unknown as { __shelf?: unknown }).__shelf = {
    visible: () => active,
    lens: () => lens,
    names: () => realEntries().map((e) => e.name),
    entries: () => realEntries(),
    letters: () => realEntries().map((e) => letterOf(e.name)),
    lit: () => [...litLetters],
    scroll: () => shelf?.scrollPosition() ?? 0,
    summonEnterPlaylist: (id: string) => shelfSurface.summonEnterPlaylist(id),
    center: () => shelf?.centerIndex() ?? 0,
    selected: () => selectedId,
    cards: () => shelf?.cardsState() ?? [],
    rect: (id: string) => shelf?.entryRect(id) ?? null,
    goto: (index: number) => shelf?.scrollTo(index),
    managing: () => sceneOpen,
    lastTap: () => lastTapId,
    busy: () => shelf?.isBusy() ?? false,
    contextLog: () => [...contextLog],
    contextClear: () => {
      contextLog.length = 0;
    },
    contextCooldown: () => Math.max(0, Math.round(performance.now() - lastContextAt)),
    addMusic: (paths?: string[]) => triggerAddMusic(paths),
    sceneFocus: () => sceneFocus,
    sceneMode: () => sceneMode,
    leftWord: () => renameEl?.textContent ?? null,
    deleteWord: () => deleteEl?.textContent ?? null,
    variant: () => shelf?.variant() ?? null,
    frozen: () => shelf?.isFrozen() ?? false,
  };
}
