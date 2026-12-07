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
import { deriveAccent } from '../core/palette';
import { fileIntoPlaylist, removePlaylist, libraryForgetArtist, libraryDeleteArtist } from '../core/songActions';
import { ICON_ALL_ARTISTS } from './icons';
import { buildStarfield } from './starfield';
import { createShelf } from './shelf';
import { SHELF_PLUS_ID as PLUS_ID, SHELF_ALL_ID, SHELF_MOST_PLAYED_ID } from './shelf';
import { allArtistsSurface } from './allArtistsSurface';
import { artistRiverSurface } from './artistRiverSurface';
import { playlistRiverSurface } from './playlistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { mostPlayed } from '../core/mostPlayed';
import { cachedMosaicFace, mosaicFace } from '../core/mosaicFace';
import { queueRiverSurface } from './queueRiverSurface';
import type { ShelfEntry, ShelfRegion } from './shelf';
import type { IndexedTrack, LibraryResult } from '../../shared/types';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const RULER_LETTERS: string[] = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];
const PROMPT_RISE_MS = 300;
// the shared beat: every filing exit — added, already there, or created and
// added in one breath — holds the same pause before the field fades back to
// the river (owner ruling 2026-11-30: one rhythm, dialed to 1.2s)
const FILING_HOLD_MS = 1200;
const RESUME_MS = 350;

type Lens = 'artists' | 'playlists';

interface FaceTone {
  palette: string[] | null;
  weights: number[] | undefined;
}

let shelf: ReturnType<typeof createShelf> | null = null;
let browserVisible = false;
let artistRiverOpen = false;
let playlistRiverOpen = false;
let allRiverOpen = false;
let mostPlayedOpen = false;
let active = false;
let lens: Lens = 'artists';
let selectedId: string | null = null;
let artistEntries: ShelfEntry[] = [];
let artistTones = new Map<string, FaceTone>();
let playlistEntries: ShelfEntry[] = [];
let playlistTones = new Map<string, FaceTone>();
// The world you're in is the color you're in (owner law 2026-10-10): an open
// artist/playlist world pushes its own tone; closing releases the app to the
// playing base, and the world's own square rests there until re-chosen.
let worldTone: FaceTone | null = null;
let toneAtBaseId: string | null = null;
let litLetters = new Set<string>();
let rulerKeys = new Map<string, HTMLButtonElement>();
let filing = false;
let filingTrack: IndexedTrack | null = null;
let lensBeforeFiling: Lens | null = null;
let promptOpen = false;
let instrumentsWereOff = false;
let commitPending = false;
let sceneOpen = false;
let sceneId: string | null = null;
let sceneIdx = -1;
let sceneFocus: 'rename' | 'delete' = 'rename';
// 'rename'/'delete' name the LEFT/RIGHT scene slots; what the left slot DOES
// depends on the square under it (spec-artist-management): a playlist renames,
// an artist forgets.
let sceneMode: 'playlist' | 'artist' = 'playlist';
let sceneRiseTimer = 0;
let renameEl: HTMLButtonElement | null = null;
let deleteEl: HTMLButtonElement | null = null;
let deleteHover = false;
let departWordEl: HTMLDivElement | null = null;
let dissolveTimers = new Map<string, number>();
let renameTargetId: string | null = null;
let originalName = '';
let pendingManage: string | null = null;
let pendingCreateLand: { plId: string; idx: number } | null = null;
let suspended: HTMLElement[] = [];
let speakingId: string | null = null;
let speakingWord = '';
let speakTimer = 0;
let resumeTimer = 0;
let promptEl: HTMLDivElement | null = null;
let promptInput: HTMLInputElement | null = null;
let promptWordEl: HTMLDivElement | null = null;
let promptEchoEl: HTMLDivElement | null = null;
let promptStage: 'virgin' | 'typing' | 'message' = 'virgin';
let echoTimer = 0;
let promptPartIndex = -1;
let promptRiseTimer = 0;
let floorEl: HTMLDivElement | null = null;
let lensNav: HTMLElement | null = null;
let lensTitle: HTMLDivElement | null = null;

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

const letterBucket = (name: string): number => (letterOf(name) === '#' ? 1 : 0);

const awakeLetters = (): Set<string> => {
  const awake = new Set(realEntries().map((e) => letterOf(e.name)));
  // the A key counts All Artists as its own (owner ruling 2026-10-10): the
  // door to everything lives at the beginning of the alphabet, so A never
  // sleeps on the artists lens while music exists
  const allEntry = currentEntries().find((e) => e.id === SHELF_ALL_ID);
  if (allEntry !== undefined) awake.add(letterOf(allEntry.name));
  // the hash key never sleeps on the playlists lens: it is the seat of the
  // new-playlist square (owner ask 2026-12-04)
  if (lens === 'playlists') awake.add('#');
  return awake;
};

const realEntries = (): ShelfEntry[] =>
  currentEntries().filter((e) => e.id !== PLUS_ID && e.id !== SHELF_ALL_ID && e.id !== SHELF_MOST_PLAYED_ID);

const vaultState = (): 'none' | 'empty' | 'filled' => {
  const r = libraryStore.result;
  if (r === null || !r.ok || r.roots.length === 0) return 'none';
  return r.tracks.length === 0 ? 'empty' : 'filled';
};

const buildArtistEntries = (): void => {
  const result = libraryStore.result;
  artistEntries = [];
  artistTones = new Map();
  if (result === null || !result.ok) {
    if (vaultState() === 'none' && !addScan) artistEntries.push(addMusicEntry());
    return;
  }
  let totalSongs = 0;
  const allAlbums = new Set<string>();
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
    totalSongs += 1;
    allAlbums.add(track.album !== null && track.album.trim() !== '' ? track.album : '');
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
  const names = [...groups.keys()].sort((a, b) => letterBucket(a) - letterBucket(b) || byName(a, b));
  for (const name of names) {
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
  }
  if (result.tracks.length > 0) {
    artistEntries.unshift({
      id: SHELF_ALL_ID,
      name: 'All artists',
      ledger: `${plural(totalSongs, 'song')} · ${plural(allAlbums.size, 'album')}`,
      art: null,
      initial: '',
      icon: ICON_ALL_ARTISTS,
    });
    artistTones.set(SHELF_ALL_ID, { palette: null, weights: undefined });
  }
  if (vaultState() === 'none' && !addScan) artistEntries.push(addMusicEntry());
};

// the square's second row speaks count and length together (owner ask
// 2026-11-29); an empty playlist keeps no second row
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
  playlistEntries = [];
  playlistTones = new Map();
  const faceJobs: Promise<void>[] = [];
  let facesReady = false;
  const playlists = [...playlistsStore.list()].sort(
    (a, b) => letterBucket(a.name) - letterBucket(b.name) || byName(a.name, b.name),
  );
  for (const pl of playlists) {
    const resolved = playlistsStore.resolve(pl.tracks);
    const first = resolved.find((r): r is { track: IndexedTrack } => 'track' in r);
    const tone = toneOf(first?.track);
    const dur = playlistDuration(resolved);
    const entry: ShelfEntry = {
      id: `playlist:${pl.id}`,
      name: pl.name,
      ledger: pl.tracks.length === 0 ? '' : dur !== '' ? `${plural(pl.tracks.length, 'song')} · ${dur}` : plural(pl.tracks.length, 'song'),
      art: first?.track.artFile != null ? mediaUrl(first.track.artFile) : null,
      initial: pl.name.charAt(0).toUpperCase(),
      ref: pl.id,
    };
    playlistEntries.push(entry);
    playlistTones.set(entry.id, tone);
    const tracks = resolved.flatMap((r) => ('track' in r ? [r.track] : []));
    faceJobs.push(
      mosaicFace(tracks).then((face) => {
        if (face.url === null) return;
        const seat = playlistEntries.find((e) => e.id === entry.id);
        if (seat === undefined || seat.art === face.url) return;
        seat.art = face.url;
        facesReady = true;
      }),
    );
  }
  const top = mostPlayed.top(25).map((i) => i.track);
  if (top.length > 0) {
    const cachedFace = cachedMosaicFace(top);
    const entry: ShelfEntry = {
      id: SHELF_MOST_PLAYED_ID,
      name: 'In Orbit',
      ledger: 'Your top songs',
      art: cachedFace?.url ?? null,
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
    faceJobs.push(
      mosaicFace(top).then((face) => {
        if (face.url === null) return;
        const seat = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
        if (seat === undefined || seat.art === face.url) return;
        seat.art = face.url;
        facesReady = true;
      }),
    );
  }
  playlistEntries.push({
    id: PLUS_ID,
    name: 'New Playlist',
    ledger: '',
    art: null,
    initial: '+',
  });
  if (faceJobs.length > 0) {
    void Promise.all(faceJobs).then(() => {
      if (facesReady && !filing && lens === 'playlists') applyEntries();
    });
  }
};

const currentEntries = (): ShelfEntry[] => {
  if (lens === 'artists') return artistEntries;
  return filing ? playlistEntries.filter((e) => e.id !== SHELF_MOST_PLAYED_ID) : playlistEntries;
};

const currentTones = (): Map<string, FaceTone> => (lens === 'artists' ? artistTones : playlistTones);

const focusIndex = (): number => {
  const entries = currentEntries();
  const n = entries.length;
  if (n === 0) return 0;
  if (lens === 'artists') {
    const cur = player.currentTrack;
    if (cur !== null) {
      const name = primaryOf(cur);
      if (name !== null) {
        const idx = entries.findIndex((e) => e.name === name);
        if (idx >= 0) return idx;
      }
    }
    if (n <= 1) return 0;
    return 1 + Math.floor(Math.random() * (n - 1));
  }
  if (lens === 'playlists') {
    const orbit = entries.findIndex((e) => e.id === SHELF_MOST_PLAYED_ID);
    if (orbit >= 0) return orbit;
  }
  for (let i = 0; i < n; i++) {
    if (entries[i]?.id !== PLUS_ID) return i;
  }
  return 0;
};

const applyEntries = (forcedTarget?: number): void => {
  if (shelf === null) return;
  const entries = currentEntries();
  shelf.setEntries(entries);
  let target = forcedTarget ?? focusIndex();
  if (litLetters.size > 0) {
    const litIdx = entries.findIndex(
      (e) => e.id !== PLUS_ID && litLetters.has(letterOf(e.name)),
    );
    if (litIdx >= 0) target = litIdx;
  }
  shelf.scrollTo(target);
  syncRuler();
  syncLit();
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
  if (bootLens !== 'playlists' || !bootSettled || libraryAddable()) return;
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
  buildArtistEntries();
  buildPlaylistEntries();
  applyBootLens();
  applyEntries();
  mark('shelf-built');
};

const pushTone = (): void => {
  if (selectedId === null) return;
  if (toneAtBaseId !== null) {
    if (selectedId === toneAtBaseId) return;
    toneAtBaseId = null;
  }
  const tone = currentTones().get(selectedId);
  if (tone === undefined) return;
  if (tone.palette === null) {
    uiTheme.popSelection();
    return;
  }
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
  document.documentElement.style.setProperty('--all-icon', accent.a);
};

// The selection bloom's colors are re-derived, not a snapshot: an artist square
// keeps its own tone, an artless square (All Artists) follows the playing song —
// so a track change cannot leave the glow wearing the previous song's colors.
const syncSelectionBloom = (): void => {
  if (selectedId === null) return;
  const tone = currentTones().get(selectedId);
  const own = tone?.palette ?? null;
  const cur = player.currentTrack;
  const accent = deriveAccent(own ?? cur?.palette ?? null, own !== null ? tone?.weights : cur?.paletteWeights);
  shelf?.setSelected(selectedId, { ledger: accent.b, ring: accent.a, glow: accent.g });
};

const highlight = (index: number): void => {
  const entry = currentEntries()[index];
  if (entry === undefined) {
    selectedId = null;
    shelf?.setSelected(null);
    uiTheme.popSelection();
    return;
  }
  // The action squares never wear the selection glow (owner law 2026-10-10);
  // filing keeps its focus glow — a different job. THE EXCEPTION (owner ruling
  // 2026-10-12): the new:playlist square, centered and alone on a playlists
  // lens with no playlists, glows like any regular playlist would.
  const loneNewPlaylist =
    entry.id === PLUS_ID && lens === 'playlists' && currentEntries().length === 1;
  if (!filing && !loneNewPlaylist && (entry.id === PLUS_ID || entry.id === ADD_MUSIC_ID)) {
    selectedId = null;
    shelf?.setSelected(null);
    uiTheme.popSelection();
    return;
  }
  selectedId = entry.id;
  syncSelectionBloom();
  pushTone();
};

let lensButtons: { artists: HTMLButtonElement; playlists: HTMLButtonElement } | null = null;

const syncLensButtons = (): void => {
  if (lensButtons === null) return;
  lensButtons.artists.classList.toggle('on', lens === 'artists');
  lensButtons.playlists.classList.toggle('on', lens === 'playlists');
  lensNav?.classList.toggle('filing', filing);
};

const buildLensSwitcher = (root: HTMLElement): void => {
  const nav = document.createElement('nav');
  nav.id = 'shelf-lens';
  const artists = document.createElement('button');
  artists.type = 'button';
  artists.textContent = 'Artists';
  const playlists = document.createElement('button');
  playlists.type = 'button';
  playlists.textContent = 'Playlists';
  artists.addEventListener('click', () => setLens('artists'));
  playlists.addEventListener('click', () => setLens('playlists'));
  lensTitle = document.createElement('div');
  lensTitle.className = 'shelf-lens-title';
  lensTitle.textContent = 'Choose a playlist';
  nav.append(artists, playlists, lensTitle);
  root.append(nav);
  lensButtons = { artists, playlists };
  lensNav = nav;
  syncLensButtons();
};

const syncRuler = (): void => {
  const awake = awakeLetters();
  for (const [letter, key] of rulerKeys) {
    key.classList.toggle('dead', !awake.has(letter));
    key.classList.toggle('lit', litLetters.has(letter));
  }
};

const syncLit = (): void => {
  if (shelf === null) return;
  if (litLetters.size === 0) {
    shelf.setLitIds(null);
    return;
  }
  shelf.setLitIds(
    currentEntries()
      .filter((e) => e.id !== PLUS_ID && litLetters.has(letterOf(e.name)))
      .map((e) => e.id),
  );
};

const clearLit = (): void => {
  if (litLetters.size === 0) return;
  litLetters.clear();
  syncRuler();
  syncLit();
};

const onLetterClick = (letter: string): void => {
  if (!active || promptOpen) return;
  // the hash seat belongs to the new-playlist square on the playlists lens:
  // a pure jump, never a lit filter (owner ask 2026-12-04)
  if (letter === '#' && lens === 'playlists') {
    const idx = currentEntries().findIndex((e) => e.id === PLUS_ID);
    if (idx >= 0) shelf?.glideTo(idx);
    return;
  }
  if (!awakeLetters().has(letter)) return;
  if (litLetters.has(letter)) {
    litLetters.delete(letter);
    syncRuler();
    syncLit();
    return;
  }
  litLetters.add(letter);
  syncRuler();
  syncLit();
  const idx = currentEntries().findIndex((e) => e.id !== PLUS_ID && letterOf(e.name) === letter);
  if (idx >= 0) shelf?.glideTo(idx);
};

const buildLetterRuler = (root: HTMLElement): void => {
  const bar = document.createElement('div');
  bar.id = 'shelf-ruler';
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

const setLens = (next: Lens, force = false): void => {
  if (promptOpen) closePrompt(false); // no shelf move happens under a live naming prompt
  bootLens = null; // a manual choice supersedes the pending boot lens
  if (lens === next || shelf === null) return;
  if (!force && !filing && (artistRiverOpen || playlistRiverOpen || allRiverOpen || mostPlayedOpen)) return;
  lens = next;
  clearLit();
  syncLensButtons();
  applyEntries();
  void window.mr.updateSettings({ shelfLens: next });
};

const currentRegion = (): ShelfRegion => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const applyVisibility = (): void => {
  active = filing || (browserVisible && !artistRiverOpen && !playlistRiverOpen && !allRiverOpen && !mostPlayedOpen);
  const show = filing || browserVisible || artistRiverOpen || playlistRiverOpen || allRiverOpen || mostPlayedOpen;
  shelf?.setVisible(show);
  // The vault line reads live rects; the root un-hides synchronously but the cards
  // may still be mounting, so re-seat the line after the first renders and once more
  // on a tail (a boot where nothing else re-syncs it).
  if (show) {
    requestAnimationFrame(() => requestAnimationFrame(syncVaultLine));
    window.setTimeout(syncVaultLine, 900);
  }
  document.body.classList.toggle('shelf-active', active);
  if (!active) {
    pendingGesture = null;
    uiTheme.popSelection();
  } else {
    pushTone();
  }
};

const suspendWorlds = (): void => {
  suspended = [];
  const hide = (id: string): void => {
    const el = document.getElementById(id);
    if (el === null || el.style.display === 'none') return;
    el.dataset.preFilingDisplay = el.style.display;
    el.style.display = 'none';
    suspended.push(el);
  };
  if (queueRiverSurface.isOpen()) {
    hide('queue-river');
    hide('queue-river-floor');
  }
  if (mostPlayedRiverSurface.isOpen()) {
    hide('most-played-river');
    hide('most-played-river-floor');
  }
  hide('queue-title');
  if (
    playlistRiverSurface.isOpen() ||
    artistRiverSurface.isOpen() ||
    allArtistsSurface.isOpen() ||
    mostPlayedRiverSurface.isOpen()
  ) {
    hide('world-title');
  }
  if (playlistRiverSurface.isOpen()) {
    hide('playlist-river');
    hide('playlist-river-floor');
  }
  if (artistRiverSurface.isOpen()) {
    hide('artist-river');
    hide('artist-river-floor');
  }
  if (allArtistsSurface.isOpen()) {
    hide('all-river');
    hide('all-river-floor');
  }
};

const resumeWorlds = (): void => {
  for (const el of suspended.splice(0)) {
    el.style.opacity = '0';
    el.style.display = el.dataset.preFilingDisplay ?? '';
    delete el.dataset.preFilingDisplay;
    window.setTimeout(() => {
      el.style.transition = 'opacity 800ms var(--ease-drift)';
      el.style.opacity = '';
      window.setTimeout(() => {
        el.style.transition = '';
      }, 840);
    }, 30);
  }
};

const beginFiling = (track: IndexedTrack): boolean => {
    if (shelf === null) return false;
  if (filing) {
    filingTrack = track;
    return true;
  }
  filingTrack = track;
  filing = true;
  closeManagement(false);
  instrumentsWereOff = shelfRoot?.classList.contains('instruments-off') ?? false;
  shelfRoot?.classList.remove('instruments-off');
  shelfRoot?.classList.add('filing');
  shelf.cancelTransit();
  suspendWorlds();
  floorEl?.classList.add('on');
  // filing's lens is temporary: the field you came from is remembered and
  // restored when filing ends — the saved preference is never touched
  // (owner ruling 2026-11-30: Esc from the river walks home, one stage)
  lensBeforeFiling = lens;
  if (lens !== 'playlists') {
    lens = 'playlists';
    clearLit();
    applyEntries(shelf.centerIndex());
  } else {
    syncRuler();
    syncLit();
  }
  syncLensButtons();
  applyVisibility();
  highlight(shelf.centerIndex());
  return true;
};

const endFiling = (immediate = false): void => {
    if (!filing) return;
  filing = false;
  filingTrack = null;
  closePrompt(false);
  shelf?.cancelTransit();
  promptPartIndex = -1;
  floorEl?.classList.remove('on');
  window.setTimeout(() => {
    if (!filing) {
      // the word and its dim hold through the whole fade-back and release
      // only once the field is hidden — the un-dim runs off-screen, nothing
      // pops (owner ruling 2026-11-30: one clock for the exit)
      hideSpeak();
      shelfRoot?.classList.remove('filing');
      if (instrumentsWereOff) shelfRoot?.classList.add('instruments-off');
      instrumentsWereOff = false;
      clearLit();
      syncLensButtons();
    }
  }, 850);
  window.setTimeout(() => {
    if (filing) return;
    commitPending = false;
    buildPlaylistEntries();
    const home = lensBeforeFiling;
    lensBeforeFiling = null;
    if (home !== null && lens !== home) {
      lens = home;
      clearLit();
      applyEntries(shelf?.centerIndex() ?? 0);
      syncLensButtons();
    } else {
      shelf?.setEntries(currentEntries());
    }
  }, 870);
  applyVisibility();
  if (resumeTimer !== 0) window.clearTimeout(resumeTimer);
  if (immediate) {
    resumeWorlds();
    return;
  }
  resumeTimer = window.setTimeout(() => {
    resumeTimer = 0;
    resumeWorlds();
  }, RESUME_MS);
};

const setPromptStage = (next: 'virgin' | 'typing' | 'message'): void => {
  promptStage = next;
  promptEl?.classList.toggle('virgin', next === 'virgin');
  promptEl?.classList.toggle('typing', next === 'typing');
  promptEl?.classList.toggle('message', next === 'message');
  if (next === 'message') setTextLines(false); // the typed text and its lines leave together; the closing word keeps its own
};

const showSpeak = (id: string, word: string, holdMs: number): void => {
  window.clearTimeout(speakTimer);
  speakingId = id;
  speakingWord = word;
  shelf?.speak(id, word);
  if (holdMs > 0) {
    speakTimer = window.setTimeout(() => hideSpeak(), holdMs);
  }
};

const hideSpeak = (): void => {
  window.clearTimeout(speakTimer);
  speakingId = null;
  speakingWord = '';
  shelf?.speak(null);
};

const commitFile = (entry: ShelfEntry): void => {
  const track = filingTrack;
  const plId = entry.ref;
  if (track === null || plId === undefined) return;
  commitPending = true;
  void fileIntoPlaylist(plId, track).then((outcome) => {
    if (!filing) return;
    if (outcome === 'added') {
      showSpeak(entry.id, 'Added', 0);
      window.setTimeout(() => endFiling(), FILING_HOLD_MS);
    } else if (outcome === 'alreadyInPlaylist') {
      showSpeak(entry.id, 'Already there', 0);
      window.setTimeout(() => endFiling(), FILING_HOLD_MS);
    } else {
      endFiling();
    }
  });
};

// the standing population of the naming prompt: fifteen void-style motes that
// are simply THERE while the prompt is open — unbothered by typing, gone when
// it closes. The Stars setting silences them like every sky.
const SCATTER_COUNT = 15;
let scatterTimer = 0;

const maintainScatter = (): void => {
  if (promptEl === null || promptInput === null) return;
  if (document.documentElement.classList.contains('no-bezel-stars')) return;
  if (promptDust === null) {
    promptDust = document.createElement('div');
    promptDust.className = 'prompt-dust';
    promptDust.setAttribute('aria-hidden', 'true');
    promptEl.append(promptDust);
  }
  const hostR = promptDust.getBoundingClientRect();
  const inputR = promptInput.getBoundingClientRect();
  const textR = promptDustMirror?.getBoundingClientRect();
  const midX = inputR.left + inputR.width / 2;
  const textW = promptInput.value !== '' && textR ? textR.width : 0;
  const spread = Math.max(textW / 2 + 16, 130);
  const midY = inputR.top + inputR.height / 2 - hostR.top;
  const missing = SCATTER_COUNT - promptDust.querySelectorAll('[data-scatter]').length;
  for (let i = 0; i < missing; i++) {
    const dot = document.createElement('span');
    dot.setAttribute('data-scatter', '');
    dot.style.left = `${Math.round(midX - spread + Math.random() * (spread * 2) - hostR.left)}px`;
    dot.style.top = `${Math.round(midY + (Math.random() - 0.5) * 110 - hostR.top)}px`;
    dot.style.setProperty('--dx', `${(Math.random() * 16 - 8).toFixed(1)}px`);
    dot.style.setProperty('--dy', `${(Math.random() * 14 - 7).toFixed(1)}px`);
    dot.style.setProperty('--dd', `${(7 + Math.random() * 6).toFixed(1)}s`);
    dot.style.setProperty('--d2', `${(4.5 + Math.random() * 4).toFixed(1)}s`);
    dot.style.setProperty('--do', `${(0.18 + Math.random() * 0.28).toFixed(2)}`);
    dot.style.animationDelay = `${(-Math.random() * 3).toFixed(1)}s, ${(-Math.random() * 4).toFixed(1)}s`;
    dot.addEventListener('animationend', (e) => {
      if (e.animationName === 'void-dust-life') dot.remove();
    });
    promptDust.append(dot);
  }
};

// the stirred sky, variant B: every keystroke breathes a mote or two into
// being AROUND THE NAME — soft round dots of the sky material (not the
// cursor's particles), hugging the text's own width, drifting up and gone in
// a breath. The Stars setting silences every sky, this one included.
let promptDust: HTMLDivElement | null = null;
let promptDustMirror: HTMLSpanElement | null = null;
let promptTextLineL: HTMLDivElement | null = null;
let promptTextLineR: HTMLDivElement | null = null;

const setTextLines = (on: boolean): void => {
  promptTextLineL?.classList.toggle('on', on);
  promptTextLineR?.classList.toggle('on', on);
};

const stirPromptDust = (): void => {
  if (promptEl === null || promptInput === null || document.documentElement.classList.contains('no-bezel-stars')) return;
  if (promptInput.value === '') {
    setTextLines(false);
    return;
  }
  if (promptDust === null) {
    promptDust = document.createElement('div');
    promptDust.className = 'prompt-dust';
    promptDust.setAttribute('aria-hidden', 'true');
    promptEl.append(promptDust);
  }
  if (promptDustMirror === null) {
    promptDustMirror = document.createElement('span');
    promptDustMirror.className = 'shelf-prompt-input prompt-dust-mirror';
    promptDustMirror.setAttribute('aria-hidden', 'true');
    promptEl.append(promptDustMirror);
  }
  if (promptTextLineL === null || promptTextLineR === null) {
    promptTextLineL = document.createElement('div');
    promptTextLineL.className = 'prompt-text-line left';
    promptTextLineL.setAttribute('aria-hidden', 'true');
    promptTextLineR = document.createElement('div');
    promptTextLineR.className = 'prompt-text-line right';
    promptTextLineR.setAttribute('aria-hidden', 'true');
    promptEl.append(promptTextLineL, promptTextLineR);
  }
  promptDustMirror.textContent = promptInput.value;
  setTextLines(true);
  const hostR = promptDust.getBoundingClientRect();
  const elR = promptEl.getBoundingClientRect();
  const inputR = promptInput.getBoundingClientRect();
  const textR = promptDustMirror.getBoundingClientRect();
  // the mirror is parked off-screen on purpose — only its WIDTH is truth.
  // the text's real seat is centered in the input, so derive it from there.
  const midX = inputR.left + inputR.width / 2;
  const textLeft = midX - textR.width / 2;
  const textRight = midX + textR.width / 2;
  // the lines ride the name: they stand 14px outside the text's own width
  if (promptTextLineL !== null) promptTextLineL.style.right = `${Math.round(elR.right - textLeft + 14)}px`;
  if (promptTextLineR !== null) promptTextLineR.style.left = `${Math.round(textRight - elR.left + 14)}px`;
  const midY = Math.round(inputR.top + inputR.height / 2 - elR.top);
  if (promptTextLineL !== null) promptTextLineL.style.top = `${midY}px`;
  if (promptTextLineR !== null) promptTextLineR.style.top = `${midY}px`;
  // the standing population: fifteen void-style motes that are simply THERE
  // while the naming prompt is open — unbothered by typing
  maintainScatter();
  const sparkCount = promptDust.querySelectorAll('span:not([data-scatter])').length;
  if (sparkCount >= 14) return;
  const cx = inputR.left + inputR.width / 2;
  const half = Math.max(textR.width / 2 + 16, 34);
  const x0 = cx - half;
  const x1 = cx + half;
  const spawn = Math.min(1 + (Math.random() < 0.5 ? 1 : 0), 14 - sparkCount);
  for (let i = 0; i < spawn; i++) {
    const dot = document.createElement('span');
    dot.style.left = `${Math.round(x0 + Math.random() * (x1 - x0) - hostR.left)}px`;
    dot.style.top = `${Math.round(inputR.top + inputR.height / 2 - hostR.top + (Math.random() - 0.5) * 30)}px`;
    dot.style.setProperty('--dx', `${(Math.random() * 20 - 10).toFixed(1)}px`);
    dot.style.setProperty('--dy', `${(-(10 + Math.random() * 16)).toFixed(1)}px`);
    dot.style.setProperty('--dd', `${(1.8 + Math.random() * 1.2).toFixed(2)}s`);
    dot.style.setProperty('--do', `${(0.4 + Math.random() * 0.35).toFixed(2)}`);
    dot.addEventListener('animationend', () => dot.remove());
    promptDust.append(dot);
  }
};

const openPrompt = (idx: number): void => {
  if (promptEl === null || promptInput === null || promptOpen || idx < 0) return;
  promptOpen = true;
  promptPartIndex = idx;
  selectedId = null;
  shelf?.setSelected(null);
  promptDust?.replaceChildren();
  setTextLines(false);
  if (echoTimer !== 0) {
    window.clearTimeout(echoTimer);
    echoTimer = 0;
  }
  if (promptEchoEl !== null) promptEchoEl.textContent = '';
  promptInput.value = '';
  setPromptStage('virgin');
  shelf?.beginTransit(idx);
  if (promptRiseTimer !== 0) window.clearTimeout(promptRiseTimer);
  promptRiseTimer = window.setTimeout(() => {
    promptRiseTimer = 0;
    if (!promptOpen) return;
    promptEl?.classList.add('on');
    maintainScatter();
    if (scatterTimer === 0) scatterTimer = window.setInterval(maintainScatter, 900);
    requestAnimationFrame(() => promptInput?.focus());
  }, PROMPT_RISE_MS);
};

const closePrompt = (restore = true): void => {
  if (!promptOpen) return;
  promptOpen = false;
  if (scatterTimer !== 0) {
    window.clearInterval(scatterTimer);
    scatterTimer = 0;
  }
  if (promptRiseTimer !== 0) {
    window.clearTimeout(promptRiseTimer);
    promptRiseTimer = 0;
  }
  if (echoTimer !== 0) {
    window.clearTimeout(echoTimer);
    echoTimer = 0;
  }
  promptEl?.classList.remove('on');
  promptInput?.blur();
  const idx = promptPartIndex;
  promptPartIndex = -1;
  if (restore && idx >= 0) {
    shelf?.beginReturn(idx, () => {});
  }
};

const promptEscape = (): void => {
  if (promptStage === 'message') return;
  if (renameTargetId !== null) {
    if (promptInput !== null && promptInput.value.trim() !== originalName) {
      promptInput.value = originalName;
      setPromptStage('typing');
      if (renameTargetId !== null) {
        setCardDissolved(`playlist:${renameTargetId}`, false);
      }
      return;
    }
    renameTargetId = null;
    closePrompt(false);
    if (sceneOpen) {
      setCardDissolved(`playlist:${renameTargetId}`, false);
      positionScene();
      showSceneWords();
    }
    return;
  }
  if (promptStage === 'virgin') {
    closePrompt();
    return;
  }
  if (echoTimer !== 0) {
    window.clearTimeout(echoTimer);
    echoTimer = 0;
  }
  if (promptEchoEl !== null) promptEchoEl.textContent = '';
  if (promptInput !== null) promptInput.value = '';
  setPromptStage('virgin');
};

const setCardHidden = (id: string, hidden: boolean): void => {
  const el = document.querySelector(`#shelf .shelf-card[data-id="${id}"]`);
  if (el === null || !(el instanceof HTMLElement)) return;
  el.style.visibility = hidden ? 'hidden' : 'visible';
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

const positionScene = (): void => {
  if (sceneId === null || renameEl === null || deleteEl === null) return;
  const rect = shelf?.entryRect(sceneId);
  if (rect == null) return;
  const cy = rect.top + rect.height / 2;
  const gap = 44;
  renameEl.style.left = `${rect.left - gap - renameEl.offsetWidth}px`;
  deleteEl.style.left = `${rect.right + gap}px`;
  renameEl.style.top = `${cy}px`;
  deleteEl.style.top = `${cy}px`;
};

const showSceneWords = (): void => {
  renameEl?.classList.add('on');
  deleteEl?.classList.add('on');
};

const hideSceneWords = (): void => {
  renameEl?.classList.remove('on');
  deleteEl?.classList.remove('on');
};

const syncDeleteLook = (): void => {
  if (deleteEl === null) return;
  const armed = sceneFocus === 'delete' || deleteHover;
  deleteEl.classList.toggle('armed', armed);
  deleteEl.textContent = armed ? 'Confirm?' : 'Delete';
};

const setSceneFocus = (next: 'rename' | 'delete'): void => {
  sceneFocus = next;
  renameEl?.classList.toggle('focused', next === 'rename');
  deleteEl?.classList.toggle('focused', next === 'delete');
  syncDeleteLook();
};

const sceneArrow = (dir: 1 | -1, repeat = false): void => {
  void dir;
  if (!sceneOpen || repeat) return;
  setSceneFocus(sceneFocus === 'rename' ? 'delete' : 'rename');
};

const sceneEnter = (): void => {
  if (!sceneOpen) return;
  if (sceneFocus === 'rename') {
    if (sceneMode === 'artist') performForget();
    else startRename();
  } else if (sceneMode === 'artist') performArtistDelete();
  else performDelete();
};

const isArtistId = (id: string): boolean => id.startsWith('artist:');

const openManagement = (idx: number, id: string, fromMotion = false): void => {
  if (filing || promptOpen || sceneOpen) return;
  const entry = currentEntries()[idx];
  if (entry === undefined) return;
  const artist = isArtistId(id);
  if (artist ? id === SHELF_ALL_ID : entry.ref === undefined) return;
  sceneOpen = true;
  sceneId = id;
  sceneIdx = idx;
  sceneMode = artist ? 'artist' : 'playlist';
  sceneFocus = 'rename';
  deleteHover = false;
  if (renameEl !== null) renameEl.textContent = artist ? 'Forget' : 'Rename';
  highlight(idx);
  if (fromMotion) shelf?.beginTransitFromMotion(idx, true);
  else shelf?.beginTransit(idx, true);
  window.clearTimeout(sceneRiseTimer);
  sceneRiseTimer = window.setTimeout(() => {
    sceneRiseTimer = 0;
    if (!sceneOpen) return;
    positionScene();
    showSceneWords();
  }, 340);
};

const closeManagement = (restore = true): void => {
  if (!sceneOpen) return;
  sceneOpen = false;
  const idx = sceneIdx;
  sceneId = null;
  sceneIdx = -1;
  renameTargetId = null;
  window.clearTimeout(sceneRiseTimer);
  sceneRiseTimer = 0;
  hideSceneWords();
  renameEl?.classList.remove('focused');
  deleteEl?.classList.remove('focused', 'armed');
  if (deleteEl !== null) deleteEl.textContent = 'Delete';
  if (renameEl !== null) renameEl.textContent = 'Rename';
  if (restore && idx >= 0) {
    shelf?.returnFromScene(idx, currentEntries(), () => {
      applyEntries(shelf?.centerIndex() ?? idx);
      highlight(shelf?.centerIndex() ?? idx);
    });
  }
};

// The depart choreography shared by both artist verbs: the word speaks on the
// square's seat, the scene closes, the action lands, the shelf returns without
// the square (mirror of performDelete).
const departArtistSquare = (id: string, idx: number, word: string, action: () => Promise<LibraryResult>, landed: () => void): void => {
  hideSceneWords();
  setCardDissolved(id, true);
  const rect = shelf?.entryRect(id);
  if (departWordEl !== null && rect != null) {
    departWordEl.textContent = word;
    departWordEl.style.left = `${rect.left + rect.width / 2}px`;
    departWordEl.style.top = `${rect.top + rect.height / 2}px`;
    departWordEl.classList.add('on');
  }
  window.setTimeout(() => {
    departWordEl?.classList.remove('on');
    closeManagement(false);
    void action().then((result) => {
      landed();
      if (!result.ok) {
        setCardDissolved(id, false);
        closeManagement(); // the held square glides back; the scene can be re-opened
        return;
      }
      buildArtistEntries();
      // close the gap: the return aims at a SURVIVING square (the follower
      // inherits the freed seat when the last square left), never at the stale
      // seat number — and the neighbors glide, nothing snaps or scrolls.
      const entries = currentEntries();
      const target = Math.min(Math.max(idx, 0), Math.max(0, entries.length - 1));
      shelf?.returnFromScene(target, entries, () => {
        applyEntries(shelf?.centerIndex() ?? target);
        highlight(shelf?.centerIndex() ?? target);
      });
    });
  }, 1000);
};

const performForget = (): void => {
  if (sceneId === null || !isArtistId(sceneId)) return;
  const name = sceneId.slice('artist:'.length);
  const idx = sceneIdx;
  const id = sceneId;
  commitPending = true;
  departArtistSquare(id, idx, 'Forgotten', () => libraryForgetArtist(name), () => {
    commitPending = false;
  });
};

const performArtistDelete = (): void => {
  if (sceneId === null || !isArtistId(sceneId)) return;
  const name = sceneId.slice('artist:'.length);
  const idx = sceneIdx;
  const id = sceneId;
  commitPending = true;
  departArtistSquare(id, idx, 'Deleted', () => libraryDeleteArtist(name, 'all'), () => {
    commitPending = false;
  });
};

const startRename = (): void => {
  if (sceneId === null || promptEl === null || promptInput === null || promptOpen) return;
  const entry = currentEntries().find((e) => e.id === sceneId);
  if (entry === undefined) return;
  originalName = entry.name;
  renameTargetId = entry.ref ?? null;
  if (renameTargetId === null) return;
  hideSceneWords();
  setCardDissolved(sceneId, true);
  promptOpen = true;
  promptPartIndex = sceneIdx;
  promptInput.value = originalName;
  setPromptStage('typing');
  promptEl.classList.add('on');
  requestAnimationFrame(() => {
    promptInput?.focus();
    promptInput?.select();
  });
};


const performDelete = (): void => {
  if (sceneId === null) return;
  const plId = sceneId.slice('playlist:'.length);
  const idx = sceneIdx;
  commitPending = true;
  hideSceneWords();
  setCardDissolved(sceneId, true);
  const rect = shelf?.entryRect(sceneId);
  if (departWordEl !== null && rect != null) {
    departWordEl.textContent = 'Deleted';
    departWordEl.style.left = `${rect.left + rect.width / 2}px`;
    departWordEl.style.top = `${rect.top + rect.height / 2}px`;
    departWordEl.classList.add('on');
  }
  window.setTimeout(() => {
    departWordEl?.classList.remove('on');
    closeManagement(false);
    void removePlaylist(plId).then(() => {
      buildPlaylistEntries();
      commitPending = false;
      shelf?.returnFromScene(idx, currentEntries(), () => {
        applyEntries(shelf?.centerIndex() ?? idx);
        highlight(shelf?.centerIndex() ?? idx);
      });
    });
  }, 1000);
};

const finishCreate = (plId: string): void => {
  closePrompt(false);
  buildPlaylistEntries();
  const newIdx = currentEntries().findIndex((e) => e.id === `playlist:${plId}`);
  if (newIdx < 0) return;
  const newId = `playlist:${plId}`;
  shelf?.setEntries(currentEntries());
  setCardHidden(newId, true);
  selectedId = null;
  shelf?.setSelected(null);
  pendingCreateLand = { plId: newId, idx: newIdx };
  shelf?.glideTo(newIdx);
};

const refuseName = (): void => {
  if (promptEchoEl === null) return;
  promptEchoEl.textContent = 'Name already taken';
  setPromptStage('message');
  if (echoTimer !== 0) window.clearTimeout(echoTimer);
  echoTimer = window.setTimeout(() => {
    echoTimer = 0;
    if (!promptOpen || promptStage !== 'message') return;
    if (promptEchoEl !== null) promptEchoEl.textContent = '';
    setPromptStage(promptInput !== null && promptInput.value !== '' ? 'typing' : 'virgin');
  }, 1300);
};

const commitPrompt = (): void => {
  if (promptInput === null || !promptOpen || promptStage === 'message') return;
  const name = promptInput.value.trim();
  if (name === '') return;
  if (renameTargetId !== null) {
    const targetId = renameTargetId;
    void playlistsStore.rename(targetId, name).then((ok) => {
      if (!ok) {
        refuseName();
        return;
      }
      closePrompt(false);
      setCardDissolved(`playlist:${targetId}`, false);
      showSpeak(`playlist:${targetId}`, 'Renamed', 0);
      const idx = sceneIdx >= 0 ? sceneIdx : shelf?.centerIndex() ?? 0;
      window.setTimeout(() => {
        hideSpeak();
        closeManagement(false);
        buildPlaylistEntries();
        const newIdx = currentEntries().findIndex((e) => e.id === `playlist:${targetId}`);
        const target = newIdx >= 0 ? newIdx : idx;
        shelf?.returnFromScene(target, currentEntries(), () => {
          applyEntries(target);
          highlight(target);
        });
      }, 1000);
    });
    return;
  }
  const track = filingTrack;
  void playlistsStore.create(name).then((pl) => {
    if (pl === null) {
      refuseName();
      return;
    }
    if (promptEchoEl !== null) promptEchoEl.textContent = 'Created';
    setPromptStage('message');
    if (echoTimer !== 0) window.clearTimeout(echoTimer);
    echoTimer = window.setTimeout(() => {
      echoTimer = 0;
      if (track === null || !filing) {
        finishCreate(pl.id);
        return;
      }
      // created during filing: file the song, land on the new square, and
      // speak the one word a square ever speaks — then fade back to the
      // river on the shared beat (owner ruling 2026-11-30)
      void fileIntoPlaylist(pl.id, track).then(() => {
        closePrompt(false);
        shelf?.cancelTransit();
        buildPlaylistEntries();
        const newId = `playlist:${pl.id}`;
        const newIdx = currentEntries().findIndex((e) => e.id === newId);
        commitPending = false;
        if (newIdx < 0) {
          endFiling();
          return;
        }
        applyEntries(newIdx);
        highlight(newIdx);
        showSpeak(newId, 'Added', 0);
        window.setTimeout(() => endFiling(), FILING_HOLD_MS);
      });
    }, 950);
  });
};

export const shelfSurface = {
  setBrowserVisible(next: boolean): void {
    if (browserVisible === next) return;
    browserVisible = next;
    if (filing && !next) endFiling();
    if (sceneOpen && !next) closeManagement(false);
    applyVisibility();
  },
  isFiling(): boolean {
    return filing;
  },
  isManaging(): boolean {
    return sceneOpen;
  },
  clearOnEscape(): boolean {
    if (!active) return false;
    if (promptOpen) {
      promptEscape();
      return true;
    }
    if (sceneOpen) {
      closeManagement();
      return true;
    }
    if (filing) {
      endFiling();
      return true;
    }
    if (litLetters.size === 0) return false;
    clearLit();
    return true;
  },
  step(dir: 1 | -1, repeat = false): void {
    if (!active) return;
    toneAtBaseId = null; // arrows are explicit choices: the tint returns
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
    const next = (((idx + dir) % n) + n) % n;
    const entry = entries[next];
    if (entry === undefined) return;
    highlight(next);
    shelf?.glideTo(next);
  },
  stepRelease(): void {
    shelf?.stepRelease();
  },
  summonEnter(name: string, focus?: { dimToAlbum?: string; focusTrackId?: string }): boolean {
    if (filing) endFiling(true);
    closeManagement(false);
    toneAtBaseId = null; // a summon is an explicit choice: the tint returns
    if (mostPlayedRiverSurface.isOpen()) {
      enteredRiver = null;
      mostPlayedRiverSurface.close();
      if (lens !== 'artists') setLens('artists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnter(name, focus);
      }, 340);
      return true;
    }
    if (artistRiverSurface.isOpen()) {
      enteredRiver = null;
      artistRiverSurface.close();
      if (lens !== 'artists') setLens('artists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnter(name, focus);
      }, 340);
      return true;
    }
    if (playlistRiverSurface.isOpen()) {
      enteredRiver = null;
      playlistRiverSurface.close();
      if (lens !== 'artists') setLens('artists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnter(name, focus);
      }, 340);
      return true;
    }
    if (allArtistsSurface.isOpen()) {
      enteredRiver = null;
      allArtistsSurface.close();
      if (lens !== 'artists') setLens('artists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnter(name, focus);
      }, 340);
      return true;
    }
    if (shelf === null || !active) return false;
    shelf.cancelTransit();
    if (lens !== 'artists') {
      setLens('artists');
      window.setTimeout(() => {
        shelfSurface.summonEnter(name, focus);
      }, 480);
      return true;
    }
    const idx = artistEntries.findIndex((e) => e.name === name);
    if (idx < 0) return false;
    const entry = artistEntries[idx];
    if (entry === undefined) return false;
    pendingGesture = { name: entry.name, idx, focus };
    highlight(idx);
    shelf?.glideTo(idx, 1.9, 500);
    return true;
  },
  summonEnterPlaylist(id: string): boolean {
    if (filing) endFiling(true);
    closeManagement(false);
    toneAtBaseId = null;
    if (artistRiverSurface.isOpen()) {
      enteredRiver = null;
      artistRiverSurface.close();
      if (lens !== 'playlists') setLens('playlists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnterPlaylist(id);
      }, 340);
      return true;
    }
    if (playlistRiverSurface.isOpen()) {
      enteredRiver = null;
      playlistRiverSurface.close();
      if (lens !== 'playlists') setLens('playlists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnterPlaylist(id);
      }, 340);
      return true;
    }
    if (allArtistsSurface.isOpen()) {
      enteredRiver = null;
      allArtistsSurface.close();
      if (lens !== 'playlists') setLens('playlists', true);
      else applyEntries();
      window.setTimeout(() => {
        shelfSurface.summonEnterPlaylist(id);
      }, 340);
      return true;
    }
    if (shelf === null || !active) return false;
    shelf.cancelTransit();
    if (lens !== 'playlists') {
      setLens('playlists');
      window.setTimeout(() => {
        shelfSurface.summonEnterPlaylist(id);
      }, 480);
      return true;
    }
    const idx = playlistEntries.findIndex((e) => e.ref === id);
    if (idx < 0) return false;
    const entry = playlistEntries[idx];
    if (entry === undefined) return false;
    pendingGesture = { name: entry.name, idx };
    highlight(idx);
    shelf?.glideTo(idx, 1.9, 500);
    return true;
  },
  activateCenter(): void {
    if (!active) return;
    toneAtBaseId = null;
    if (sceneOpen) {
      sceneEnter();
      return;
    }
    if (shelf?.isBusy() === true) return;
    const idx = shelf?.centerIndex() ?? -1;
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    if (promptOpen) return;
    if (filing) {
      const focusedIdx = selectedId !== null ? currentEntries().findIndex((e) => e.id === selectedId) : -1;
      const target = focusedIdx >= 0 ? currentEntries()[focusedIdx] : entry;
      if (target === undefined) return;
      if (target.id !== PLUS_ID && target.id !== SHELF_ALL_ID && litLetters.size > 0 && !litLetters.has(letterOf(target.name))) return;
      const tIdx = focusedIdx >= 0 ? focusedIdx : idx;
      highlight(tIdx);
      if (target.id === PLUS_ID) openPrompt(tIdx);
      else commitFile(target);
      return;
    }
    if (entry.id === PLUS_ID) {
      openPrompt(idx);
      return;
    }
    if (entry.id === ADD_MUSIC_ID) {
      highlight(idx);
      void triggerAddMusic();
      return;
    }
    if (lens === 'playlists' && entry.ref === undefined) return;
    if (entry.id !== SHELF_ALL_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
    enterCurrent(entry, idx);
  },
};

const ENTRANCE_RISE_MS = 140;

let pendingGesture: { name: string; idx: number; focus?: { dimToAlbum?: string; focusTrackId?: string } } | null = null;
let shelfRoot: HTMLElement | null = null;
let enteredRiver: 'artists' | 'playlists' | 'all' | null = null;
let guidanceTitle: HTMLDivElement | null = null;
let guidanceSub: HTMLDivElement | null = null;
let guidanceBtn: HTMLButtonElement | null = null;

const syncLibraryGuidance = (): void => {
  const result = libraryStore.result;
  const dead = result === null || !result.ok || result.tracks.length === 0;
  const fresh = libraryAddable();
  shelfRoot?.classList.toggle('library-empty', dead);
  shelfRoot?.classList.toggle('library-fresh', fresh);
  if (fresh && lens === 'playlists') setLens('artists');
  if (guidanceTitle === null || guidanceSub === null) return;
  guidanceTitle.textContent = '';
  guidanceSub.textContent = '';
  if (guidanceBtn !== null) guidanceBtn.hidden = fresh || dead;
  syncVaultLine();
};

let vaultLine: HTMLDivElement | null = null;

const ensureVaultLine = (): HTMLDivElement => {
  if (vaultLine !== null) return vaultLine;
  const node = document.createElement('div');
  node.id = 'shelf-vault-line';
  shelfRoot?.append(node);
  vaultLine = node;
  return node;
};

let emptyWorld: HTMLDivElement | null = null;

const ensureEmptyWorld = (): HTMLDivElement => {
  if (emptyWorld !== null) return emptyWorld;
  const node = document.createElement('div');
  node.id = 'shelf-empty-world';
  const crown = document.createElement('div');
  crown.className = 'empty-crown';
  crown.textContent = 'This world is empty';
  const sub = document.createElement('div');
  sub.className = 'empty-sub';
  sub.innerHTML = 'Drag and drop music files into MOTIVE, or add them manually to this folder.<br>Alternatively, choose a new music folder by going to SETTINGS → LIBRARY.';
  node.append(crown, sub);
  shelfRoot?.append(node);
  emptyWorld = node;
  return node;
};

const syncEmptyWorld = (on: boolean): void => {
  if (shelfRoot === null) return;
  const node = ensureEmptyWorld();
  if (!on) {
    node.classList.remove('on');
    return;
  }
  const rootRect = shelfRoot.getBoundingClientRect();
  node.style.left = `${Math.round(window.innerWidth / 2 - rootRect.left)}px`;
  node.style.top = `${Math.round(window.innerHeight / 2 - rootRect.top)}px`;
  if (!node.classList.contains('on')) {
    void node.offsetWidth;
    node.classList.add('on');
  }
};

const syncVaultLine = (): void => {
  if (shelfRoot === null) return;
  const line = ensureVaultLine();
  const state = vaultState();
  if (state !== 'none' || addScan) {
    line.classList.remove('on');
    syncEmptyWorld(!addScan && libraryAddable());
    return;
  }
  syncEmptyWorld(false);
  line.textContent = 'Choose where MOTIVE scans for songs';
  const rootRect = shelfRoot.getBoundingClientRect();
  const topbar = document.getElementById('topbar');
  const topbarBottom = topbar !== null ? topbar.getBoundingClientRect().bottom : 52;
  const square = shelfRoot.querySelector<HTMLElement>('#shelf .shelf-card[data-id="add:music"] .shelf-face');
  // The line is absolutely positioned in the root, so `top`/`left` are shelf-local;
  // window-space targets must lose the root's own offset (the root sits below the
  // topbar). Virgin state: seated at the band midpoint above the + square. Empty
  // vault: no square exists, so the line owns the screen center.
  const squareLive = square !== null && square.getBoundingClientRect().height > 0;
  if (squareLive) {
    line.style.left = `${Math.round(rootRect.width / 2)}px`;
    line.style.top = `${Math.round((topbarBottom + square.getBoundingClientRect().top) / 2 - rootRect.top)}px`;
  } else {
    line.style.left = `${Math.round(window.innerWidth / 2 - rootRect.left)}px`;
    line.style.top = `${Math.round(window.innerHeight / 2 - rootRect.top)}px`;
  }
  if (!line.classList.contains('on')) {
    void line.offsetWidth;
    line.classList.add('on');
  }
};

const ADD_MUSIC_ID = 'add:music';

const vaultOf = (): string => {
  const r = libraryStore.result;
  return r === null ? '' : (r.roots[0] ?? '');
};

const addMusicEntry = (): ShelfEntry => ({
  id: ADD_MUSIC_ID,
  name: 'Choose a home for your music',
  ledger: 'Motive will scan this folder',
  art: null,
  initial: '+',
});

const libraryAddable = (): boolean => {
  const result = libraryStore.result;
  return result === null || (result.ok && result.tracks.length === 0);
};

let addFlow = false;
let addScan = false;
let addRoots: string[] = [];
let scanLine: HTMLDivElement | null = null;
let scanLineTimer = 0;

const ensureScanLine = (): HTMLDivElement => {
  if (scanLine !== null) return scanLine;
  const node = document.createElement('div');
  node.id = 'shelf-add-scan';
  const crown = document.createElement('div');
  crown.className = 'scan-crown';
  const sub = document.createElement('div');
  sub.className = 'scan-sub';
  node.append(crown, sub);
  shelfRoot?.append(node);
  scanLine = node;
  return node;
};

const scanSubText = (done: number, total: number, lyricsDone: number, lyricsTotal: number): string => {
  const parts: string[] = [];
  if (total > 0) parts.push(`${done}/${total} songs`);
  if (lyricsTotal > 0) parts.push(`${lyricsDone}/${lyricsTotal} lyrics`);
  return parts.join(' · ');
};

const showScanLine = (text: string, sub = ''): void => {
  const line = ensureScanLine();
  if (scanLineTimer !== 0) {
    window.clearTimeout(scanLineTimer);
    scanLineTimer = 0;
  }
  const crown = line.querySelector<HTMLDivElement>('.scan-crown');
  const subEl = line.querySelector<HTMLDivElement>('.scan-sub');
  if (crown !== null) crown.textContent = text;
  if (subEl !== null) {
    subEl.textContent = sub;
    subEl.classList.toggle('on', sub !== '');
  }
  line.classList.add('on');
};

const hideScanLine = (): void => {
  if (scanLineTimer !== 0) {
    window.clearTimeout(scanLineTimer);
    scanLineTimer = 0;
  }
  scanLine?.classList.remove('on');
};

const rebuildShelfEntries = (forcedTarget?: number): void => {
  buildArtistEntries();
  buildPlaylistEntries();
  for (const letter of [...litLetters]) {
    if (!awakeLetters().has(letter)) litLetters.delete(letter);
  }
  applyEntries(forcedTarget);
  syncVaultLine();
  window.setTimeout(syncVaultLine, 750);
};

const finishAddFlow = (reveal?: number): void => {
  addScan = false;
  addFlow = false;
  shelfRoot?.classList.remove('add-scanning');
  shelfRoot?.querySelector('.shelf-card.add-leaving')?.classList.remove('add-leaving');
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

const triggerAddMusic = (paths?: string[]): boolean => {
  if (addFlow) return false;
  if (vaultOf() !== '') {
    void window.mr.vaultReveal();
    return true;
  }
  addFlow = true;
  const home = Array.isArray(paths) && typeof paths[0] === 'string' ? paths[0] : undefined;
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
    shelfRoot?.classList.add('add-scanning');
    const card =
      shelfRoot !== null
        ? [...shelfRoot.querySelectorAll<HTMLElement>('.shelf-card')].find(
            (c) => c.dataset.id === ADD_MUSIC_ID,
          )
        : null;
    if (card !== undefined && card !== null) {
      card.classList.add('add-leaving');
    }
    window.setTimeout(() => {
      if (!addScan) return;
      rebuildShelfEntries();
      showScanLine('Scanning', '0/0 songs');
    }, 300);
  });
  return true;
};

const gestMark = (s: string): void => {
  const w = window as unknown as { __gestDebug?: string };
  w.__gestDebug = (w.__gestDebug ?? '') + s;
};

const enterCurrent = (entry: ShelfEntry, idx: number, focus?: { dimToAlbum?: string; focusTrackId?: string }): void => {
  gestMark('E');
  highlight(idx);
  if (entry.id === ADD_MUSIC_ID) {
    void triggerAddMusic();
    return;
  }
  if (entry.id === SHELF_ALL_ID) {
    allArtistsSurface.prebuild();
  } else if (entry.id === SHELF_MOST_PLAYED_ID) {
    mostPlayedRiverSurface.prebuild();
  } else if (lens === 'artists') {
    artistRiverSurface.prebuild(entry.name);
  } else if (entry.ref !== undefined) {
    playlistRiverSurface.prebuild(entry.ref);
  } else {
    return;
  }
  enteredRiver = entry.id === SHELF_ALL_ID ? 'all' : lens;
  shelf?.beginTransit(idx);
  shelfRoot?.classList.add('instruments-off');
  window.setTimeout(() => {
    if (entry.id === SHELF_ALL_ID) allArtistsSurface.open();
    else if (entry.id === SHELF_MOST_PLAYED_ID) mostPlayedRiverSurface.open();
    else if (lens === 'artists') artistRiverSurface.open(entry.name, focus);
    else if (entry.ref !== undefined) playlistRiverSurface.open(entry.ref);
  }, ENTRANCE_RISE_MS);
};

export function initShelfSurface(): void {
  if (shelf !== null) return;
  shelf = createShelf();
  shelf.onEntryContext((id) => {
    if (!active || filing || promptOpen) return;
    if (sceneOpen) {
      if (sceneId === id) closeManagement();
      return;
    }
    if (lens === 'artists') {
      if (!isArtistId(id)) return;
    } else if (lens !== 'playlists') {
      return;
    }
    const idx = currentEntries().findIndex((e) => e.id === id);
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    if (lens === 'playlists' && entry.ref === undefined) return;
    if (idx === shelf?.centerIndex()) {
      openManagement(idx, id);
      return;
    }
    pendingManage = id;
    highlight(idx);
    shelf?.glideTo(idx, 1, 1400, () => {
      if (pendingManage !== id || sceneOpen) return;
      pendingManage = null;
      const entry = currentEntries()[idx];
      if (entry === undefined || entry.id !== id) return;
      highlight(idx);
      openManagement(idx, id, true);
    });
  });
  shelf.onEntryTap((id) => {
    if (!active) return;
    toneAtBaseId = null; // a click is an explicit choice: the tint returns
    const idx = currentEntries().findIndex((e) => e.id === id);
    if (idx < 0) return;
    const entry = currentEntries()[idx];
    if (entry === undefined) return;
    if (promptOpen) return;
    if (filing) {
      if (entry.id !== SHELF_ALL_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
      const focused = selectedId === entry.id;
      highlight(idx);
      if (!focused) {
        shelf?.glideTo(idx);
        return;
      }
      if (id === PLUS_ID) openPrompt(idx);
      else commitFile(entry);
      return;
    }
    if (id === PLUS_ID) {
      if (idx === shelf?.centerIndex()) {
        openPrompt(idx);
        return;
      }
    }
    if (idx === shelf?.centerIndex()) {
      if (lens === 'playlists' && entry.ref === undefined && entry.id !== SHELF_MOST_PLAYED_ID) return;
      if (entry.id !== SHELF_ALL_ID && entry.id !== SHELF_MOST_PLAYED_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
      if (shelf?.isBusy() === true) return;
      enterCurrent(entry, idx);
      return;
    }
    if (entry.id !== SHELF_ALL_ID && entry.id !== SHELF_MOST_PLAYED_ID && litLetters.size > 0 && !litLetters.has(letterOf(entry.name))) return;
    highlight(idx);
    shelf?.glideTo(idx);
  });
  shelf.onVoidTap((taps) => {
    gestMark(String(taps));
    if (!active || filing || sceneOpen) {
      gestMark('i');
      return;
    }
    toneAtBaseId = null; // a void tap is an explicit choice: the tint returns
    if (taps < 2) {
      pendingGesture = null;
      return;
    }
    if (shelf?.isBusy() === true) return;
    const cur = player.currentTrack;
    if (cur === null) return;
    const name = primaryOf(cur);
    if (name === null) return;
    const idx = artistEntries.findIndex((e) => e.name === name);
    if (idx < 0) return;
    const entry = artistEntries[idx];
    if (entry === undefined) return;
    if (taps === 2) {
      pendingGesture = null;
      if (idx === shelf?.centerIndex()) {
        highlight(idx);
        return;
      }
      highlight(idx);
      shelf?.glideTo(idx, 1.9, 500);
      return;
    }
    if (idx === shelf?.centerIndex()) {
      enterCurrent(entry, idx);
      return;
    }
    pendingGesture = { name: entry.name, idx };
    highlight(idx);
    shelf?.glideTo(idx, 1.9, 500);
  });
  shelf.onSettle((index) => {
    if (!active) return;
    if (pendingCreateLand !== null) {
      const land = pendingCreateLand;
      pendingCreateLand = null;
      window.setTimeout(() => {
        // The landing laws (owner 2026-10-10): the glow is born in this exact
        // tick — the card's dissolve fade starts first, so the card is still
        // transparent when highlight applies, and the bloom (a child of the
        // card) fades in AS the card: same rate, time, and place. No glow
        // exists anywhere before this tick.
        setCardHidden(land.plId, false);
        setCardDissolved(land.plId, false);
        highlight(land.idx);
        syncRuler();
      }, 150);
      return;
    }
    if (pendingManage !== null) {
      const id = pendingManage;
      pendingManage = null;
      const entry = currentEntries()[index];
      if (entry !== undefined && entry.id === id) {
        highlight(index);
        openManagement(index, id);
        return;
      }
    }
    const pending = pendingGesture;
    if (pending !== null) {
      pendingGesture = null;
      if (index === pending.idx) {
        const entry = currentEntries()[index];
        if (entry !== undefined && (lens === 'artists' || entry.ref !== undefined || entry.id === SHELF_MOST_PLAYED_ID)) {
          enterCurrent(entry, index, pending.focus);
          return;
        }
      }
    }
    highlight(index);
  });
  shelf.mount(currentRegion(), window.devicePixelRatio || 1);
  const rootEl = document.getElementById('shelf');
  shelfRoot = rootEl;
  if (rootEl !== null) {
    // the empty-library sky: the night before creation; CSS fades it in only
    // while #shelf wears .library-empty, and it gives way when the shelf fills
    const sky = buildStarfield({ count: 40, seed: 20261012, exclude: { x: 50, y: 52, rx: 26, ry: 30 } });
    sky.classList.add('library-sky');
    rootEl.append(sky);
    buildLetterRuler(rootEl);
    buildLensSwitcher(rootEl);
    promptEl = document.createElement('div');
    promptEl.id = 'shelf-prompt';
    promptEchoEl = document.createElement('div');
    promptEchoEl.className = 'shelf-prompt-echo';
    promptWordEl = document.createElement('div');
    promptWordEl.className = 'shelf-prompt-word';
    promptWordEl.textContent = 'Choose a name';
    promptInput = document.createElement('input');
    promptInput.className = 'shelf-prompt-input';
    promptInput.spellcheck = false;
    promptInput.addEventListener('input', () => {
      if (promptStage === 'message') return;
      setPromptStage(promptInput !== null && promptInput.value !== '' ? 'typing' : 'virgin');
      stirPromptDust();
    });
    promptInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      commitPrompt();
    });
    promptEl.append(promptEchoEl, promptWordEl, promptInput);
    rootEl.append(promptEl);
    renameEl = document.createElement('button');
    renameEl.type = 'button';
    renameEl.className = 'shelf-manage-opt';
    renameEl.textContent = 'Rename';
    deleteEl = document.createElement('button');
    deleteEl.type = 'button';
    deleteEl.className = 'shelf-manage-opt danger';
    deleteEl.textContent = 'Delete';
    renameEl.addEventListener('click', () => {
      if (!sceneOpen) return;
      setSceneFocus('rename');
      if (sceneMode === 'artist') performForget();
      else startRename();
    });
    deleteEl.addEventListener('click', () => {
      if (!sceneOpen) return;
      setSceneFocus('delete');
      if (sceneMode === 'artist') performArtistDelete();
      else performDelete();
    });
    renameEl.addEventListener('mouseenter', () => syncDeleteLook());
    deleteEl.addEventListener('mouseenter', () => {
      deleteHover = true;
      syncDeleteLook();
    });
    deleteEl.addEventListener('mouseleave', () => {
      deleteHover = false;
      syncDeleteLook();
    });
    renameEl.addEventListener('focus', () => setSceneFocus('rename'));
    deleteEl.addEventListener('focus', () => {
      setSceneFocus('delete');
      syncDeleteLook();
    });
    rootEl.append(renameEl, deleteEl);
    departWordEl = document.createElement('div');
    departWordEl.id = 'shelf-depart-word';
    rootEl.append(departWordEl);
    const guidance = document.createElement('div');
    guidance.className = 'shelf-guidance';
    guidanceTitle = document.createElement('div');
    guidanceTitle.className = 'shelf-guidance-title';
    guidanceSub = document.createElement('div');
    guidanceSub.className = 'shelf-guidance-sub';
    guidanceBtn = document.createElement('button');
    guidanceBtn.type = 'button';
    guidanceBtn.textContent = 'Open settings';
    guidanceBtn.addEventListener('click', () => {
      document.getElementById('btn-settings')?.click();
    });
    guidance.append(guidanceTitle, guidanceSub, guidanceBtn);
    rootEl.append(guidance);
  }
  floorEl = document.createElement('div');
  floorEl.id = 'shelf-filing-floor';
  document.body.append(floorEl);
  buildArtistEntries();
  buildPlaylistEntries();
  syncLibraryGuidance();
  applyVisibility();
  syncAllIconTone();
  bootSettleTimer = window.setTimeout(settleBoot, 2000);
  appBus.on('session-restored', settleBoot);
  appBus.on('summon-opened', () => {
    if (promptOpen) closePrompt(true); // the field returns home; the summon plays over a shelf at rest
  });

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
    syncVaultLine();
  });

  libraryStore.onChange(syncLibraryGuidance);

  libraryStore.onChange(() => {
    if (!addFlow || !addScan) return;
    const result = libraryStore.result;
    if (result === null || !resultCoversAdd(result)) return;
    if (result.ok && result.tracks.length > 0) {
      hideScanLine();
      finishAddFlow(0);
    } else if (!result.ok) {
      showScanLine('Folder is unreachable');
      scanLineTimer = window.setTimeout(() => {
        hideScanLine();
        finishAddFlow();
      }, 1600);
    } else {
      hideScanLine();
      finishAddFlow();
    }
  });

  window.mr.onLibraryProgress(({ done, total, lyricsDone, lyricsTotal }) => {
    if (!addScan) return;
    showScanLine('Scanning', scanSubText(done, total, lyricsDone, lyricsTotal));
  });

  const shelfFieldSig = (): string =>
    currentEntries()
      .map((e) => `${e.id}|${e.name}|${e.ledger}|${e.art ?? ''}|${e.icon ?? ''}|${currentTones().get(e.id)?.palette?.join(',') ?? ''}`)
      .join('\u0001');

  libraryStore.onChange(() => {
    if (!bootSettled) return;
    if (addFlow || addScan) return;
    // close-the-gap law (owner ruling 2026-10-10): while a management scene is
    // out — or its depart is in flight — the scene owns the shelf. The library
    // listener stands down (the playlist listener's guard, mirrored); otherwise
    // it would kill the return slide and yank the field to a random seat or to
    // the playing artist mid-scene.
    if (sceneOpen || commitPending) return;
    const before = shelfFieldSig();
    const centerId = currentEntries()[shelf?.centerIndex() ?? -1]?.id ?? null;
    buildArtistEntries();
    buildPlaylistEntries();
    for (const letter of [...litLetters]) {
      if (!awakeLetters().has(letter)) litLetters.delete(letter);
    }
    if (shelfFieldSig() === before) return;
    const kept = centerId !== null ? currentEntries().findIndex((e) => e.id === centerId) : -1;
    applyBootLens();
    applyEntries(kept >= 0 ? kept : undefined);
  });

  playlistsStore.onChange(() => {
    if (!bootSettled) return;
    if (promptOpen || commitPending || sceneOpen) return;
    buildPlaylistEntries();
    if (lens === 'playlists') {
      for (const letter of [...litLetters]) {
        if (!awakeLetters().has(letter)) litLetters.delete(letter);
      }
      applyEntries();
    }
  });

  // every honest listen reshuffles the derivation: the square's face and
  // ledger follow, element-preserving, only when the playlists field shows
  playCounts.onChange(() => {
    if (!bootSettled) return;
    if (promptOpen || commitPending || sceneOpen || filing) return;
    const before = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
    buildPlaylistEntries();
    const after = playlistEntries.find((e) => e.id === SHELF_MOST_PLAYED_ID);
    if (lens !== 'playlists') return;
    if (before === undefined && after === undefined) return;
    applyEntries();
  });

  appBus.on('artist-river-opened', ({ artist }) => {
    if (filing) endFiling(true);
    artistRiverOpen = true;
    applyVisibility();
    // the world you're in is the color you're in (owner law 2026-10-10)
    worldTone = artistTones.get(`artist:${artist}`) ?? null;
    applyWorldTone();
  });

  appBus.on('playlist-river-opened', ({ playlistId }) => {
    if (filing) endFiling(true);
    playlistRiverOpen = true;
    applyVisibility();
    worldTone = playlistTones.get(`playlist:${playlistId}`) ?? null;
    applyWorldTone();
  });

  appBus.on('queue-river-opened', () => {
    if (sceneOpen) closeManagement(false);
    if (filing) endFiling(true);
    // the queue keeps the playing tone (owner color law 2026-10-10)
    uiTheme.popSelection();
  });

  appBus.on('summon-opened', () => {
    if (sceneOpen) closeManagement(false);
    if (filing) endFiling();
  });

  appBus.on('file-requested', ({ track }) => {
    beginFiling(track);
  });

  appBus.on('artist-river-closed', ({ artist }) => {
    artistRiverOpen = false;
    worldTone = null;
    toneAtBaseId = selectedId; // the world's square rests at base after close
    applyVisibility();
    uiTheme.popSelection(); // release the world's tone to the playing base
    shelfRoot?.classList.remove('instruments-off');
    if (enteredRiver === 'artists') {
      enteredRiver = null;
      const idx = artistEntries.findIndex((e) => e.name === artist);
      if (idx >= 0) {
        shelf?.returnFromScene(idx, currentEntries(), () => {
          shelf?.glideTo(idx);
        });
      }
    } else {
      enteredRiver = null;
    }
  });

  appBus.on('playlist-river-closed', ({ playlistId }) => {
    playlistRiverOpen = false;
    worldTone = null;
    toneAtBaseId = selectedId;
    applyVisibility();
    uiTheme.popSelection();
    shelfRoot?.classList.remove('instruments-off');
    if (enteredRiver === 'playlists') {
      enteredRiver = null;
      const idx = playlistEntries.findIndex((e) => e.ref === playlistId);
      if (idx >= 0) {
        shelf?.returnFromScene(idx, currentEntries(), () => {
          shelf?.glideTo(idx);
        });
      }
    } else {
      enteredRiver = null;
    }
  });

  appBus.on('most-played-opened', () => {
    if (filing) endFiling(true);
    mostPlayedOpen = true;
    applyVisibility();
    worldTone = playlistTones.get(SHELF_MOST_PLAYED_ID) ?? null;
    applyWorldTone();
  });

  appBus.on('most-played-closed', () => {
    mostPlayedOpen = false;
    worldTone = null;
    toneAtBaseId = selectedId;
    applyVisibility();
    uiTheme.popSelection();
    shelfRoot?.classList.remove('instruments-off');
    if (enteredRiver === 'playlists') {
      enteredRiver = null;
      const idx = playlistEntries.findIndex((e) => e.id === SHELF_MOST_PLAYED_ID);
      if (idx >= 0) {
        shelf?.returnFromScene(idx, currentEntries(), () => {
          shelf?.glideTo(idx);
        });
      }
    } else {
      enteredRiver = null;
    }
  });

  appBus.on('all-river-opened', () => {
    if (filing) endFiling(true);
    allRiverOpen = true;
    applyVisibility();
    worldTone = null; // All Artists stays neutral, following the playing song
  });

  appBus.on('all-river-closed', () => {
    allRiverOpen = false;
    worldTone = null;
    toneAtBaseId = selectedId;
    applyVisibility();
    uiTheme.popSelection();
    shelfRoot?.classList.remove('instruments-off');
    if (enteredRiver === 'all') {
      enteredRiver = null;
      const idx = artistEntries.findIndex((e) => e.id === SHELF_ALL_ID);
      if (idx >= 0) {
        shelf?.returnFromScene(idx, currentEntries(), () => {
          shelf?.glideTo(idx);
        });
      }
    } else {
      enteredRiver = null;
    }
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
    summonEnter: (name: string) => shelfSurface.summonEnter(name),
    center: () => shelf?.centerIndex() ?? 0,
    selected: () => selectedId,
    cards: () => shelf?.cardsState() ?? [],
    rect: (id: string) => shelf?.entryRect(id) ?? null,
    goto: (index: number) => shelf?.scrollTo(index),
    filing: () => filing,
    managing: () => sceneOpen,
    addMusic: (paths?: string[]) => triggerAddMusic(paths),
    sceneFocus: () => sceneFocus,
    sceneMode: () => sceneMode,
    leftWord: () => renameEl?.textContent ?? null,
    deleteWord: () => deleteEl?.textContent ?? null,
    filingTrack: () => filingTrack?.title ?? null,
    speakOn: () => speakingId !== null,
    speakWord: () => speakingWord,
    promptMessage: () => promptEchoEl?.textContent ?? null,
    prompt: () => promptOpen,
    beginFiling: (id: string) => {
      const t = libraryStore.getTrackList().find((x) => x.id === id);
      return t !== undefined ? beginFiling(t) : false;
    },
    endFiling: () => endFiling(),
  };
}
