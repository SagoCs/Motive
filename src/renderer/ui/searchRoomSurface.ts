import { appBus, consumeFastExit } from '../core/appBus';
import {
  fuzzyScorePrepared,
  nameMatchScorePrepared,
  prepareQuery,
  prepareText,
  type PreparedQuery,
} from '../core/fuzzy';
import { libraryStore } from '../core/libraryStore';
import { cachedMosaicFace } from '../core/mosaicFace';
import { applyLyricsInk, deriveArtistRoom } from '../core/palette';
import { playCounts } from '../core/playCounts';
import { mediaUrl, player } from '../core/player';
import { playlistsStore } from '../core/playlistsStore';
import {
  buildSearchIndexes,
  primaryOf,
  type AlbumEntry,
  type ArtistEntry,
  type SearchIndexes,
  type SongEntry,
} from '../core/searchIndex';
import { uiTheme } from '../core/uiTheme';
import { artistRiverSurface } from './artistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import {
  closeNowPlayingInstant,
  isOverlayClosing,
  isOverlayLyricsMode,
  isOverlayOpen,
  openNowPlaying,
  revealOverlayFromSummonHandoff,
  setOverlaySummonHandoff,
} from './overlay';
import { playlistRiverSurface } from './playlistRiverSurface';
import { queueRiverSurface } from './queueRiverSurface';
import { shelfSurface } from './shelfSurface';
import { songsRoomSurface } from './songsRoomSurface';
import type { IndexedTrack, Playlist } from '../../shared/types';

const CLOSE_MS = 420;
const CLOSE_FAST_MS = 230;
const SECTION_CAP = 5;
const INPUT_DEBOUNCE_MS = 45;
const VISUAL_SETTLE_MS = 60;
const WHEEL_GAIN = 2.4;
const WHEEL_MAX = 4200;
const DECAY = 3.6;
const CRAWL_PX_PER_SEC = 10;
const WHEEL_QUIET_MS = 75;
const SETTLE_MIN_MS = 160;
const SETTLE_MAX_MS = 680;
const TAP_GLIDE_MS = 320;
const HOLD_SPEED_PX_PER_SEC = 460;
const HOLD_WATCHDOG_MS = 220;
const DT_MAX_MS = 50;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const ICON_PLAY_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>`;
const ICON_SEARCH_LG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" class="sr-card-glyph" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>`;

type CardSymbol = 'search' | 'question' | null;

type HitKind = 'artist' | 'album' | 'song' | 'playlist';

interface SearchHit {
  kind: HitKind;
  key: string;
  score: number;
  plays: number;
  title: string;
  meta: string;
  capTitle: string;
  capSub: string;
  artUrl: string | null;
  initial: string;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  artist?: ArtistEntry;
  album?: AlbumEntry;
  track?: IndexedTrack;
  playlist?: Playlist;
}

interface SearchSection {
  key: string;
  label: string;
  hits: SearchHit[];
  more: number;
}

interface InteractiveEntry {
  kind: 'hit' | 'more';
  el: HTMLDivElement;
  hit?: SearchHit;
  sectionKey?: string;
}

const KIND_PRIORITY: Record<HitKind, number> = {
  artist: 0,
  song: 1,
  album: 2,
  playlist: 3,
};

let roomEl: HTMLDivElement | null = null;
let cardEl: HTMLDivElement | null = null;
let faceEl: HTMLDivElement | null = null;
let captionEl: HTMLDivElement | null = null;
let capTitleEl: HTMLDivElement | null = null;
let capSubEl: HTMLDivElement | null = null;
let inputEl: HTMLInputElement | null = null;
let mirrorEl: HTMLSpanElement | null = null;
let subEl: HTMLDivElement | null = null;
let viewportEl: HTMLDivElement | null = null;
let listEl: HTMLDivElement | null = null;

let indexes: SearchIndexes = { songs: [], albums: [], artists: [] };
let indexesDirty = true;

const ensureIndexes = (): void => {
  if (!indexesDirty) return;
  indexesDirty = false;
  const res = libraryStore.result;
  indexes = buildSearchIndexes(res !== null && res.ok ? res.tracks : []);
};

type SummonHost = 'artist' | 'songs' | 'playlist' | 'mostPlayed' | 'queue' | 'overlay' | null;

let opened = false;
let closing = false;
let hostedView: SummonHost = null;
let hostFromRight = false;
let hostRevealTimer = 0;
let closeTimer = 0;
let settleRoomTimer = 0;
let debounceTimer = 0;
let visualTimer = 0;
let artSwapGen = 0;
let artCleanTimer = 0;
let handoffActive = false;

let activeArtUrl: string | null = null;
let activeInitial = '';
let activeSymbol: CardSymbol = null;
let activeVisualSig = '';
let cardShown = false;

let entryShelfTone: { palette: readonly string[] | null; weights: readonly number[] | undefined } = {
  palette: null,
  weights: undefined,
};

let lastQuery = '';
let lastRenderSig = '';
let openFaceGen = 0;
const expandedSections = new Set<string>();
let cachedHitRows = new Map<string, HTMLDivElement>();
let cachedHeaders = new Map<string, HTMLDivElement>();
let cachedMoreRows = new Map<string, HTMLDivElement>();
let entries: InteractiveEntry[] = [];
let entryMids: number[] = [];
let vpHeight = 0;
let listTotalH = 0;
let scrollPos = 0;
let centerIdx = 0;
let hoverIdx: number | null = null;
let activeIdx = -1;
let velocity = 0;
let lastFlingAt = 0;
let gliding = false;
let glideFrom = 0;
let glideEnd = 0;
let glideDelta = 0;
let glideStart = 0;
let glideDuration = 0;
let glideM = 0;
let heldArrowDir: -1 | 0 | 1 = 0;
let holdFast = false;
let lastHoldRepeatTs = 0;
let animRaf = 0;
let animLastTs = 0;
let listMoving = false;
let pointerArmed = false;
let lastPointerX = -1;
let lastPointerY = -1;

const clearRowCaches = (): void => {
  lastRenderSig = '';
  cachedHitRows.clear();
  cachedHeaders.clear();
  cachedMoreRows.clear();
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const clearRoomSettled = (): void => {
  if (settleRoomTimer !== 0) {
    window.clearTimeout(settleRoomTimer);
    settleRoomTimer = 0;
  }
  if (
    !document.body.classList.contains('artist-room-open') &&
    !document.body.classList.contains('songs-room-open') &&
    !document.body.classList.contains('playlist-room-open') &&
    !document.body.classList.contains('most-played-room-open') &&
    !document.body.classList.contains('search-room-open') &&
    !document.body.classList.contains('queue-room-open') &&
    !document.body.classList.contains('settings-open') &&
    !document.body.classList.contains('overlay-open')
  ) {
    document.body.classList.remove('room-settled');
  }
};

const syncInputWidth = (): void => {
  if (inputEl === null || mirrorEl === null) return;
  const val = inputEl.value;
  if (val === '') {
    inputEl.style.width = '12px';
    inputEl.scrollLeft = 0;
    return;
  }
  mirrorEl.textContent = val;
  const rectW = mirrorEl.getBoundingClientRect().width;
  if (rectW <= 0) return;
  const w = Math.ceil(rectW) + 12;
  inputEl.style.width = `${Math.max(18, w)}px`;
  if (w <= inputEl.clientWidth + 4) inputEl.scrollLeft = 0;
};

const setListMoving = (next: boolean): void => {
  if (listMoving === next) return;
  listMoving = next;
  listEl?.classList.toggle('moving', next);
};

const stopRailMotion = (): void => {
  if (animRaf !== 0) {
    cancelAnimationFrame(animRaf);
    animRaf = 0;
  }
  animLastTs = 0;
  velocity = 0;
  gliding = false;
  heldArrowDir = 0;
  holdFast = false;
  lastHoldRepeatTs = 0;
  setListMoving(false);
};

const railMid = (idx: number): number => entryMids[idx] ?? 0;
const railMinPos = (): number => (entryMids.length > 0 ? entryMids[0]! : 0);
const railMaxPos = (): number => (entryMids.length > 0 ? entryMids[entryMids.length - 1]! : 0);

const nearestEntryForPos = (pos: number): number => {
  const n = entryMids.length;
  if (n === 0) return 0;
  let best = 0;
  let bestDist = Math.abs(entryMids[0]! - pos);
  for (let i = 1; i < n; i += 1) {
    const d = Math.abs(entryMids[i]! - pos);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
};

const syncActiveRow = (): void => {
  const desired = entries.length === 0 ? -1 : hoverIdx !== null ? hoverIdx : centerIdx;
  if (activeIdx >= 0 && activeIdx < entries.length && activeIdx !== desired) {
    entries[activeIdx]?.el.classList.remove('active');
  }
  activeIdx = desired;
  if (activeIdx >= 0 && activeIdx < entries.length) {
    entries[activeIdx]?.el.classList.add('active');
  }
};

const applyRailTransform = (): void => {
  if (listEl === null || viewportEl === null) return;
  if (entries.length === 0 || vpHeight <= 0) {
    listEl.style.transform = '';
    viewportEl.classList.remove('fade-top', 'fade-bottom');
    return;
  }
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const railY = vpHeight / 2 - scrollPos;
  const y = Math.round(railY * dpr) / dpr;
  listEl.style.transform = `translate3d(0, ${y}px, 0)`;
  viewportEl.classList.toggle('fade-top', railY < -2);
  viewportEl.classList.toggle('fade-bottom', railY + listTotalH > vpHeight + 2);
};

const measureRail = (): void => {
  if (viewportEl === null || listEl === null) return;
  vpHeight = viewportEl.clientHeight;
  listTotalH = listEl.scrollHeight;
  entryMids = entries.map((e) => e.el.offsetTop + e.el.offsetHeight / 2);
};

const snapRailToIndex = (idx: number): void => {
  if (entries.length === 0) {
    centerIdx = 0;
    scrollPos = 0;
    applyRailTransform();
    syncActiveRow();
    return;
  }
  const clamped = clamp(idx, 0, entries.length - 1);
  centerIdx = clamped;
  scrollPos = railMid(clamped);
  applyRailTransform();
  syncActiveRow();
};

const syncCenterFromPos = (): void => {
  if (entries.length === 0) return;
  const next = nearestEntryForPos(scrollPos);
  if (next !== centerIdx) {
    centerIdx = next;
    syncActiveRow();
  }
};

const glideCurve = (s: number): number => {
  const m = glideM;
  if (m <= 0) return 1 - Math.pow(1 - s, 4);
  if (m >= 3) return 1 - Math.pow(1 - s, m);
  return m * s + (3 - 2 * m) * s * s + (m - 2) * s * s * s;
};

const glideSlope = (s: number): number => {
  const m = glideM;
  if (m <= 0) return 4 * Math.pow(1 - s, 3);
  if (m >= 3) return m * Math.pow(1 - s, m - 1);
  return m + 2 * (3 - 2 * m) * s + 3 * (m - 2) * s * s;
};

const currentGlideVelocity = (): number => {
  if (!gliding || glideDuration <= 0) return 0;
  const s = clamp((performance.now() - glideStart) / glideDuration, 0, 1);
  return (glideDelta * glideSlope(s) * 1000) / glideDuration;
};

const makeFaceLayer = (
  artUrl: string | null,
  initial: string,
  symbol: CardSymbol = null,
): { layer: HTMLDivElement; img: HTMLImageElement | null } => {
  const layer = document.createElement('div');
  layer.className = symbol !== null || artUrl === null ? 'ar-face-layer ar-face-tinted' : 'ar-face-layer';
  let img: HTMLImageElement | null = null;
  if (artUrl !== null) {
    img = document.createElement('img');
    img.src = artUrl;
    img.alt = '';
    img.decoding = 'async';
    layer.append(img);
  } else if (symbol === 'search') {
    layer.innerHTML = ICON_SEARCH_LG;
  } else if (symbol === 'question') {
    const q = document.createElement('span');
    q.className = 'sr-card-question';
    q.textContent = ':(';
    layer.append(q);
  } else {
    const init = document.createElement('span');
    init.className = 'artist-room-card-initial';
    init.textContent = initial;
    layer.append(init);
  }
  return { layer, img };
};

const updateFaceVisual = (
  artUrl: string | null,
  initial: string,
  animate: boolean,
  symbol: CardSymbol = null,
): void => {
  if (faceEl === null) return;
  const noMotion = document.documentElement.classList.contains('no-motion');
  const existing = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
  if (!animate || noMotion || existing.length === 0) {
    ++artSwapGen;
    if (artCleanTimer !== 0) {
      window.clearTimeout(artCleanTimer);
      artCleanTimer = 0;
    }
    const { layer } = makeFaceLayer(artUrl, initial, symbol);
    layer.classList.add('active', 'instant');
    faceEl.replaceChildren(layer);
    return;
  }
  const myGen = ++artSwapGen;
  const { layer, img } = makeFaceLayer(artUrl, initial, symbol);
  faceEl.append(layer);

  const reveal = (): void => {
    if (myGen !== artSwapGen || faceEl === null) {
      layer.remove();
      return;
    }
    requestAnimationFrame(() => {
      if (myGen !== artSwapGen || faceEl === null) {
        layer.remove();
        return;
      }
      requestAnimationFrame(() => {
        if (myGen !== artSwapGen || faceEl === null) {
          layer.remove();
          return;
        }
        layer.classList.add('active');
        if (artCleanTimer !== 0) window.clearTimeout(artCleanTimer);
        artCleanTimer = window.setTimeout(() => {
          artCleanTimer = 0;
          if (faceEl === null) return;
          const layers = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
          let topmost = -1;
          for (let i = layers.length - 1; i >= 0; i -= 1) {
            if (layers[i]?.classList.contains('active')) {
              topmost = i;
              break;
            }
          }
          for (let i = 0; i < topmost; i += 1) layers[i]?.remove();
        }, 340);
      });
    });
  };

  if (img !== null && typeof img.decode === 'function') {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      reveal();
    };
    const fallback = window.setTimeout(finish, 120);
    void img.decode().then(
      () => {
        window.clearTimeout(fallback);
        finish();
      },
      () => {
        window.clearTimeout(fallback);
        finish();
      },
    );
  } else {
    reveal();
  }
};

const applyTone = (
  palette: readonly string[] | null,
  weights: readonly number[] | undefined,
  pushTheme: boolean,
): void => {
  if (roomEl === null) return;
  const colors = deriveArtistRoom(palette, weights);
  roomEl.style.setProperty('--room-stage', colors.stage);
  roomEl.style.setProperty('--room-ring', colors.ring);
  roomEl.style.setProperty('--room-glow', colors.glow);
  roomEl.style.setProperty('--room-ledger', colors.ledger);
  roomEl.style.setProperty('--room-spine-muted', colors.spineMuted);
  roomEl.style.setProperty('--room-card', colors.cardFace);
  roomEl.style.setProperty('--room-card-ink', colors.cardInk);
  applyLyricsInk(roomEl, palette, weights);
  if (pushTheme && opened && !closing) {
    if (palette !== null) uiTheme.pushSelection(palette, weights);
    else uiTheme.popSelection();
  }
};

const queueFaceCrossfade = (
  artUrl: string | null,
  initial: string,
  symbol: CardSymbol,
): void => {
  const gen = ++openFaceGen;
  requestAnimationFrame(() => {
    if (!opened || closing || gen !== openFaceGen) return;
    updateFaceVisual(artUrl, initial, true, symbol);
  });
};

const showHitVisuals = (hit: SearchHit, animate: boolean, deferFace = false): void => {
  const sig = `hit\u0001${hit.key}\u0001${hit.artUrl ?? ''}\u0001${hit.palette?.join(',') ?? ''}`;
  const artChanged = !cardShown || activeSymbol !== null || hit.artUrl !== activeArtUrl || hit.initial !== activeInitial;
  activeArtUrl = hit.artUrl;
  activeInitial = hit.initial;
  activeSymbol = null;
  if (capTitleEl !== null) capTitleEl.textContent = hit.capTitle;
  if (capSubEl !== null) capSubEl.textContent = hit.capSub;
  cardShown = true;
  cardEl?.classList.remove('card-hidden');
  captionEl?.classList.remove('caption-hidden');
  if (sig !== activeVisualSig) {
    activeVisualSig = sig;
    applyTone(hit.palette, hit.weights, true);
  }
  if (artChanged) {
    if (deferFace) queueFaceCrossfade(hit.artUrl, hit.initial, null);
    else {
      ++openFaceGen;
      updateFaceVisual(hit.artUrl, hit.initial, animate && faceEl !== null && faceEl.childElementCount > 0, null);
    }
  }
};

const showEmptyVisuals = (deferFace = false): void => {
  const playing = player.currentTrack;
  const palette = playing?.palette ?? entryShelfTone.palette;
  const weights = playing?.palette != null ? playing.paletteWeights : entryShelfTone.weights;
  const sig = `empty\u0001${palette?.join(',') ?? ''}`;
  const faceChanged = !cardShown || activeSymbol !== 'search';
  activeArtUrl = null;
  activeInitial = '';
  activeSymbol = 'search';
  cardShown = true;
  cardEl?.classList.remove('card-hidden');
  captionEl?.classList.add('caption-hidden');
  if (sig !== activeVisualSig) {
    activeVisualSig = sig;
    applyTone(palette, weights, true);
  }
  if (faceChanged) {
    if (deferFace) queueFaceCrossfade(null, '', 'search');
    else {
      ++openFaceGen;
      updateFaceVisual(null, '', faceEl !== null && faceEl.childElementCount > 0, 'search');
    }
  }
};

const showNoMatchVisuals = (deferFace = false): void => {
  const playing = player.currentTrack;
  const palette = entryShelfTone.palette ?? playing?.palette ?? null;
  const weights = entryShelfTone.palette !== null ? entryShelfTone.weights : playing?.paletteWeights;
  const sig = `nomatch\u0001${palette?.join(',') ?? ''}`;
  const faceChanged = !cardShown || activeSymbol !== 'question';
  activeArtUrl = null;
  activeInitial = '';
  activeSymbol = 'question';
  cardShown = true;
  cardEl?.classList.remove('card-hidden');
  captionEl?.classList.add('caption-hidden');
  if (sig !== activeVisualSig) {
    activeVisualSig = sig;
    applyTone(palette, weights, true);
  }
  if (faceChanged) {
    if (deferFace) queueFaceCrossfade(null, '', 'question');
    else {
      ++openFaceGen;
      updateFaceVisual(null, '', faceEl !== null && faceEl.childElementCount > 0, 'question');
    }
  }
};

const scheduleHitVisuals = (hit: SearchHit, immediate: boolean): void => {
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  if (immediate) {
    showHitVisuals(hit, true);
    return;
  }
  visualTimer = window.setTimeout(() => {
    visualTimer = 0;
    if (!opened || closing) return;
    showHitVisuals(hit, true);
  }, VISUAL_SETTLE_MS);
};

const scoreSong = (pq: PreparedQuery, song: SongEntry): number | null => {
  const direct = nameMatchScorePrepared(pq, song.title);
  if (direct !== null) return direct;
  if (pq.tokens.length < 2) return null;
  let touchesTitle = false;
  for (let i = 0; i < pq.tokens.length; i += 1) {
    if (song.title.folded.includes(pq.tokens[i]!)) {
      touchesTitle = true;
      break;
    }
  }
  if (!touchesTitle) return null;
  return fuzzyScorePrepared(pq, song.combined);
};

const artistPlays = (artist: ArtistEntry): number => {
  let sum = 0;
  for (const album of artist.albums) {
    for (const track of album.tracks) sum += playCounts.count(track.id);
  }
  return sum;
};

const albumPlays = (album: AlbumEntry): number => {
  let sum = 0;
  for (const track of album.tracks) sum += playCounts.count(track.id);
  return sum;
};

const compareHits = (a: SearchHit, b: SearchHit): number =>
  b.score - a.score ||
  b.plays - a.plays ||
  KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] ||
  a.title.localeCompare(b.title);

const buildLibraryResults = (query: string): { sections: SearchSection[]; totalMatches: number } => {
  ensureIndexes();
  const pq = prepareQuery(query);
  if (pq === null) return { sections: [], totalMatches: 0 };

  const artists: SearchHit[] = [];
  const songs: SearchHit[] = [];
  const albums: SearchHit[] = [];
  const playlists: SearchHit[] = [];

  for (const artist of indexes.artists) {
    const score = nameMatchScorePrepared(pq, artist.foldedName);
    if (score === null) continue;
    const leadAlbum = artist.albums.find((a) => a.artFile !== null) ?? artist.albums[0];
    const artFile = artist.artFile ?? leadAlbum?.artFile ?? null;
    const artUrl = artFile !== null ? mediaUrl(artFile) : null;
    const palette = leadAlbum?.palette ?? null;
    const weights = leadAlbum?.paletteWeights;
    const albumCount = artist.albums.length;
    const meta = `${plural(albumCount, 'album')} · ${plural(artist.trackCount, 'song')}`;
    artists.push({
      kind: 'artist',
      key: `artist:${artist.key}`,
      score,
      plays: artistPlays(artist),
      title: artist.name,
      meta,
      capTitle: artist.name,
      capSub: meta,
      artUrl,
      initial: artist.name.trim().charAt(0).toUpperCase() || '?',
      palette,
      weights,
      artist,
    });
  }

  for (const song of indexes.songs) {
    const score = scoreSong(pq, song);
    if (score === null) continue;
    const track = song.track;
    const artistLabel = primaryOf(track) ?? 'Unknown Artist';
    songs.push({
      kind: 'song',
      key: `song:${track.id}`,
      score,
      plays: playCounts.count(track.id),
      title: track.title,
      meta: artistLabel,
      capTitle: track.title,
      capSub: `Song · ${artistLabel}`,
      artUrl: track.artFile !== null ? mediaUrl(track.artFile) : null,
      initial: track.title.trim().charAt(0).toUpperCase() || '?',
      palette: track.palette ?? null,
      weights: track.paletteWeights,
      track,
    });
  }

  for (const album of indexes.albums) {
    const score = nameMatchScorePrepared(pq, album.foldedName);
    if (score === null) continue;
    const meta = `${album.artist} · ${plural(album.tracks.length, 'song')}`;
    albums.push({
      kind: 'album',
      key: `album:${album.key}`,
      score,
      plays: albumPlays(album),
      title: album.name,
      meta,
      capTitle: album.name,
      capSub: `Album · ${album.artist}`,
      artUrl: album.artFile !== null ? mediaUrl(album.artFile) : null,
      initial: album.name.trim().charAt(0).toUpperCase() || '?',
      palette: album.palette ?? null,
      weights: album.paletteWeights,
      album,
    });
  }

  const byPath = libraryStore.getByPathMap();
  for (const pl of playlistsStore.listReadonly()) {
    const score = nameMatchScorePrepared(pq, prepareText(pl.name));
    if (score === null) continue;
    const resolved: IndexedTrack[] = [];
    let plays = 0;
    for (const ref of pl.tracks) {
      const t = byPath.get(ref.absPath);
      if (t !== undefined) {
        resolved.push(t);
        plays += playCounts.count(t.id);
      }
    }
    const mosaic = cachedMosaicFace(resolved);
    const firstWithArt = resolved.find((t) => t.artFile !== null);
    const artUrl = mosaic?.url ?? (firstWithArt?.artFile != null ? mediaUrl(firstWithArt.artFile) : null);
    const firstWithPalette = resolved.find((t) => t.palette !== null);
    const meta = pl.tracks.length === 0 ? 'Empty playlist' : plural(pl.tracks.length, 'song');
    playlists.push({
      kind: 'playlist',
      key: `playlist:${pl.id}`,
      score,
      plays,
      title: pl.name,
      meta,
      capTitle: pl.name,
      capSub: `Playlist · ${meta}`,
      artUrl,
      initial: pl.name.trim().charAt(0).toUpperCase() || '?',
      palette: firstWithPalette?.palette ?? null,
      weights: firstWithPalette?.paletteWeights,
      playlist: pl,
    });
  }

  artists.sort(compareHits);
  songs.sort(compareHits);
  albums.sort(compareHits);
  playlists.sort(compareHits);

  const totalMatches = artists.length + songs.length + albums.length + playlists.length;
  if (totalMatches === 0) return { sections: [], totalMatches: 0 };

  const topCandidates: SearchHit[] = [];
  if (artists[0] !== undefined) topCandidates.push(artists[0]);
  if (songs[0] !== undefined) topCandidates.push(songs[0]);
  if (albums[0] !== undefined) topCandidates.push(albums[0]);
  if (playlists[0] !== undefined) topCandidates.push(playlists[0]);
  topCandidates.sort(compareHits);
  const best = topCandidates[0];

  const sections: SearchSection[] = [];
  if (best !== undefined) {
    sections.push({ key: 'best', label: 'Best Match', hits: [best], more: 0 });
  }

  const pushSection = (key: string, label: string, all: SearchHit[]): void => {
    const filtered = best !== undefined ? all.filter((h) => h.key !== best.key) : all;
    if (filtered.length === 0) return;
    if (expandedSections.has(key)) {
      sections.push({ key, label, hits: filtered, more: 0 });
    } else {
      sections.push({
        key,
        label,
        hits: filtered.slice(0, SECTION_CAP),
        more: Math.max(0, filtered.length - SECTION_CAP),
      });
    }
  };

  pushSection('Artists', 'Artists', artists);
  pushSection('Songs', 'Songs', songs);
  pushSection('Albums', 'Albums', albums);
  pushSection('Playlists', 'Playlists', playlists);

  return { sections, totalMatches };
};

const scheduleActiveVisuals = (immediate: boolean): void => {
  const idx = hoverIdx !== null ? hoverIdx : centerIdx;
  const entry = entries[idx];
  if (entry?.kind === 'hit' && entry.hit !== undefined) {
    scheduleHitVisuals(entry.hit, immediate);
  }
};

const setHoverIndex = (idx: number | null, immediateVisual: boolean): void => {
  if (hoverIdx === idx) return;
  hoverIdx = idx;
  syncActiveRow();
  scheduleActiveVisuals(immediateVisual);
};

const startCurveToIndex = (targetIdx: number, durationMs: number, startSpeedPx = 0): void => {
  if (entries.length === 0) return;
  const idx = clamp(targetIdx, 0, entries.length - 1);
  const targetPos = railMid(idx);
  const noMotion = document.documentElement.classList.contains('no-motion');
  const delta = targetPos - scrollPos;
  if (noMotion || Math.abs(delta) < 0.35) {
    gliding = false;
    velocity = 0;
    scrollPos = targetPos;
    centerIdx = idx;
    applyRailTransform();
    syncActiveRow();
    return;
  }
  const dur = Math.max(120, durationMs);
  glideFrom = scrollPos;
  glideEnd = targetPos;
  glideDelta = delta;
  glideDuration = dur;
  glideStart = performance.now();
  const sameDir = startSpeedPx !== 0 && Math.sign(startSpeedPx) === Math.sign(delta);
  glideM = sameDir ? clamp((startSpeedPx * (dur / 1000)) / delta, 0, 4.5) : 0;
  velocity = 0;
  gliding = true;
  wakeRailAnim();
};

const settleRailFling = (frameMs: number): void => {
  if (entries.length === 0) {
    velocity = 0;
    return;
  }
  const heading = Math.abs(velocity) < CRAWL_PX_PER_SEC ? 0 : Math.sign(velocity);
  const projected = clamp(scrollPos + velocity / DECAY, railMinPos(), railMaxPos());
  let targetIdx = nearestEntryForPos(projected);
  const targetMid = railMid(targetIdx);
  if (heading > 0 && targetMid < scrollPos - 0.5 && targetIdx < entries.length - 1) {
    targetIdx += 1;
  } else if (heading < 0 && targetMid > scrollPos + 0.5 && targetIdx > 0) {
    targetIdx -= 1;
  }
  const targetPos = railMid(targetIdx);
  const travel = Math.abs(targetPos - scrollPos);
  const speed = velocity;
  const dur =
    heading === 0 || Math.abs(speed) < CRAWL_PX_PER_SEC
      ? clamp(travel * 5, SETTLE_MIN_MS, SETTLE_MAX_MS)
      : clamp(((2 * travel) / Math.abs(speed)) * 1000, SETTLE_MIN_MS, SETTLE_MAX_MS);
  velocity = 0;
  startCurveToIndex(targetIdx, dur, speed);
  if (!gliding) return;
  glideStart = performance.now() - frameMs;
  const s = clamp(frameMs / glideDuration, 0, 1);
  scrollPos = glideFrom + glideDelta * glideCurve(s);
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  if (Math.abs(glideEnd - scrollPos) * dpr < 0.5) {
    scrollPos = glideEnd;
    gliding = false;
  }
};

const releaseArrow = (): void => {
  if (heldArrowDir === 0 && !holdFast) return;
  const dir = heldArrowDir;
  const wasFast = holdFast;
  heldArrowDir = 0;
  holdFast = false;
  lastHoldRepeatTs = 0;
  if (!opened || closing || entries.length === 0) return;
  if (wasFast && dir !== 0) {
    velocity = dir * HOLD_SPEED_PX_PER_SEC;
    settleRailFling(0);
    applyRailTransform();
    if (!gliding) {
      setListMoving(false);
      scheduleActiveVisuals(true);
    }
  }
};

const stepRailFrame = (ts: number): void => {
  animRaf = 0;
  if (!opened || closing || entries.length === 0) {
    stopRailMotion();
    return;
  }
  const fresh = animLastTs === 0;
  const dtMs = fresh ? 16 : Math.min(DT_MAX_MS, Math.max(1, ts - animLastTs));
  animLastTs = ts;
  const dt = dtMs / 1000;
  const dpr = Math.max(1, window.devicePixelRatio || 1);

  if (holdFast && heldArrowDir !== 0) {
    if (lastHoldRepeatTs > 0 && performance.now() - lastHoldRepeatTs > HOLD_WATCHDOG_MS) {
      releaseArrow();
      return;
    }
    const lo = railMinPos();
    const hi = railMaxPos();
    const nextPos = clamp(scrollPos + heldArrowDir * HOLD_SPEED_PX_PER_SEC * dt, lo, hi);
    scrollPos = nextPos;
    const hitEnd = (heldArrowDir < 0 && scrollPos <= lo + 0.4) || (heldArrowDir > 0 && scrollPos >= hi - 0.4);
    if (hitEnd) {
      const endIdx = heldArrowDir < 0 ? 0 : entries.length - 1;
      scrollPos = railMid(endIdx);
      holdFast = false;
      centerIdx = endIdx;
      syncActiveRow();
      setListMoving(false);
      scheduleActiveVisuals(true);
    } else {
      syncCenterFromPos();
    }
    applyRailTransform();
    if (holdFast) animRaf = requestAnimationFrame(stepRailFrame);
    else animLastTs = 0;
    return;
  }

  if (gliding) {
    const s = clamp((performance.now() - glideStart) / glideDuration, 0, 1);
    scrollPos = glideFrom + glideDelta * glideCurve(s);
    syncCenterFromPos();
    if (s >= 1 || Math.abs(glideEnd - scrollPos) * dpr < 0.5) {
      scrollPos = glideEnd;
      gliding = false;
      velocity = 0;
      centerIdx = nearestEntryForPos(scrollPos);
      syncActiveRow();
      setListMoving(false);
      scheduleActiveVisuals(true);
    }
    applyRailTransform();
    if (gliding) animRaf = requestAnimationFrame(stepRailFrame);
    else animLastTs = 0;
    return;
  }

  if (velocity !== 0) {
    const now = performance.now();
    if (now - lastFlingAt > WHEEL_QUIET_MS) {
      settleRailFling(dtMs);
    } else {
      const d = fresh ? clamp((now - lastFlingAt) / 1000, 0, DT_MAX_MS / 1000) : dt;
      velocity *= Math.exp(-DECAY * d);
      const lo = railMinPos();
      const hi = railMaxPos();
      const nextPos = clamp(scrollPos + velocity * d, lo, hi);
      if (nextPos !== scrollPos + velocity * d) {
        scrollPos = nextPos;
        velocity = 0;
      } else {
        scrollPos = nextPos;
      }
    }
    syncCenterFromPos();
    applyRailTransform();
    if (velocity !== 0 || gliding) {
      animRaf = requestAnimationFrame(stepRailFrame);
    } else {
      setListMoving(false);
      scheduleActiveVisuals(true);
      animLastTs = 0;
    }
    return;
  }

  setListMoving(false);
  animLastTs = 0;
};

const wakeRailAnim = (): void => {
  if (!opened || closing || animRaf !== 0) return;
  setListMoving(true);
  animLastTs = 0;
  animRaf = requestAnimationFrame(stepRailFrame);
};

const overlayFace = (): { artUrl: string | null; initial: string } => {
  const t = player.currentTrack;
  if (t === null) return { artUrl: null, initial: '' };
  const artUrl = t.artFile !== null ? mediaUrl(t.artFile) : null;
  const initial = (t.title || t.artist || '?').trim().charAt(0).toUpperCase() || '?';
  return { artUrl, initial };
};

const hostActiveFace = (host: SummonHost): { artUrl: string | null; initial: string } | null => {
  if (host === 'overlay') return isOverlayLyricsMode() ? null : overlayFace();
  if (host === 'queue') return queueRiverSurface.activeFace();
  if (host === 'songs') return songsRoomSurface.activeFace();
  if (host === 'playlist') return playlistRiverSurface.activeFace();
  if (host === 'mostPlayed') return mostPlayedRiverSurface.activeFace();
  if (host === 'artist') return artistRiverSurface.activeFace();
  return null;
};

const setHostHandoff = (host: SummonHost, on: boolean): void => {
  if (host === 'overlay') setOverlaySummonHandoff(on);
  else if (host === 'queue') queueRiverSurface.setHandoff(on);
  else if (host === 'songs') songsRoomSurface.setHandoff(on);
  else if (host === 'playlist') playlistRiverSurface.setHandoff(on);
  else if (host === 'mostPlayed') mostPlayedRiverSurface.setHandoff(on);
  else if (host === 'artist') artistRiverSurface.setHandoff(on);
};

const revealHostFromHandoff = (host: SummonHost): void => {
  if (host === 'overlay') revealOverlayFromSummonHandoff();
  else if (host === 'queue') queueRiverSurface.revealFromHandoff();
  else if (host === 'songs') songsRoomSurface.revealFromHandoff();
  else if (host === 'playlist') playlistRiverSurface.revealFromHandoff();
  else if (host === 'mostPlayed') mostPlayedRiverSurface.revealFromHandoff();
  else if (host === 'artist') artistRiverSurface.revealFromHandoff();
};

const closeUnderlyingForTeleport = (): void => {
  if (hostRevealTimer !== 0) {
    window.clearTimeout(hostRevealTimer);
    hostRevealTimer = 0;
  }
  hostedView = null;
  hostFromRight = false;
  if (isOverlayOpen() || isOverlayClosing()) closeNowPlayingInstant();
  if (queueRiverSurface.isOpen()) queueRiverSurface.closeInstant();
  if (songsRoomSurface.isOpen()) songsRoomSurface.closeInstant();
  if (playlistRiverSurface.isOpen()) playlistRiverSurface.closeInstant();
  if (mostPlayedRiverSurface.isOpen()) mostPlayedRiverSurface.closeInstant();
  if (artistRiverSurface.isOpen()) artistRiverSurface.closeInstant();
};

const handoffToArtistRoom = (
  artistName: string,
  opts?: { dimToAlbum?: string; focusTrackId?: string; autoPlay?: boolean },
): void => {
  if (!opened || closing) return;
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  if (debounceTimer !== 0) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
  }
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  ++openFaceGen;
  stopRailMotion();
  closeUnderlyingForTeleport();
  closing = true;
  if (roomEl !== null) {
    roomEl.classList.remove('over-overlay', 'from-left', 'from-right', 'fast-exit');
    roomEl.classList.add('handoff-room');
  }
  document.body.classList.remove('search-room-open');
  artistRiverSurface.open(artistName, {
    dimToAlbum: opts?.dimToAlbum,
    focusTrackId: opts?.focusTrackId,
    seatedFromRoom: true,
    autoPlay: opts?.autoPlay,
  });
  const finish = (): void => {
    closeTimer = 0;
    if (roomEl !== null) {
      roomEl.classList.remove(
        'open',
        'closing',
        'handoff',
        'handoff-chrome',
        'handoff-room',
        'no-shelf-card',
        'from-left',
        'from-right',
        'over-overlay',
        'fast-exit',
      );
      roomEl.hidden = true;
    }
    opened = false;
    closing = false;
    handoffActive = false;
    activeArtUrl = null;
    activeInitial = '';
    activeSymbol = null;
    activeVisualSig = '';
    cardShown = false;
    entries = [];
    activeIdx = -1;
    clearRowCaches();
    if (inputEl !== null) {
      inputEl.value = '';
      inputEl.blur();
      syncInputWidth();
    }
    listEl?.replaceChildren();
    clearRoomSettled();
    appBus.emit('search-room-closed', {});
  };
  const noMotion = document.documentElement.classList.contains('no-motion');
  if (noMotion) finish();
  else closeTimer = window.setTimeout(finish, 420);
};

const activateHit = (hit: SearchHit): void => {
  if (hit.kind === 'artist' && hit.artist !== undefined) {
    handoffToArtistRoom(hit.artist.name);
    return;
  }
  if (hit.kind === 'album' && hit.album !== undefined) {
    handoffToArtistRoom(hit.album.artist, { dimToAlbum: hit.album.name });
    return;
  }
  if (hit.kind === 'song' && hit.track !== undefined) {
    if (hostedView === 'overlay') {
      if (player.currentTrack?.absPath !== hit.track.absPath) {
        player.playSingle(hit.track);
      } else if (!player.playing) {
        player.play();
      }
      close();
      return;
    }
    const primary = primaryOf(hit.track);
    if (primary !== null && primary.trim() !== '') {
      handoffToArtistRoom(primary, { focusTrackId: hit.track.id, autoPlay: true });
      return;
    }
    closeUnderlyingForTeleport();
    if (player.currentTrack?.absPath !== hit.track.absPath) {
      player.playSingle(hit.track);
    } else if (!player.playing) {
      player.play();
    }
    openNowPlaying();
    return;
  }
  if (hit.kind === 'playlist' && hit.playlist !== undefined) {
    closeUnderlyingForTeleport();
    const plId = hit.playlist.id;
    closeInstant();
    shelfSurface.summonEnterPlaylist(plId);
  }
};

const activateEntry = (index: number): void => {
  const entry = entries[index];
  if (entry === undefined) return;
  if (entry.kind === 'more' && entry.sectionKey !== undefined) {
    const key = entry.sectionKey;
    expandedSections.add(key);
    renderResults(true, key);
    return;
  }
  if (entry.kind === 'hit' && entry.hit !== undefined) {
    activateHit(entry.hit);
  }
};

const renderResults = (immediateVisual: boolean, focusSectionKey?: string, deferFace = false): void => {
  if (listEl === null || subEl === null || inputEl === null) return;
  const query = inputEl.value.trim();
  if (query !== lastQuery) {
    expandedSections.clear();
    lastQuery = query;
  }

  if (query === '') {
    stopRailMotion();
    entries = [];
    entryMids = [];
    centerIdx = 0;
    hoverIdx = null;
    activeIdx = -1;
    if (lastRenderSig !== 'empty') {
      clearRowCaches();
      lastRenderSig = 'empty';
      const msg = document.createElement('div');
      msg.className = 'search-empty-message';
      msg.textContent = 'Type to search';
      listEl.replaceChildren(msg);
      viewportEl?.classList.add('empty-center');
      subEl.textContent = '';
    }
    applyRailTransform();
    showEmptyVisuals(deferFace);
    return;
  }

  const { sections, totalMatches } = buildLibraryResults(query);
  if (totalMatches === 0 || sections.length === 0) {
    stopRailMotion();
    entries = [];
    entryMids = [];
    centerIdx = 0;
    hoverIdx = null;
    activeIdx = -1;
    if (lastRenderSig !== 'nomatch') {
      clearRowCaches();
      lastRenderSig = 'nomatch';
      const msg = document.createElement('div');
      msg.className = 'search-empty-message';
      msg.textContent = 'Nothing found';
      listEl.replaceChildren(msg);
      viewportEl?.classList.add('empty-center');
      subEl.textContent = '';
    }
    applyRailTransform();
    showNoMatchVisuals(deferFace);
    return;
  }

  const renderSig = `${totalMatches}|${sections
    .map((s) => `${s.key}:${s.more}:${s.hits.map((h) => h.key).join(',')}`)
    .join(';')}`;

  if (renderSig === lastRenderSig && focusSectionKey === undefined && !deferFace) {
    return;
  }

  stopRailMotion();
  hoverIdx = null;
  viewportEl?.classList.remove('empty-center');
  const nextSub = `${totalMatches} ${totalMatches === 1 ? 'match' : 'matches'}`;
  if (subEl.textContent !== nextSub) subEl.textContent = nextSub;

  const nextEntries: InteractiveEntry[] = [];
  const nextHitRows = new Map<string, HTMLDivElement>();
  const nextHeaders = new Map<string, HTMLDivElement>();
  const nextMoreRows = new Map<string, HTMLDivElement>();
  const desiredNodes: HTMLElement[] = [];

  let focusIndex = 0;
  let capturedFocus = false;

  for (const section of sections) {
    let header = cachedHeaders.get(section.key);
    if (header === undefined) {
      header = document.createElement('div');
      header.className = 'search-section-label';
      header.textContent = section.label;
    } else if (header.textContent !== section.label) {
      header.textContent = section.label;
    }
    nextHeaders.set(section.key, header);
    desiredNodes.push(header);

    for (const hit of section.hits) {
      const rowIdx = nextEntries.length;
      if (focusSectionKey !== undefined && section.key === focusSectionKey && !capturedFocus) {
        focusIndex = rowIdx;
        capturedFocus = true;
      }
      const cacheKey = `${section.key}:${hit.key}`;
      let row = cachedHitRows.get(cacheKey);
      if (row === undefined) {
        row = document.createElement('div');
        row.className = 'search-row';
        row.setAttribute('role', 'button');
        row.dataset.index = String(rowIdx);
        row.dataset.kind = hit.kind;

        const playGlyph = document.createElement('span');
        playGlyph.className = 'sr-row-play';
        playGlyph.setAttribute('aria-hidden', 'true');
        playGlyph.innerHTML = ICON_PLAY_SM;

        const textWrap = document.createElement('div');
        textWrap.className = 'sr-row-text';

        const titleEl = document.createElement('span');
        titleEl.className = 'sr-row-title';
        titleEl.textContent = hit.title;

        const metaEl = document.createElement('span');
        metaEl.className = 'sr-row-meta';
        metaEl.textContent = hit.meta;

        textWrap.append(titleEl, metaEl);
        row.append(playGlyph, textWrap);
      } else {
        row.dataset.index = String(rowIdx);
        row.dataset.kind = hit.kind;
        const titleEl = row.querySelector<HTMLSpanElement>('.sr-row-title');
        const metaEl = row.querySelector<HTMLSpanElement>('.sr-row-meta');
        if (titleEl !== null && titleEl.textContent !== hit.title) titleEl.textContent = hit.title;
        if (metaEl !== null && metaEl.textContent !== hit.meta) metaEl.textContent = hit.meta;
      }
      nextHitRows.set(cacheKey, row);
      desiredNodes.push(row);
      nextEntries.push({ kind: 'hit', el: row, hit });
    }

    if (section.more > 0) {
      const moreIdx = nextEntries.length;
      const moreLabel = `See all ${section.more} more`;
      let moreRow = cachedMoreRows.get(section.key);
      if (moreRow === undefined) {
        moreRow = document.createElement('div');
        moreRow.className = 'search-more-row';
        moreRow.setAttribute('role', 'button');
        moreRow.textContent = moreLabel;
      } else if (moreRow.textContent !== moreLabel) {
        moreRow.textContent = moreLabel;
      }
      moreRow.dataset.index = String(moreIdx);
      nextMoreRows.set(section.key, moreRow);
      desiredNodes.push(moreRow);
      nextEntries.push({ kind: 'more', el: moreRow, sectionKey: section.key });
    }
  }

  for (let i = 0; i < nextEntries.length; i += 1) {
    nextEntries[i]?.el.classList.toggle('active', i === focusIndex);
  }

  for (let i = 0; i < desiredNodes.length; i += 1) {
    const node = desiredNodes[i]!;
    const current = listEl.children[i];
    if (current !== node) {
      listEl.insertBefore(node, current ?? null);
    }
  }
  while (listEl.children.length > desiredNodes.length) {
    listEl.lastElementChild?.remove();
  }

  cachedHitRows = nextHitRows;
  cachedHeaders = nextHeaders;
  cachedMoreRows = nextMoreRows;
  lastRenderSig = renderSig;
  entries = nextEntries;
  centerIdx = focusIndex;
  activeIdx = focusIndex;

  measureRail();
  snapRailToIndex(focusIndex);
  const focusEntry = entries[focusIndex];
  if (focusEntry?.kind === 'hit' && focusEntry.hit !== undefined) {
    if (deferFace) showHitVisuals(focusEntry.hit, true, true);
    else scheduleHitVisuals(focusEntry.hit, immediateVisual);
  }
};

const closeInstant = (): void => {
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  if (debounceTimer !== 0) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
  }
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  if (hostRevealTimer !== 0) {
    window.clearTimeout(hostRevealTimer);
    hostRevealTimer = 0;
  }
  if (artCleanTimer !== 0) {
    window.clearTimeout(artCleanTimer);
    artCleanTimer = 0;
  }
  if (!opened && !closing) return;
  ++openFaceGen;
  ++artSwapGen;
  stopRailMotion();
  faceEl?.replaceChildren();
  if (roomEl !== null) {
    roomEl.classList.remove(
      'open',
      'closing',
      'handoff',
      'handoff-chrome',
      'handoff-room',
      'no-shelf-card',
      'from-left',
      'from-right',
      'over-overlay',
      'fast-exit',
    );
    roomEl.hidden = true;
  }
  document.body.classList.remove('search-room-open');
  if (hostedView !== null) {
    setHostHandoff(hostedView, false);
    hostedView = null;
    hostFromRight = false;
  }
  opened = false;
  closing = false;
  handoffActive = false;
  activeArtUrl = null;
  activeInitial = '';
  activeSymbol = null;
  activeVisualSig = '';
  cardShown = false;
  entries = [];
  activeIdx = -1;
  expandedSections.clear();
  lastQuery = '';
  clearRowCaches();
  if (inputEl !== null) {
    inputEl.value = '';
    inputEl.blur();
    syncInputWidth();
  }
  listEl?.replaceChildren();
  clearRoomSettled();
  appBus.emit('search-room-closed', {});
};

const close = (): boolean => {
  if (!opened || closing) return false;
  if (debounceTimer !== 0) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
  }
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  ++openFaceGen;
  stopRailMotion();
  closing = true;
  const fastExit = consumeFastExit();
  const targetHost = hostedView;
  let returnLayer: HTMLDivElement | null = null;
  if (targetHost !== null) {
    const underFace = targetHost === 'overlay' && !hostFromRight ? null : hostActiveFace(targetHost);
    roomEl?.classList.toggle('no-shelf-card', underFace === null);
    roomEl?.classList.toggle('from-right', underFace !== null && hostFromRight);
    roomEl?.classList.toggle('from-left', underFace !== null && !hostFromRight);
    if (
      underFace !== null &&
      cardShown &&
      faceEl !== null &&
      (activeSymbol !== null || activeArtUrl !== underFace.artUrl || activeInitial !== underFace.initial)
    ) {
      faceEl.querySelector('.artist-room-return-face')?.remove();
      const cover = document.createElement('div');
      cover.className = 'artist-room-return-face';
      if (underFace.artUrl !== null) {
        const img = document.createElement('img');
        img.src = underFace.artUrl;
        img.alt = '';
        cover.append(img);
      } else {
        const init = document.createElement('span');
        init.className = 'artist-room-card-initial';
        init.textContent = underFace.initial;
        cover.append(init);
      }
      faceEl.append(cover);
      returnLayer = cover;
    }
    uiTheme.popSelection();
  } else {
    const shelfFace = shelfSurface.centerFace();
    roomEl?.classList.toggle('no-shelf-card', shelfFace === null);
    if (shelfFace !== null && roomEl !== null) {
      const shelfColors = deriveArtistRoom(shelfFace.palette ?? null, shelfFace.weights);
      roomEl.style.setProperty('--room-ring', shelfFace.ring);
      roomEl.style.setProperty('--room-glow', shelfFace.glow);
      roomEl.style.setProperty('--room-card', shelfColors.cardFace);
      roomEl.style.setProperty('--room-card-ink', shelfColors.cardInk);
      if (shelfFace.palette !== null) {
        uiTheme.setShelfSelection(shelfFace.palette, shelfFace.weights);
        uiTheme.pushSelection(shelfFace.palette, shelfFace.weights);
      } else {
        uiTheme.clearShelfSelection();
        uiTheme.popSelection();
      }
      if (
        cardShown &&
        faceEl !== null &&
        (activeSymbol !== null || activeArtUrl !== shelfFace.artUrl || activeInitial !== shelfFace.initial)
      ) {
        faceEl.querySelector('.artist-room-return-face')?.remove();
        const cover = document.createElement('div');
        cover.className = 'artist-room-return-face';
        if (shelfFace.artUrl !== null) {
          const img = document.createElement('img');
          img.src = shelfFace.artUrl;
          img.alt = '';
          cover.append(img);
        } else {
          const init = document.createElement('span');
          init.className = 'artist-room-card-initial';
          init.textContent = shelfFace.initial;
          cover.append(init);
        }
        faceEl.append(cover);
        returnLayer = cover;
      }
    } else {
      uiTheme.popSelection();
    }
  }
  if (inputEl !== null) inputEl.blur();
  document.body.classList.remove('search-room-open');
  clearRoomSettled();
  appBus.emit('search-room-closing', {});
  if (roomEl !== null) {
    if (returnLayer !== null) void roomEl.offsetWidth;
    roomEl.classList.remove('open');
    roomEl.classList.toggle('fast-exit', fastExit);
    roomEl.classList.add('closing');
    if (returnLayer !== null) returnLayer.classList.add('solid');
  }
  const noMotion = document.documentElement.classList.contains('no-motion');
  if (targetHost !== null && !noMotion) {
    const inPlaceLeft = !hostFromRight && targetHost !== 'overlay';
    if (hostRevealTimer !== 0) window.clearTimeout(hostRevealTimer);
    hostRevealTimer = window.setTimeout(() => {
      hostRevealTimer = 0;
      revealHostFromHandoff(targetHost);
    }, fastExit ? 80 : inPlaceLeft ? 120 : 150);
  }
  const finish = (): void => {
    closeTimer = 0;
    if (hostRevealTimer !== 0) {
      window.clearTimeout(hostRevealTimer);
      hostRevealTimer = 0;
    }
    if (artCleanTimer !== 0) {
      window.clearTimeout(artCleanTimer);
      artCleanTimer = 0;
    }
    ++artSwapGen;
    faceEl?.replaceChildren();
    if (roomEl !== null) {
      roomEl.classList.remove(
        'closing',
        'open',
        'handoff',
        'handoff-chrome',
        'handoff-room',
        'no-shelf-card',
        'from-left',
        'from-right',
        'over-overlay',
        'fast-exit',
      );
      roomEl.hidden = true;
    }
    if (targetHost !== null) {
      setHostHandoff(targetHost, false);
    }
    hostedView = null;
    hostFromRight = false;
    opened = false;
    closing = false;
    handoffActive = false;
    activeArtUrl = null;
    activeInitial = '';
    activeSymbol = null;
    activeVisualSig = '';
    cardShown = false;
    entries = [];
    activeIdx = -1;
    expandedSections.clear();
    lastQuery = '';
    clearRowCaches();
    if (inputEl !== null) {
      inputEl.value = '';
      syncInputWidth();
    }
    listEl?.replaceChildren();
    clearRoomSettled();
    appBus.emit('search-room-closed', {});
  };
  if (noMotion) finish();
  else closeTimer = window.setTimeout(finish, fastExit ? CLOSE_FAST_MS : CLOSE_MS);
  return true;
};

const open = (initialChar?: string): boolean => {
  if (roomEl === null || inputEl === null) return false;
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  if (settleRoomTimer !== 0) {
    window.clearTimeout(settleRoomTimer);
    settleRoomTimer = 0;
  }
  if (debounceTimer !== 0) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
  }
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  if (hostRevealTimer !== 0) {
    window.clearTimeout(hostRevealTimer);
    hostRevealTimer = 0;
  }
  const wasOpen = opened && !closing;
  closing = false;
  handoffActive = false;

  if (!wasOpen) {
    if (isOverlayOpen()) {
      hostedView = 'overlay';
      hostFromRight = !isOverlayLyricsMode();
    } else if (queueRiverSurface.isOpen()) {
      hostedView = 'queue';
      hostFromRight = true;
    } else if (playlistRiverSurface.isOpen()) {
      hostedView = 'playlist';
      hostFromRight = false;
    } else if (mostPlayedRiverSurface.isOpen()) {
      hostedView = 'mostPlayed';
      hostFromRight = false;
    } else if (artistRiverSurface.isOpen()) {
      hostedView = 'artist';
      hostFromRight = artistRiverSurface.isLevel2();
    } else if (songsRoomSurface.isOpen()) {
      hostedView = 'songs';
      hostFromRight = songsRoomSurface.isLevel2();
    } else {
      hostedView = null;
      hostFromRight = false;
    }
  }

  const face = hostedView === null ? shelfSurface.centerFace() : null;
  const underFace = hostedView !== null ? hostActiveFace(hostedView) : null;
  entryShelfTone =
    hostedView === null
      ? { palette: face?.palette ?? null, weights: face?.weights }
      : {
          palette: player.currentTrack?.palette ?? null,
          weights: player.currentTrack?.paletteWeights,
        };

  if (!wasOpen) {
    activeArtUrl = null;
    activeInitial = '';
    activeSymbol = null;
    activeVisualSig = '';
    cardShown = false;
    expandedSections.clear();
    lastQuery = '';
    clearRowCaches();
    inputEl.value = initialChar ?? '';
  } else if (initialChar !== undefined && initialChar !== '') {
    inputEl.value += initialChar;
  }

  opened = true;
  pointerArmed = false;
  lastPointerX = -1;
  lastPointerY = -1;

  document.body.classList.add('search-room-open');
  roomEl.classList.remove('closing', 'handoff', 'handoff-chrome', 'handoff-room', 'fast-exit');
  const noMotion = document.documentElement.classList.contains('no-motion');
  const hasStartFace = hostedView !== null ? underFace !== null : face !== null;
  const glideFromStart = !wasOpen && !noMotion && hasStartFace;
  roomEl.classList.toggle('over-overlay', hostedView === 'overlay');
  roomEl.classList.toggle('from-right', hostedView !== null && underFace !== null && hostFromRight);
  roomEl.classList.toggle('from-left', hostedView !== null && underFace !== null && !hostFromRight);
  roomEl.classList.toggle('no-shelf-card', !hasStartFace);

  if (hostedView !== null) {
    setHostHandoff(hostedView, true);
  }

  if (glideFromStart) {
    const startFace = hostedView !== null ? underFace! : face!;
    updateFaceVisual(startFace.artUrl, startFace.initial, false, null);
    activeArtUrl = startFace.artUrl;
    activeInitial = startFace.initial;
    activeSymbol = null;
    cardShown = true;
    cardEl?.classList.remove('card-hidden');
  }

  renderResults(true, undefined, glideFromStart);

  if (!wasOpen) {
    roomEl.classList.remove('open');
    roomEl.hidden = false;
    void roomEl.offsetWidth;
    measureRail();
    snapRailToIndex(centerIdx);
    roomEl.classList.add('open');
  }

  syncInputWidth();
  requestAnimationFrame(syncInputWidth);
  appBus.emit('summon-opened', {});
  appBus.emit('search-room-opened', {});

  if (noMotion || wasOpen) {
    document.body.classList.add('room-settled');
  } else {
    settleRoomTimer = window.setTimeout(() => {
      settleRoomTimer = 0;
      if (opened && !closing) document.body.classList.add('room-settled');
    }, 400);
  }

  inputEl.focus();
  const len = inputEl.value.length;
  inputEl.setSelectionRange(len, len);
  return true;
};

const stepSelection = (dir: 1 | -1, repeat = false): void => {
  if (!opened || closing || entries.length === 0) return;
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
  hoverIdx = null;
  pointerArmed = false;
  lastPointerX = -1;
  lastPointerY = -1;

  if (repeat) {
    heldArrowDir = dir;
    holdFast = true;
    gliding = false;
    velocity = 0;
    lastHoldRepeatTs = performance.now();
    wakeRailAnim();
    return;
  }

  heldArrowDir = dir;
  holdFast = false;
  lastHoldRepeatTs = 0;
  const carry = gliding ? currentGlideVelocity() : velocity;
  const base = gliding ? nearestEntryForPos(glideEnd) : centerIdx;
  const next = clamp(base + dir, 0, entries.length - 1);
  centerIdx = next;
  syncActiveRow();
  startCurveToIndex(next, TAP_GLIDE_MS, carry);
  if (!gliding) scheduleActiveVisuals(true);
};

const initDom = (): void => {
  if (roomEl !== null) return;
  const root = document.createElement('div');
  root.id = 'search-room';
  root.className = 'artist-room search-room';
  root.hidden = true;

  const surface = document.createElement('div');
  surface.className = 'artist-room-surface';
  const grain = document.createElement('div');
  grain.className = 'artist-room-grain';
  surface.append(grain);

  const header = document.createElement('div');
  header.className = 'search-room-header';

  const heading = document.createElement('div');
  heading.className = 'search-room-heading';

  const prefix = document.createElement('span');
  prefix.className = 'sr-head-prefix';
  prefix.textContent = 'Summon';

  const dash = document.createElement('span');
  dash.className = 'sr-head-dash';
  dash.textContent = ' — ';

  const inputWrap = document.createElement('span');
  inputWrap.className = 'sr-head-input-wrap';

  const input = document.createElement('input');
  input.className = 'sr-head-input';
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Search library');

  const mirror = document.createElement('span');
  mirror.className = 'sr-head-mirror';
  mirror.setAttribute('aria-hidden', 'true');

  inputWrap.append(input, mirror);
  heading.append(prefix, dash, inputWrap);

  const sub = document.createElement('div');
  sub.className = 'search-room-sub';
  sub.textContent = 'Type to search';

  header.append(heading, sub);

  const card = document.createElement('div');
  card.className = 'artist-room-card card-hidden';
  const cardShadow = document.createElement('div');
  cardShadow.className = 'artist-room-card-shadow';
  const cardBloom = document.createElement('div');
  cardBloom.className = 'artist-room-card-bloom';
  const face = document.createElement('div');
  face.className = 'artist-room-card-face';
  card.append(cardShadow, cardBloom, face);

  const caption = document.createElement('div');
  caption.className = 'search-room-caption caption-hidden';
  const capTitle = document.createElement('div');
  capTitle.className = 'sr-cap-title';
  const capSub = document.createElement('div');
  capSub.className = 'sr-cap-sub';
  caption.append(capTitle, capSub);

  const rightStage = document.createElement('div');
  rightStage.className = 'artist-room-stage-right';

  const viewport = document.createElement('div');
  viewport.className = 'search-results-viewport';
  const list = document.createElement('div');
  list.className = 'search-results-list';
  viewport.append(list);
  rightStage.append(viewport);

  heading.addEventListener('click', () => {
    input.focus();
  });

  root.addEventListener('pointerdown', (e) => {
    if (!opened || closing) return;
    if (e.target instanceof Element && e.target.closest('input, button, .search-row, .search-more-row') !== null) return;
    requestAnimationFrame(() => {
      if (opened && !closing) input.focus();
    });
  });

  input.addEventListener('input', () => {
    syncInputWidth();
    if (debounceTimer !== 0) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = 0;
      if (!opened || closing) return;
      renderResults(true);
    }, INPUT_DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    if (!opened || closing) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      stepSelection(e.key === 'ArrowDown' ? 1 : -1, e.repeat);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0) activateEntry(activeIdx);
      else if (entries.length > 0) activateEntry(0);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (!opened || closing || handoffActive) return;
    if (document.activeElement === input) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      input.focus();
      stepSelection(e.key === 'ArrowDown' ? 1 : -1, e.repeat);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0) activateEntry(activeIdx);
      else if (entries.length > 0) activateEntry(0);
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      input.focus();
      input.value = input.value.slice(0, -1);
      syncInputWidth();
      renderResults(true);
      return;
    }
    if (e.key.length === 1 && e.key !== ' ') {
      e.preventDefault();
      input.focus();
      input.value += e.key;
      syncInputWidth();
      renderResults(true);
    }
  });

  root.addEventListener(
    'wheel',
    (e) => {
      if (!opened || closing || entries.length <= 1) return;
      if (Math.abs(e.deltaY) < 0.5) return;
      e.preventDefault();
      if (visualTimer !== 0) {
        window.clearTimeout(visualTimer);
        visualTimer = 0;
      }
      pointerArmed = false;
      lastPointerX = -1;
      lastPointerY = -1;
      if (hoverIdx !== null) {
        hoverIdx = null;
        syncActiveRow();
      }
      const carry = gliding ? currentGlideVelocity() : velocity;
      gliding = false;
      heldArrowDir = 0;
      holdFast = false;
      velocity = clamp(carry + e.deltaY * WHEEL_GAIN, -WHEEL_MAX, WHEEL_MAX);
      lastFlingAt = performance.now();
      wakeRailAnim();
    },
    { passive: false },
  );

  window.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') releaseArrow();
  });

  window.addEventListener('blur', () => releaseArrow());

  window.addEventListener('resize', () => {
    if (!opened || closing || entries.length === 0) return;
    measureRail();
    snapRailToIndex(centerIdx);
  });

  list.addEventListener('pointermove', (e) => {
    if (!opened || closing) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLDivElement>('.search-row, .search-more-row') : null;
    if (row === null) return;
    if (!pointerArmed) {
      if (lastPointerX < 0) {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        return;
      }
      if (Math.hypot(e.clientX - lastPointerX, e.clientY - lastPointerY) < 3) return;
      pointerArmed = true;
    }
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    const idx = Number(row.dataset.index);
    if (Number.isInteger(idx) && idx >= 0 && idx < entries.length) {
      setHoverIndex(idx, false);
    }
  });

  list.addEventListener('pointerleave', () => {
    if (!opened || closing) return;
    if (hoverIdx !== null) setHoverIndex(null, true);
  });

  list.addEventListener('click', (e) => {
    if (!opened || closing) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLDivElement>('.search-row, .search-more-row') : null;
    if (row === null) return;
    const idx = Number(row.dataset.index);
    if (Number.isInteger(idx) && idx >= 0 && idx < entries.length) {
      hoverIdx = idx;
      syncActiveRow();
      activateEntry(idx);
    }
  });

  root.append(surface, header, card, caption, rightStage);
  document.body.append(root);

  roomEl = root;
  cardEl = card;
  faceEl = face;
  captionEl = caption;
  capTitleEl = capTitle;
  capSubEl = capSub;
  inputEl = input;
  mirrorEl = mirror;
  subEl = sub;
  viewportEl = viewport;
  listEl = list;
};

export const searchRoomSurface = {
  open(initialChar?: string): boolean {
    return open(initialChar);
  },
  close(): boolean {
    return close();
  },
  closeInstant(): void {
    closeInstant();
  },
  isOpen(): boolean {
    return opened;
  },
  isClosing(): boolean {
    return closing;
  },
  isBusy(): boolean {
    return closing;
  },
  activeFace(): { artUrl: string | null; initial: string } {
    return { artUrl: cardShown ? activeArtUrl : null, initial: cardShown ? activeInitial : '' };
  },
  hasVisibleFace(): boolean {
    return opened && cardShown;
  },
  setHandoffChrome(on: boolean): void {
    if (on) {
      handoffActive = true;
      if (visualTimer !== 0) {
        window.clearTimeout(visualTimer);
        visualTimer = 0;
      }
      roomEl?.classList.add('handoff-chrome');
    } else {
      roomEl?.classList.remove('handoff-chrome');
    }
  },
  setHandoff(on: boolean): void {
    handoffActive = on;
    if (on) {
      if (visualTimer !== 0) {
        window.clearTimeout(visualTimer);
        visualTimer = 0;
      }
      roomEl?.classList.add('handoff', 'handoff-chrome');
      return;
    }
    if (opened) closeInstant();
  },
  setQuery(text: string): void {
    if (inputEl === null) return;
    inputEl.value = text;
    syncInputWidth();
    if (opened && !closing) renderResults(true);
  },
};

export function initSearchRoomSurface(): void {
  initDom();
  const refreshIndexes = (): void => {
    indexesDirty = true;
    if (opened && !closing) {
      ensureIndexes();
      renderResults(true);
    }
  };
  libraryStore.onChange(refreshIndexes);

  appBus.on('summon-close', () => {
    if (opened && !closing && !handoffActive) close();
  });

  (window as unknown as { __searchRoom?: unknown }).__searchRoom = {
    open: (ch?: string) => searchRoomSurface.open(ch),
    close: () => searchRoomSurface.close(),
    isOpen: () => searchRoomSurface.isOpen(),
    setQuery: (q: string) => searchRoomSurface.setQuery(q),
    query: () => inputEl?.value ?? '',
    activeIndex: () => activeIdx,
    centerIndex: () => centerIdx,
    subText: () => subEl?.textContent ?? '',
    cardHidden: () => cardEl?.classList.contains('card-hidden') ?? true,
    sections: () => Array.from(listEl?.querySelectorAll('.search-section-label') ?? []).map((el) => el.textContent ?? ''),
    rows: () =>
      Array.from(listEl?.querySelectorAll('.search-row') ?? []).map((el) => ({
        kind: (el as HTMLElement).dataset.kind ?? '',
        title: el.querySelector('.sr-row-title')?.textContent ?? '',
        meta: el.querySelector('.sr-row-meta')?.textContent ?? '',
        active: el.classList.contains('active'),
      })),
  };
}
