import { el, fmtTime } from '../core/dom';
import { createLyrics } from './lyrics';
import { mediaUrl, player } from '../core/player';
import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { fold } from '../core/fold';
import { fuzzyScore, nameMatchScore } from '../core/fuzzy';
import {
  buildSearchIndexes,
  primaryOf,
  type AlbumEntry,
  type ArtistEntry,
  type SearchIndexes,
} from '../core/searchIndex';
import { deriveRowWash, deriveAccent } from '../core/palette';
import { isOverlayOpen, toggleNowPlaying } from './overlay';
import { ICON_ALL_ARTISTS, ICON_NOTE } from './icons';
import { attachHoverLabel } from './hoverLabels';
import { playCounts } from '../core/playCounts';
import { uiTheme } from '../core/uiTheme';
import { preview } from '../core/preview';
import { playlistsStore } from '../core/playlistsStore';
import { closeSongMenu, isSongMenuOpen } from './songMenu';
import { shelfSurface } from './shelfSurface';
import { artistRiverSurface } from './artistRiverSurface';
import { allArtistsSurface } from './allArtistsSurface';
import { settingsWorld } from './settingsWorld';
import { playlistRiverSurface } from './playlistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { queueRiverSurface } from './queueRiverSurface';
import type { Playlist } from '../../shared/types';

type Mode = 'shelf';

interface BrowserState {
  mode: Mode;
}

const state: BrowserState = { mode: 'shelf' };

let idx: SearchIndexes = { songs: [], albums: [], artists: [] };

let oracleInput: HTMLInputElement;
let oracleResults: HTMLElement;
let summonZone: HTMLElement;
let summonVeilEl: HTMLElement | null = null;
let debounceHandle = 0;
let oracleSelection = -1;
let hovered: HoveredRow | null = null;
let summonField: HTMLElement;
let summonMirror: HTMLElement;
let summonWord: HTMLElement;
let renderedMode: Mode | null = null;
let playingPath: string | null = null;

export function initBrowser(onCompactLyric?: (text: string | null, upcoming: boolean) => void): void {
  const compactLyricHost = document.createElement('div');
  compactLyricHost.style.cssText = 'position:absolute;left:-9999px;top:0;width:640px;height:420px;overflow:hidden;visibility:hidden;';
  document.body.append(compactLyricHost);
  const compactLyrics = createLyrics(compactLyricHost, undefined, (text, upcoming) =>
    onCompactLyric?.(text, upcoming),
  );
  compactLyrics.setTrack(player.currentTrack);
  appBus.on('track-selected', ({ track }) => {
    compactLyrics.setTrack(track);
  });
  oracleInput =
    document.querySelector<HTMLInputElement>('#oracle-input') ??
    (() => {
      throw new Error('missing #oracle-input');
    })();
  oracleResults =
    document.querySelector<HTMLElement>('#oracle-results') ??
    (() => {
      throw new Error('missing #oracle-results');
    })();
  summonZone =
    document.querySelector<HTMLElement>('#summon-zone') ??
    (() => {
      throw new Error('missing #summon-zone');
    })();
  summonField =
    document.querySelector<HTMLElement>('#summon-field') ??
    (() => {
      throw new Error('missing #summon-field');
    })();
  summonMirror = document.createElement('span');
  summonMirror.setAttribute('aria-hidden', 'true');
  summonMirror.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:0;pointer-events:none;';
  document.body.appendChild(summonMirror);
  summonWord =
    document.querySelector<HTMLElement>('#summon-word') ??
    (() => {
      throw new Error('missing #summon-word');
    })();
  updateSummonWidth();
  document.fonts?.ready.then(() => updateSummonWidth());

  const npBtn = document.querySelector<HTMLButtonElement>('#np-open');
  if (npBtn) {
    npBtn.innerHTML = ICON_NOTE;
    npBtn.setAttribute('aria-label', 'Enter Fullscreen Mode');
    npBtn.addEventListener('click', () => toggleNowPlaying());
    // the fullscreen-mode wording follows the expanded view's state (owner
    // ruling 2026-10-08): enter when closed, exit when open. The label floats
    // ABOVE — a right-side label would cover the transport (owner 2026-10-08)
    attachHoverLabel(npBtn, () => (isOverlayOpen() ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode'), 'above');
    appBus.on('track-selected', () => {
      npBtn.disabled = false;
      npBtn.classList.add('lit');
    });
  }

  appBus.on('track-selected', ({ track }) => {
    playingPath = track.absPath;
    uiTheme.setBase(track.palette, track.paletteWeights);
  });
  player.bus.on('queueMutated', () => {
    if (player.currentTrack !== null) return;
    playingPath = null;
    uiTheme.setBase(null);
    compactLyrics.setTrack(null);
    const npBtn = document.querySelector<HTMLButtonElement>('#np-open');
    if (npBtn !== null) {
      npBtn.disabled = true;
      npBtn.classList.remove('lit');
    }
  });
  appBus.on('tutorial-cleaned', () => {
    if (player.currentTrack !== null) return;
    compactLyrics.setTrack(null);
    const npBtn = document.querySelector<HTMLButtonElement>('#np-open');
    if (npBtn !== null) {
      npBtn.disabled = true;
      npBtn.classList.remove('lit');
    }
  });
  appBus.on('expanse-visibility', ({ open }) => {
    document.querySelector('#np-open')?.setAttribute('aria-label', open ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode');
    for (const surface of [allArtistsSurface, artistRiverSurface, playlistRiverSurface, mostPlayedRiverSurface, queueRiverSurface]) {
      if (!surface.isOpen()) continue;
      if (open) surface.park();
      else surface.unpark();
    }
  });
  appBus.on('summon-close', () => {
    if (isOracleOpen()) closeOracle();
  });

  preview.bus.on('active', ({ trackId }) => {
    if (hovered === null) return;
    if (trackId === null) hovered.unlit();
    else if (trackId === hovered.trackId) hovered.lit();
  });

  syncPreviewEnabled();
  wireSearch();
  wireBezel();
  wireGlobalKeys();

  libraryStore.onChange((result) => {
    idx = buildSearchIndexes(result.ok ? result.tracks : []);
    render();
  });
  const initial = libraryStore.result;
  idx = buildSearchIndexes(initial !== null && initial.ok ? initial.tracks : []);
  render();
}

function syncPreviewEnabled(): void {
  preview.enabled = isOracleOpen();
}

// the pointed row: hover and arrow keys feed ONE selection — the marker lives
// only where the attention is, and Enter plays the pointed row
function pointOracleRow(row: Element | null): void {
  if (row === null) return;
  const index = oracleInteractiveRows().indexOf(row as HTMLElement);
  if (index >= 0 && index !== oracleSelection) setOracleSelection(index, false);
}

function isOracleOpen(): boolean {
  const panel = document.getElementById('search-oracle');
  return panel !== null && !panel.hidden;
}

function summonVeil(): HTMLElement {
  if (summonVeilEl !== null) return summonVeilEl;
  const node = document.createElement('div');
  node.id = 'summon-veil';
  document.body.appendChild(node);
  summonVeilEl = node;
  return node;
}

function updateSummonWidth(): void {
  const style = window.getComputedStyle(oracleInput);
  summonMirror.style.fontFamily = style.fontFamily;
  summonMirror.style.fontSize = style.fontSize;
  summonMirror.style.fontWeight = style.fontWeight;
  summonMirror.style.fontStyle = style.fontStyle;
  summonMirror.style.letterSpacing = style.letterSpacing;
  summonMirror.textContent = oracleInput.value;
  const wordW = summonWord.getBoundingClientRect().width;
  const textW = oracleInput.value !== '' ? summonMirror.getBoundingClientRect().width + 36 : 0;
  const max = Math.max(40, summonZone.clientWidth - 92);
  const width = Math.min(Math.max(textW, wordW), max);
  summonField.style.width = `${Math.ceil(width)}px`;
}

function openOracle(): void {
  const panel = document.getElementById('search-oracle');
  if (panel === null) return;
  closeSongMenu();
  queueRiverSurface.close();
  appBus.emit('summon-opened', {});
  panel.hidden = false;
  requestAnimationFrame(() => panel.classList.add('open'));
  summonZone.classList.add('active');
  summonZone.classList.add('summon-animate');
  summonVeil().classList.add('on');
  syncPreviewEnabled();
  updateSummonWidth();
  oracleInput.focus();
}

function closeOracle(byActivation = false): void {
  const panel = document.getElementById('search-oracle');
  if (panel === null) return;
  if (byActivation) appBus.emit('summon-activated', {});
  panel.classList.remove('open');
  panel.hidden = true;
  summonZone.classList.remove('active');
  summonZone.classList.add('summon-animate');
  summonVeilEl?.classList.remove('on');
  preview.cancel();
  hovered?.leave();
  syncPreviewEnabled();
  oracleInput.value = '';
  oracleInput.blur();
  updateSummonWidth();
}

export interface StageSummonSong {
  title: string;
  durationSec: number;
  absPath: string;
}

export interface StageSummonArtist {
  name: string;
  art: string | null;
  palette: string[];
  songs: StageSummonSong[];
}

let stageSummonFeed: StageSummonArtist[] | null = null;

export function stageSetSummonFeed(feed: StageSummonArtist[] | null): void {
  stageSummonFeed = feed;
}

export function stageSummonOpen(): boolean {
  return isOracleOpen();
}

export function stageOpenSummon(): void {
  openOracle();
  renderOracleResults();
}

export function stageTypeSummon(text: string): void {
  oracleInput.value = text;
  summonZone.classList.remove('summon-animate');
  updateSummonWidth();
  renderOracleResults();
}

export function stageCloseSummon(): void {
  closeOracle(false);
}

// the typed letters must NEVER survive a summon teardown — closeOracle clears
// only on the open-drawer path, so the tour's teardown calls this directly and
// unconditionally (owner bug report 2026-10-08: letters remained after SPACE)
export function stageClearSummonInput(): void {
  oracleInput.value = '';
  updateSummonWidth();
}

function stageSummonHits(query: string): Array<{ label: string; hits: SummonHit[] }> {
  const artists: SummonHit[] = [];
  const songs: SummonHit[] = [];
  for (const artist of stageSummonFeed ?? []) {
    const nameScore = nameMatchScore(query, artist.name);
    if (nameScore !== null) {
      artists.push({
        kind: 'artist',
        score: nameScore,
        artist: {
          key: `stage:${artist.name}`,
          name: artist.name,
          albums: [],
          trackCount: artist.songs.length,
          totalDuration: 0,
          artFile: artist.art,
          hay: '',
        },
      });
    }
    for (const song of artist.songs) {
      const titleScore = nameMatchScore(query, song.title);
      const score = titleScore ?? (nameScore !== null ? nameScore * SUMMON_FIELD_WEIGHT : null);
      if (score === null) continue;
      songs.push({
        kind: 'song',
        score,
        track: {
          id: `stage:${song.absPath}`,
          absPath: song.absPath,
          title: song.title,
          artist: artist.name,
          album: artist.name,
          year: null,
          bpm: null,
          durationSec: song.durationSec,
          palette: artist.palette,
          artFile: artist.art,
        } as unknown as import('../../shared/types').IndexedTrack,
      });
    }
  }
  const built: Array<{ label: string; hits: SummonHit[] }> = [
    { label: 'Artists', hits: summonSection(artists) },
    { label: 'Songs', hits: summonSection(songs) },
  ];
  return built
    .filter((s) => s.hits.length > 0)
    .sort((a, b) => (b.hits[0]?.score ?? 0) - (a.hits[0]?.score ?? 0));
}

function wireBezel(): void {
  summonZone.addEventListener('click', () => {
    if (!summonZone.classList.contains('active')) {
      openOracle();
      renderOracleResults();
    } else {
      oracleInput.focus();
    }
  });
  // the hand state rides two classes the styles read (lit / spread), never
  // :has() — a rule that looks at other elements made every text change on
  // the page restyle every card of an open river world (2026-11-30)
  const lit = new Set<Element>();
  const syncHover = (): void => {
    summonZone.classList.toggle('lit', lit.size > 0);
    summonZone.classList.toggle('spread', Array.from(lit).some((el) => el.matches('#search-summon, #summon-sun, #summon-word')));
  };
  summonZone.querySelectorAll('#search-summon, #summon-sun, #summon-word, .summon-line').forEach((el) => {
    el.addEventListener('pointerenter', () => {
      lit.add(el);
      syncHover();
    });
    el.addEventListener('pointerleave', () => {
      lit.delete(el);
      syncHover();
    });
  });
}

function wireSearch(): void {
  oracleResults.addEventListener('mouseover', (e) => {
    pointOracleRow(e.target instanceof Element ? e.target.closest('[data-interactive]') : null);
  });
  oracleInput.addEventListener('input', () => {
    summonZone.classList.remove('summon-animate');
    updateSummonWidth();
    window.clearTimeout(debounceHandle);
    debounceHandle = window.setTimeout(() => {
      renderOracleResults();
    }, 110);
  });
  oracleInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') closeSongMenu();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveOracleSelection(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const rows = oracleInteractiveRows();
      const row = rows[oracleSelection >= 0 ? oracleSelection : 0];
      if (row !== undefined) row.click();
    }
  });

  oracleResults.addEventListener('pointerover', (e) => {
    const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-interactive]');
    if (row === null || row === undefined || row.parentElement !== oracleResults) return;
    const index = oracleInteractiveRows().indexOf(row);
    if (index >= 0) setOracleSelection(index, false);
  });

}

function wireGlobalKeys(): void {
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const inInput = target instanceof Element && target.closest('input, textarea, select') !== null;
    const settingsOpen = settingsWorld.isOpen();

    if (e.key === 'Escape') {
      if (isOracleOpen()) {
        closeOracle();
        e.preventDefault();
        return;
      }
      if (settingsOpen) return;
      if (isOverlayOpen()) {
        toggleNowPlaying();
        e.preventDefault();
        return;
      }
      if (shelfSurface.isFiling() && shelfSurface.clearOnEscape()) {
        e.preventDefault();
        return;
      }
      if (queueRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (playlistRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (mostPlayedRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (allArtistsSurface.close()) {
        e.preventDefault();
        return;
      }
      if (artistRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (shelfSurface.clearOnEscape()) {
        e.preventDefault();
        return;
      }
      return;
    }

    if (e.ctrlKey || e.altKey || e.metaKey) return;

    if (!inInput && !settingsOpen && !isOracleOpen() && !isOverlayOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const dir: 1 | -1 = e.key === 'ArrowDown' ? 1 : -1;
        if (shelfSurface.isFiling()) {
          shelfSurface.step(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (queueRiverSurface.isOpen()) {
          queueRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (playlistRiverSurface.isOpen()) {
          playlistRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (allArtistsSurface.isOpen()) {
          allArtistsSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (shelfSurface.isFiling()) {
          shelfSurface.step(e.key === 'ArrowRight' ? 1 : -1, e.repeat);
          e.preventDefault();
          return;
        }
        if (queueRiverSurface.isOpen()) {
          e.preventDefault();
          return;
        }
        if (allArtistsSurface.isOpen()) {
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.albumStep(e.key === 'ArrowRight' ? 1 : -1, e.repeat);
          e.preventDefault();
          return;
        }
        if (state.mode === 'shelf' && !artistRiverSurface.isOpen()) {
          shelfSurface.step(e.key === 'ArrowRight' ? 1 : -1, e.repeat);
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'Enter') {
        if (shelfSurface.isFiling()) {
          shelfSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (queueRiverSurface.isOpen()) {
          queueRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (playlistRiverSurface.isOpen()) {
          playlistRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (allArtistsSurface.isOpen()) {
          allArtistsSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (state.mode === 'shelf') {
          shelfSurface.activateCenter();
          e.preventDefault();
          return;
        }
      }
    }

    if (!inInput && e.code === 'Space') {
      if (target instanceof Element && target.closest('button, [role="slider"]')) return;
      e.preventDefault();
      player.toggle();
      return;
    }

    if (!inInput && e.key === '/') {
      e.preventDefault();
      openOracle();
      renderOracleResults();
      return;
    }

    if (!inInput && e.key.length === 1) {
      e.preventDefault();
      openOracle();
      const start = oracleInput.selectionStart ?? oracleInput.value.length;
      const end = oracleInput.selectionEnd ?? oracleInput.value.length;
      oracleInput.setRangeText(e.key, start, end, 'end');
      summonZone.classList.remove('summon-animate');
      updateSummonWidth();
      renderOracleResults();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (shelfSurface.isFiling()) {
      shelfSurface.stepRelease();
      return;
    }
    if (queueRiverSurface.isOpen()) {
      queueRiverSurface.arrowRelease();
      return;
    }
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.arrowRelease();
      return;
    }
    if (artistRiverSurface.isOpen()) {
      artistRiverSurface.arrowRelease();
      return;
    }
    if (allArtistsSurface.isOpen()) {
      allArtistsSurface.arrowRelease();
      return;
    }
    if (state.mode === 'shelf') {
      shelfSurface.stepRelease();
    }
  });

  window.addEventListener('resize', () => {
    updateSummonWidth();
  });

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!isOracleOpen()) return;
      if (isSongMenuOpen()) return;
      const hit = e.target as HTMLElement | null;
      if (hit !== null && hit.closest('#search-oracle') !== null) return;
      if (hit !== null && hit.closest('#summon-zone') !== null) return;
      closeOracle();
    },
    true,
  );
}

type SummonKind = 'artist' | 'album' | 'song' | 'playlist';

interface SummonHit {
  kind: SummonKind;
  score: number;
  artist?: ArtistEntry;
  album?: AlbumEntry;
  track?: import('../../shared/types').IndexedTrack;
  playlist?: Playlist;
}

interface PlaylistSearchHit {
  playlist: Playlist;
  score: number;
}

function searchPlaylists(query: string): PlaylistSearchHit[] {
  const hits: PlaylistSearchHit[] = [];
  for (const pl of playlistsStore.list()) {
    const score = nameMatchScore(query, pl.name);
    if (score !== null) hits.push({ playlist: pl, score });
  }
  hits.sort(
    (a, b) => b.score - a.score || a.playlist.name.localeCompare(b.playlist.name),
  );
  return hits;
}

const SUMMON_KIND_CAP = 5;
const SUMMON_MEDIA_CAP = 5;
const SUMMON_FIELD_WEIGHT = 0.45;

function summonSection(hits: SummonHit[]): SummonHit[] {
  return [...hits].sort(
    (a, b) => b.score - a.score || summonName(a).localeCompare(summonName(b)),
  );
}

// play-count order lives INSIDE a relevance tier: the meter never promotes a
// weaker match, it only settles which of the equally-matching songs you hear
// about first (owner ruling 2026-12-04: a play is 30s of listening)
const songPlays = (hit: SummonHit): number => playCounts.count(hit.track?.id ?? '');
const songLast = (hit: SummonHit): number => playCounts.lastMs(hit.track?.id ?? '');
const albumPlays = (album: AlbumEntry): { plays: number; distinct: number } => {
  let plays = 0;
  let distinct = 0;
  for (const track of album.tracks) {
    const c = playCounts.count(track.id);
    plays += c;
    if (c > 0) distinct += 1;
  }
  return { plays, distinct };
};

function summonAlbumSection(hits: SummonHit[]): SummonHit[] {
  return [...hits].sort((a, b) => {
    if (a.album === undefined || b.album === undefined) return b.score - a.score;
    const pa = albumPlays(a.album);
    const pb = albumPlays(b.album);
    return (
      b.score - a.score ||
      pb.plays - pa.plays ||
      pb.distinct - pa.distinct ||
      summonName(a).localeCompare(summonName(b))
    );
  });
}

function summonSongSection(hits: SummonHit[]): SummonHit[] {
  return [...hits].sort(
    (a, b) =>
      b.score - a.score ||
      songPlays(b) - songPlays(a) ||
      songLast(b) - songLast(a) ||
      summonName(a).localeCompare(summonName(b)),
  );
}

// All Artists as a summon destination (owner ruling 2026-10-10): the door to
// the whole library competes by name like any artist — never pinned, sorted
// under A, and only offered when the library has music.
const ALL_ARTISTS_ENTRY: ArtistEntry = {
  key: 'motive:all-artists',
  name: 'All artists',
  albums: [],
  trackCount: 0,
  totalDuration: 0,
  artFile: null,
  hay: fold('all artists'),
};

function summonScore(query: string, name: string, fieldHay: string | null): number | null {
  const nameScore = nameMatchScore(query, name);
  const fieldScore = fieldHay !== null ? fuzzyScore(query, fieldHay) : null;
  if (nameScore === null && fieldScore === null) return null;
  return (nameScore ?? 0) + (fieldScore ?? 0) * SUMMON_FIELD_WEIGHT;
}

function summonName(hit: SummonHit): string {
  if (hit.kind === 'artist') return hit.artist?.name ?? '';
  if (hit.kind === 'album') return hit.album?.name ?? '';
  if (hit.kind === 'song') return hit.track?.title ?? '';
  return hit.playlist?.name ?? '';
}

const SUMMON_SECTION_ORDER = ['Artists', 'Songs', 'Albums', 'Playlists'];

// SEE ALL: the long tail is one click away, never dumped (owner idea
// 2026-12-04). A section past its cap ends with a quiet expand row; the
// expansion lives for this query only and folds back when the words change.
const expandedSections = new Set<string>();
let lastSummonQuery: string | null = null;

function summonHits(query: string): Array<{ label: string; hits: SummonHit[]; more: number }> {
  const artists: SummonHit[] = [];
  const albums: SummonHit[] = [];
  const songs: SummonHit[] = [];
  const playlists: SummonHit[] = [];

  for (const artist of idx.artists) {
    const field = artist.albums.map((a) => a.name).join(' ');
    const score = summonScore(query, artist.name, field);
    if (score !== null) artists.push({ kind: 'artist', score, artist });
  }
  if (idx.songs.length > 0) {
    const score = summonScore(query, ALL_ARTISTS_ENTRY.name, 'all artists');
    if (score !== null) artists.push({ kind: 'artist', score, artist: ALL_ARTISTS_ENTRY });
  }
  for (const album of idx.albums) {
    const field = `${album.artist} ${album.credit ?? ''} ${album.tracks.map((t) => t.title).join(' ')}`;
    const score = summonScore(query, album.name, field);
    if (score !== null) albums.push({ kind: 'album', score, album });
  }
  for (const song of idx.songs) {
    const track = song.track;
    const field = `${track.artist ?? ''} ${track.primaryArtist ?? ''} ${track.album ?? ''}`;
    const score = summonScore(query, track.title, field);
    if (score !== null) songs.push({ kind: 'song', score, track });
  }
  for (const hit of searchPlaylists(query)) {
    playlists.push({ kind: 'playlist', score: hit.score, playlist: hit.playlist });
  }

  const feed = (all: SummonHit[], cap: number, label: string): { hits: SummonHit[]; more: number } => {
    if (expandedSections.has(label)) return { hits: all, more: 0 };
    return { hits: all.slice(0, cap), more: Math.max(0, all.length - cap) };
  };

  const feedA = feed(summonSection(artists), SUMMON_KIND_CAP, 'Artists');
  const feedL = feed(summonAlbumSection(albums), SUMMON_MEDIA_CAP, 'Albums');
  const feedS = feed(summonSongSection(songs), SUMMON_MEDIA_CAP, 'Songs');
  const feedP = feed(summonSection(playlists), SUMMON_KIND_CAP, 'Playlists');

  const built: Array<{ label: string; hits: SummonHit[]; more: number }> = [
    { label: 'Artists', hits: feedA.hits, more: feedA.more },
    { label: 'Albums', hits: feedL.hits, more: feedL.more },
    { label: 'Songs', hits: feedS.hits, more: feedS.more },
    { label: 'Playlists', hits: feedP.hits, more: feedP.more },
  ];
  return built
    .filter((s) => s.hits.length > 0)
    .sort(
      (a, b) =>
        (b.hits[0]?.score ?? 0) - (a.hits[0]?.score ?? 0) ||
        SUMMON_SECTION_ORDER.indexOf(a.label) - SUMMON_SECTION_ORDER.indexOf(b.label),
    );
}

function renderOracleResults(): void {
  const query = oracleInput.value.trim();

  if (query === '') {
    oracleSelection = -1;
    oracleResults.replaceChildren(hintNode('Type to search anything: artists, albums, songs, playlists'));
    return;
  }

  if (query !== lastSummonQuery) {
    expandedSections.clear();
    lastSummonQuery = query;
  }
  const sections = (
    stageSummonFeed !== null ? stageSummonHits(query) : summonHits(query)
  ).map((s) => {
    const wide = s as { label: string; hits: SummonHit[]; more?: number };
    return { label: wide.label, hits: wide.hits, more: wide.more ?? 0 };
  });

  if (sections.length === 0) {
    oracleResults.replaceChildren(hintNode('No echoes found.'));
    return;
  }

  const frag = document.createDocumentFragment();
  for (const section of sections) {
    frag.append(oracleSectionHeader(section.label));
    let first = true;
    for (const hit of section.hits) {
      const row = summonRowFor(hit);
      if (first) (row as HTMLElement).dataset.sectionKey = `first:${section.label}`;
      first = false;
      frag.append(row);
    }
    if (section.more > 0) frag.append(oracleMoreRow(section.label, section.more));
  }

  const priorRow = oracleInteractiveRows()[oracleSelection] ?? null;
  const priorKey = rowIdentity(priorRow);
  oracleResults.replaceChildren(frag);
  const rows = oracleInteractiveRows();
  oracleSelection = rows.length > 0 ? 0 : -1;
  if (priorKey !== null) {
    const again = rows.findIndex((r) => rowIdentity(r) === priorKey);
    if (again >= 0) oracleSelection = again;
  }
  syncOracleSelection(false);
}

// the row's own identity across rebuilds: a dataset key per species, so a
// re-render can find the selected row again instead of dropping the hand to
// row zero (the arrow-then-Enter trap 2026-12-04: the highlight said Rachie,
// the flush judged Will's)
const rowIdentity = (row: HTMLElement | null | undefined): string | null =>
  row?.dataset.trackId ?? row?.dataset.albumKey ?? row?.dataset.artistKey ?? row?.dataset.playlistId ?? row?.dataset.sectionKey ?? null;

function oracleMoreRow(label: string, count: number): HTMLElement {
  const row = el('div', 'oracle-row kind-more');
  row.dataset.interactive = '1';
  row.dataset.sectionKey = `more:${label}`;
  const meta = el('div', 'song-meta');
  const title = el('div', 'mono dim song-title');
  title.textContent = `See all ${count} more`;
  meta.append(title);
  row.append(meta);
  row.addEventListener('click', () => {
    expandedSections.add(label);
    renderOracleResults();
    const rows = oracleInteractiveRows();
    const first = rows.findIndex((r) => r.dataset.sectionKey === `first:${label}`);
    if (first >= 0) setOracleSelection(first, false);
  });
  return row;
}

function oracleInteractiveRows(): HTMLElement[] {
  return Array.from(oracleResults.querySelectorAll<HTMLElement>('[data-interactive]'));
}

function setOracleSelection(index: number, reveal: boolean): void {
  const rows = oracleInteractiveRows();
  if (rows.length === 0) {
    oracleSelection = -1;
    return;
  }
  oracleSelection = Math.max(0, Math.min(index, rows.length - 1));
  syncOracleSelection(reveal);
}

function moveOracleSelection(delta: number): void {
  const rows = oracleInteractiveRows();
  if (rows.length === 0) return;
  const next = oracleSelection < 0 ? (delta > 0 ? 0 : rows.length - 1) : oracleSelection + delta;
  setOracleSelection((next + rows.length) % rows.length, true);
}

function syncOracleSelection(reveal: boolean): void {
  const rows = oracleInteractiveRows();
  for (const [index, row] of rows.entries()) {
    row.classList.toggle('oracle-keyboard-selected', index === oracleSelection);
  }
  if (reveal && oracleSelection >= 0) {
    rows[oracleSelection]?.scrollIntoView({ block: 'nearest' });
  }
}

function hintNode(text: string): HTMLElement {
  const node = el('div', 'oracle-hint mono dim');
  node.textContent = text;
  return node;
}

function oracleSectionHeader(label: string): HTMLElement {
  const header = el('div', 'oracle-section');
  const left = el('span', 'oracle-section-line left');
  const text = el('span', 'oracle-section-label');
  text.textContent = label;
  const right = el('span', 'oracle-section-line right');
  header.append(left, text, right);
  return header;
}

function summonRowFor(hit: SummonHit): HTMLElement {
  if (hit.kind === 'artist' && hit.artist !== undefined) return oracleArtistRow(hit.artist);
  if (hit.kind === 'album' && hit.album !== undefined) return oracleAlbumRow(hit.album);
  if (hit.kind === 'song' && hit.track !== undefined) return oracleSongRow(hit.track);
  if (hit.kind === 'playlist' && hit.playlist !== undefined) return oraclePlaylistRow(hit.playlist);
  return el('div', 'oracle-row');
}

function summonEnterArtist(name: string, focus?: { dimToAlbum?: string; focusTrackId?: string }): boolean {
  if (state.mode !== 'shelf') {
    state.mode = 'shelf';
    render();
  }
  return shelfSurface.summonEnter(name, focus);
}

function oracleSongRow(track: import('../../shared/types').IndexedTrack): HTMLElement {
  const row = el('div', 'oracle-row kind-song');
  row.dataset.interactive = '1';
  row.dataset.trackId = track.id;
  row.dataset.trackPath = track.absPath;
  if (track.absPath === playingPath) row.classList.add('playing');

  const wash = deriveRowWash(track.palette, track.paletteWeights);
  if (wash !== null) row.style.background = wash;

  const meta = el('div', 'song-meta');
  const title = el('div', 'song-title');
  title.textContent = track.title;
  const sub = el('div', 'mono dim song-sub');
  sub.textContent = `${track.artist ?? UNKNOWN_ARTIST}${
    track.album !== null ? ` — ${track.album}` : ''
  }`;
  meta.append(title, sub);

  const dur = el('div', 'mono dim song-dur');
  dur.textContent =
    track.durationSec !== null && Number.isFinite(track.durationSec)
      ? fmtTime(track.durationSec)
      : '--:--';

  row.append(meta, dur);
  attachPreview(row, [track], track.palette, false);
  row.addEventListener('click', () => {
    closeOracle(true);
    preview.hardStop();
    if (playingPath !== track.absPath) {
      player.playSingle(track);
    }
    if (!queueRiverSurface.isOpen() && !isOverlayOpen()) {
      if (artistRiverSurface.glideToTrack(track.id)) return;
      if (allArtistsSurface.glideToTrack(track.id)) return;
    }
    if (queueRiverSurface.isOpen()) queueRiverSurface.close();
    const landFromShelf = (): void => {
      const name = primaryOf(track) ?? track.artist ?? null;
      if (name !== null && summonEnterArtist(name, { focusTrackId: track.id })) return;
      appBus.emit('reveal-playing', {});
    };
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.close();
      window.setTimeout(landFromShelf, 700);
      return;
    }
    landFromShelf();
  });
  return row;
}

function oracleAlbumRow(album: AlbumEntry): HTMLElement {
  const row = el('div', 'oracle-row kind-album');
  row.dataset.interactive = '1';
  row.dataset.albumKey = album.key;
  if (album.artFile !== null) {
    row.style.backgroundImage = `url("${mediaUrl(album.artFile)}")`;
  }

  const meta = el('div', 'song-meta');
  const title = el('div', 'song-title');
  title.textContent = album.name;
  const sub = el('div', 'mono dim song-sub');
  sub.textContent = `${album.artist} · ${album.tracks.length} track${
    album.tracks.length === 1 ? '' : 's'
  }`;
  meta.append(title, sub);

  row.append(meta);
  attachPreview(row, album.tracks, album.palette, true);
  row.addEventListener('click', () => {
    closeOracle(true);
    if (summonEnterArtist(album.artist, { dimToAlbum: album.name })) return;
  });
  return row;
}

function oracleArtistRow(artist: ArtistEntry): HTMLElement {
  const row = el('div', 'oracle-row kind-artist');
  row.dataset.interactive = '1';
  row.dataset.artistKey = artist.key;
  if (artist.key === 'motive:all-artists') {
    // the door to everything wears its square's glyph, dyed by the playing
    // song's --all-icon like the shelf square
    const glyph = el('span', 'all-door');
    glyph.innerHTML = ICON_ALL_ARTISTS;
    row.append(glyph);
  } else if (artist.artFile !== null) {
    const src = artist.artFile.startsWith('data:') ? artist.artFile : mediaUrl(artist.artFile);
    row.style.backgroundImage = `url("${src}")`;
  }

  const meta = el('div', 'song-meta');
  const title = el('div', 'song-title');
  title.textContent = artist.name;
  const sub = el('div', 'mono dim song-sub');
  sub.textContent = artist.key === 'motive:all-artists'
    ? 'The whole library'
    : `${artist.albums.length} album${
        artist.albums.length === 1 ? '' : 's'
      } · ${artist.trackCount} tracks`;
  meta.append(title, sub);

  row.append(meta);
  if (artist.key !== 'motive:all-artists') {
    attachPreview(row, artist.albums.flatMap((album) => album.tracks), null, true);
  }
  row.addEventListener('click', () => {
    closeOracle(true);
    if (artistRiverSurface.isOpen() && artistRiverSurface.activeName() === artist.name) return;
    if (summonEnterArtist(artist.name)) return;
  });
  return row;
}

function oraclePlaylistRow(playlist: Playlist): HTMLElement {
  const row = el('div', 'oracle-row kind-playlist');
  row.dataset.interactive = '1';
  row.dataset.playlistId = playlist.id;
  const resolved = playlist.tracks
    .map((ref) => libraryStore.getTrackList().find((t) => t.id === ref.trackId || t.absPath === ref.absPath))
    .filter((t) => t !== undefined);
  const cover = resolved.find((t) => t.artFile !== null);
  if (cover !== undefined && cover.artFile !== null) {
    row.style.backgroundImage = `url("${mediaUrl(cover.artFile)}")`;
  }

  const meta = el('div', 'song-meta');
  const title = el('div', 'song-title');
  title.textContent = playlist.name;
  const sub = el('div', 'mono dim song-sub');
  sub.textContent = `Playlist · ${playlist.tracks.length} song${
    playlist.tracks.length === 1 ? '' : 's'
  }`;
  meta.append(title, sub);

  row.append(meta);
  attachPreview(row, resolved, null, true);
  row.addEventListener('click', () => {
    closeOracle(true);
    if (playlistRiverSurface.isOpen() && playlistRiverSurface.activeId() === playlist.id) return;
    if (summonEnterPlaylist(playlist.id)) return;
  });
  return row;
}

function summonEnterPlaylist(id: string): boolean {
  if (state.mode !== 'shelf') {
    state.mode = 'shelf';
    render();
  }
  return shelfSurface.summonEnterPlaylist(id);
}

const UNKNOWN_ARTIST = 'Unknown Artist';

function syncShelf(): void {
  shelfSurface.setBrowserVisible(state.mode === 'shelf');
}

function render(): void {
  uiTheme.popPreview();
  if (renderedMode !== state.mode) artistRiverSurface.close();
  syncShelf();
  renderedMode = state.mode;
}

interface HoveredRow {
  trackId: string;
  lit: () => void;
  unlit: () => void;
  leave: () => void;
}

const TRACE_NS = 'http://www.w3.org/2000/svg';
const TRACE_SETTLE_MS = 280;
const LABEL_SWAP_MS = 160;

function attachPreview(row: HTMLElement, tracks: import('../../shared/types').IndexedTrack[], palette: readonly string[] | null, names: boolean): void {
  if (tracks.length === 0) return;
  const tone = deriveAccent(palette as string[] | null).b;
  const trace = document.createElementNS(TRACE_NS, 'svg');
  trace.setAttribute('class', 'oracle-trace');
  for (const part of ['glow-far', 'glow-near', 'line']) {
    const stroke = document.createElementNS(TRACE_NS, 'rect');
    stroke.setAttribute('class', part);
    stroke.setAttribute('pathLength', '100');
    trace.append(stroke);
  }
  trace.style.setProperty('--trace-tone', tone);
  row.append(trace);
  const label = row.querySelector<HTMLElement>('.song-sub');
  const rest = label?.textContent ?? '';
  const state = { trackId: '', title: '', settle: 0, swap: 0, morphed: false };
  const traceOn = (): void => {
    window.clearTimeout(state.settle);
    trace.style.strokeDashoffset = '';
    row.classList.remove('trace-fade');
    row.classList.add('trace-on');
  };
  const traceOff = (): void => {
    window.clearTimeout(state.settle);
    if (!row.classList.contains('trace-on') && !row.classList.contains('trace-fade')) return;
    const held = getComputedStyle(trace).strokeDashoffset;
    row.classList.remove('trace-on', 'trace-lit');
    trace.style.strokeDashoffset = held;
    row.classList.add('trace-fade');
    void getComputedStyle(trace).opacity;
    state.settle = window.setTimeout(() => {
      trace.style.strokeDashoffset = '';
      row.classList.remove('trace-fade');
    }, TRACE_SETTLE_MS);
  };
  const labelMorph = (): void => {
    if (label === null || state.morphed) return;
    state.morphed = true;
    label.style.opacity = '0';
    state.swap = window.setTimeout(() => {
      label.textContent = `Preview: ${state.title}`;
      label.style.color = tone;
      label.style.opacity = '';
    }, LABEL_SWAP_MS);
  };
  const labelRestore = (): void => {
    window.clearTimeout(state.swap);
    if (label === null || !state.morphed) return;
    state.morphed = false;
    label.style.opacity = '0';
    state.swap = window.setTimeout(() => {
      label.textContent = rest;
      label.style.color = '';
      label.style.opacity = '';
    }, LABEL_SWAP_MS);
  };
  const controller: HoveredRow = {
    trackId: '',
    lit: (): void => {
      if (!row.classList.contains('trace-on')) return;
      row.classList.add('trace-lit');
      if (names) labelMorph();
    },
    unlit: (): void => {
      row.classList.remove('trace-lit');
      labelRestore();
    },
    leave: (): void => {
      traceOff();
      labelRestore();
      if (hovered === controller) hovered = null;
    },
  };
  row.addEventListener('mouseenter', () => {
    const pick = tracks[Math.floor(Math.random() * tracks.length)];
    if (pick === undefined) return;
    state.title = pick.title;
    controller.trackId = pick.id;
    traceOn();
    hovered = controller;
    preview.hoverEnter(pick);
  });
  row.addEventListener('mouseleave', () => {
    controller.leave();
    preview.hoverLeave();
  });
}
