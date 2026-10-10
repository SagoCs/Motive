import { createShelf, type ShelfEntry, type ShelfHandle, type ShelfRegion } from './shelf';
import { createRiverV2, type RiverV2Entry, type RiverV2Handle } from './riverV2';
import { closeSongMenu, isSongMenuOpen, openSongMenu } from './songMenu';
import { closeNowPlaying, isOverlayOpen, stageSetNowPlayingView } from './overlay';
import { stageSetLyricSheet } from './lyrics';
import {
  stageClearSummonInput,
  stageCloseSummon,
  stageOpenSummon,
  stageSetSummonFeed,
  stageSummonOpen,
  stageTypeSummon,
  type StageSummonArtist,
} from './browser';
import { setStageHeartbeat } from '../core/audioBands';
import { appBus } from '../core/appBus';
import { uiTheme } from '../core/uiTheme';
import { deriveAccent, deriveRowWash } from '../core/palette';
import { player } from '../core/player';
import { ICON_SPARK } from './icons';
import {
  cursorFlick,
  cursorGlide,
  cursorLabel,
  cursorLabelClear,
  cursorLabelText,
  cursorPress,
  cursorTip,
  cursorVanish,
  mountCursor,
  removeCursor,
} from './tourCursor';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const CROSSFADE_MS = 250;
const TEXT_DISSOLVE_MS = 150;
const LOOP_MS = 4000;
const SHELF_CENTER_ARTIST = 2;
const PLAYING_SONG = 'song:2';
const SUMMON_TARGET_ARTIST = 0; // Aster Vale
const SUMMON_WORDS: Record<number, string> = { 0: 'marigold', 2: 'amber' };
const CLOSE_HEAD = 'That\u2019s the basics.';
const CLOSE_LINE = 'You can revisit this tutorial anytime in SETTINGS.';

type StageKind = 'shelf-cold' | 'shelf-lit' | 'river';

interface TourStep {
  stage: StageKind;
  words: string;
  demo: (my: number) => Promise<void> | void;
  // the loop's normalizer: repairs ONLY the delta between the live stage and the
  // step's start state — a no-op whenever the chain delivered that state intact,
  // so a clean run never flashes and a mid-demo SPACE always lands tidy
  reset?: (my: number) => Promise<void> | void;
  // beats whose demo is the words themselves (the welcome) never loop
  loop?: boolean;
}

interface DummyArtist {
  name: string;
  ledger: string;
  hueA: number;
  hueB: number;
}

const DUMMY_ARTISTS: DummyArtist[] = [
  { name: 'Aster Vale', ledger: '4 songs', hueA: 214, hueB: 232 },
  { name: 'Blue Meridian', ledger: '5 songs', hueA: 188, hueB: 206 },
  { name: 'Cinder Lane', ledger: '5 songs', hueA: 26, hueB: 40 },
  { name: 'Drift Atlas', ledger: '6 songs', hueA: 336, hueB: 352 },
  { name: 'Ember Coast', ledger: '4 songs', hueA: 262, hueB: 278 },
];

// distinct per-artist fake catalogs — the summon example types a title only the
// target artist owns, so the song row (and the world it lands in) is unambiguous
const ARTIST_SONGS: string[][] = [
  ['Marigold Sky', 'Quiet Harbor', 'Slow Tide', 'Northern Light', 'Glass Field'],
  ['Silver Run', 'Cold Springs', 'North Shore', 'Pale Morning', 'Driftwood'],
  ['Amber Static', 'Cinder Line', 'Low Sun', 'Paper Lanterns', 'Warm Circuit'],
  ['Violet Hour', 'Night Ferry', 'Last Light', 'Slow River', 'Moon Garden'],
  ['Ember Glow', 'Ash Road', 'Wildfire', 'Red Clay', 'Dusk Ridge'],
];

const DUMMY_SONGS = ['Amber Static', 'Cinder Line', 'Low Sun', 'Paper Lanterns', 'Warm Circuit'];

let showing = false;
let exiting = false;
let closed = false;
let createdVeil = false;
let restoreHook: (() => void) | null = null;
let closeEl: HTMLDivElement | null = null;
let ducked = false;
let stepIdx = 0;
let loopTimer = 0;
let loopTotal = 0;
let stepLoops = 0;
let stageKind: StageKind | null = null;
// what the live stage river shows: 'current' = the playing state (beat 3's click
// made it); drives every river mount so repairs rebuild the right world
let riverCommit: 'none' | 'current' = 'none';
let stageRiverArtist = SHELF_CENTER_ARTIST;
let firstWords = true;
let demoRun = 0;
let pendingSleeps: Set<() => void> = new Set();
let roomEl: HTMLDivElement | null = null;
let stageEl: HTMLDivElement | null = null;
let captionRowEl: HTMLDivElement | null = null;
let captionEl: HTMLDivElement | null = null;
let hintEl: HTMLDivElement | null = null;
let rippleEl: HTMLDivElement | null = null;
let shelf: ShelfHandle | null = null;
let river: RiverV2Handle | null = null;
let shelfOrder: number[] = [];
let tourTimers: number[] = [];
let teardownTimer = 0;
let onDone: (() => void) | null = null;
let covers: string[] | null = null;

const hslToHex = (h: number, s: number, l: number): string => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number): string => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

const coverFor = (artist: DummyArtist): string => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return '';
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, `hsl(${artist.hueA} 44% 46%)`);
  grad.addColorStop(1, `hsl(${artist.hueB} 52% 16%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const shade = ctx.createLinearGradient(0, 0, 0, 256);
  shade.addColorStop(0, 'rgba(255,255,255,0.10)');
  shade.addColorStop(0.5, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.34)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 256, 256);
  return canvas.toDataURL('image/png');
};

const coverOf = (index: number): string => {
  if (covers === null) covers = DUMMY_ARTISTS.map(coverFor);
  return covers[index] ?? '';
};

const paletteFor = (artist: DummyArtist): string[] => [
  hslToHex(artist.hueA, 46, 58),
  hslToHex(artist.hueB, 44, 34),
  hslToHex((artist.hueA + artist.hueB) / 2, 40, 22),
];

const dummyEntries = (indices: number[]): ShelfEntry[] =>
  indices.map((artistIndex) => {
    const artist = DUMMY_ARTISTS[artistIndex];
    if (artist === undefined) throw new Error('dummy artist missing');
    return {
      id: `dummy:${artistIndex}`,
      name: artist.name,
      ledger: artist.ledger,
      art: coverOf(artistIndex),
      initial: artist.name.charAt(0),
    };
  });

const dummySongEntries = (artistIndex: number): RiverV2Entry[] => {
  const artist = DUMMY_ARTISTS[artistIndex];
  if (artist === undefined) throw new Error('dummy artist missing');
  const palette = paletteFor(artist);
  const wash = deriveRowWash(palette);
  const art = coverOf(artistIndex);
  return (ARTIST_SONGS[artistIndex] ?? DUMMY_SONGS).map((title, index) => ({
    id: `song:${index}`,
    title,
    meta: [artist.name],
    art,
    artThumb: art,
    tone: wash,
  }));
};

const region = (): ShelfRegion => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const later = (fn: () => void, ms: number): void => {
  tourTimers.push(window.setTimeout(fn, ms));
};

const clearTourTimers = (): void => {
  for (const timer of tourTimers) window.clearTimeout(timer);
  tourTimers = [];
  // any choreography in flight is now stale: bump the token and release its waits
  demoRun += 1;
  for (const done of [...pendingSleeps]) done();
  pendingSleeps = new Set();
  if (isSongMenuOpen()) closeSongMenu();
};

const teardownStage = (): void => {
  let hadStage = false;
  if (shelf !== null) {
    shelf.setSelected(null);
    shelf.destroy();
    shelf = null;
    hadStage = true;
  }
  if (river !== null) {
    river.destroy();
    river = null;
    hadStage = true;
  }
  document.getElementById('show-shelf')?.remove();
  document.getElementById('show-river')?.remove();
  if (hadStage && !showing) uiTheme.popSelection();
  shelfOrder = [];
  stageKind = null;
};

const flushTeardown = (): void => {
  if (teardownTimer !== 0) {
    window.clearTimeout(teardownTimer);
    teardownTimer = 0;
  }
  teardownStage();
};

const scheduleTeardown = (): void => {
  if (teardownTimer !== 0) window.clearTimeout(teardownTimer);
  teardownTimer = window.setTimeout(() => {
    teardownTimer = 0;
    teardownStage();
  }, CROSSFADE_MS + 90);
};

const focusDummy = (artistIndex: number): void => {
  const artist = DUMMY_ARTISTS[artistIndex];
  if (artist === undefined) return;
  const palette = paletteFor(artist);
  uiTheme.pushSelection(palette);
  const accent = deriveAccent(palette);
  shelf?.setSelected(`dummy:${artistIndex}`, { ledger: accent.b, ring: accent.a, glow: accent.g });
};

const focusShelfCenter = (): void => {
  const pos = Math.round(shelf?.scrollPosition() ?? 0);
  focusDummy(shelfOrder[pos] ?? SHELF_CENTER_ARTIST);
};

// lit = the playing-artist light. COLD is the law until beat 3's click earns it:
// the welcome beat mounts with nothing lit, the ESC beat's landing mounts lit.
const mountDummyShelf = (host: HTMLDivElement, lit: boolean): void => {
  if (shelf !== null) {
    shelf.destroy();
    shelf = null;
  }
  document.getElementById('show-shelf')?.remove();
  shelf = createShelf({ id: 'show-shelf' });
  shelf.mount(region(), window.devicePixelRatio || 1);
  const root = document.getElementById('show-shelf');
  if (root !== null) host.appendChild(root);
  const indices = [0, 1, 2, 3, 4];
  shelf.setEntries(dummyEntries(indices));
  shelfOrder = indices;
  if (lit) shelf.setLitIds([`dummy:${SHELF_CENTER_ARTIST}`]);
  shelf.scrollTo(SHELF_CENTER_ARTIST);
  shelf.onSettle(() => focusShelfCenter());
  shelf.setVisible(true);
  if (root !== null) {
    root.style.opacity = '0';
    window.requestAnimationFrame(() => {
      root.style.opacity = '';
    });
  }
  focusShelfCenter();
};

// committedId null = a cold river (nothing playing — the pre-click world);
// 'song:N' = the playing state. The spotlit veil rides the commit. The landing
// CENTERS the committed song — the song that matters owns the middle (owner
// ruling 2026-10-08).
const mountDummyRiver = (host: HTMLDivElement, artistIndex: number, committedId: string | null, anchor = 0): void => {
  if (river !== null) {
    river.destroy();
    river = null;
  }
  document.getElementById('show-river')?.remove();
  const artist = DUMMY_ARTISTS[artistIndex];
  if (artist !== undefined) uiTheme.pushSelection(paletteFor(artist));
  river = createRiverV2();
  river.setLayout({ smallSetPin: false, ring: false, plainEnds: true });
  river.mount(region(), window.devicePixelRatio || 1, 'show-river');
  const root = document.getElementById('show-river');
  if (root !== null) {
    root.style.opacity = '0';
    root.classList.toggle('spotlit', committedId !== null);
    host.appendChild(root);
  }
  river.setEntries(dummySongEntries(artistIndex), anchor);
  if (committedId !== null) river.setCommitted(committedId);
  // a fresh mount ignores the anchor argument (no slabs to co-move yet): pin
  // the line explicitly, so the landing truly centers the song that matters
  river.scrollTo(anchor);
  river.setVisible(true);
  stageRiverArtist = artistIndex;
  riverCommit = committedId === null ? 'none' : 'current';
  window.requestAnimationFrame(() => {
    const el = document.getElementById('show-river');
    if (el !== null) el.style.opacity = '1';
  });
};

const rippleAt = (x: number, y: number): void => {
  if (rippleEl === null) return;
  rippleEl.style.left = `${Math.round(x)}px`;
  rippleEl.style.top = `${Math.round(y)}px`;
  rippleEl.classList.remove('go');
  void rippleEl.offsetWidth;
  rippleEl.classList.add('go');
};

const swapStage = (build: (host: HTMLDivElement) => void): void => {
  if (stageEl === null) return;
  const old = stageEl.querySelector('.show-backdrop');
  const next = document.createElement('div');
  next.className = 'show-backdrop';
  build(next);
  stageEl.appendChild(next);
  window.requestAnimationFrame(() => {
    next.classList.add('in');
    if (old !== null) {
      old.classList.add('out');
      window.setTimeout(() => old.remove(), CROSSFADE_MS + 60);
    }
  });
};

const mountFor = (host: HTMLDivElement, kind: StageKind): void => {
  if (kind === 'river') {
    mountDummyRiver(host, stageRiverArtist, riverCommit === 'current' ? PLAYING_SONG : null);
  } else {
    mountDummyShelf(host, kind === 'shelf-lit');
  }
};

const ensureStage = (kind: StageKind): void => {
  if (stageKind === kind) return;
  forceStage(kind);
};

const forceStage = (kind: StageKind): void => {
  swapStage((host) => mountFor(host, kind));
  stageKind = kind;
};

const stageHost = (): HTMLDivElement | null => {
  const host = stageEl?.querySelector('.show-backdrop:last-child');
  return host instanceof HTMLDivElement ? host : null;
};

// the hint is the words themselves — no chip, no box (owner ruling 2026-10-08)
const HINT_WORDS = 'Press SPACE to continue';

const dissolveTo = (caption: string): void => {
  if (captionEl !== null) {
    captionEl.classList.add('fade');
    later(() => {
      if (captionEl !== null) {
        captionEl.textContent = caption;
        captionEl.classList.remove('fade');
      }
    }, TEXT_DISSOLVE_MS);
  }
};

const duckOut = (): void => {
  if (ducked || player.currentTrack === null) return;
  ducked = true;
  player.duckOut(1000);
};

const duckIn = (): void => {
  if (!ducked) return;
  ducked = false;
  player.duckIn(1000);
};

const restoreBasePalette = (): void => {
  const realTrack = player.currentTrack;
  uiTheme.setBase(realTrack?.palette ?? null, realTrack?.paletteWeights);
};

const pushStagePalette = (): void => {
  const artist = DUMMY_ARTISTS[SHELF_CENTER_ARTIST];
  if (artist !== undefined) uiTheme.pushSelection(paletteFor(artist));
};

const resetSummon = (): void => {
  stageSetSummonFeed(null);
  // the letters die with the teardown, UNCONDITIONALLY — never only on the
  // open-drawer path (owner bug report 2026-10-08)
  stageClearSummonInput();
  if (stageSummonOpen()) stageCloseSummon();
};

// The no-memory law: whatever the tour touched on the real app is undone, and
// reality is re-announced through the app's own path.
const resetReality = (): void => {
  stageSetNowPlayingView(null);
  setStageHeartbeat(false);
  stageSetLyricSheet(null);
  if (isOverlayOpen()) {
    closeNowPlaying();
    restoreBasePalette();
  }
  const realTrack = player.currentTrack;
  if (realTrack !== null) {
    appBus.emit('track-selected', { track: realTrack });
  } else {
    appBus.emit('tutorial-cleaned', {});
  }
  if (showing && !exiting) pushStagePalette();
};

// ---- the demos: cursor choreographies --------------------------------------
// Every demo is a stateless little scene: it starts from the step's own start
// state, the arrow performs the taught moves, and the effects land through the
// stage's own paths. A cancelled demo must finish instantly and silently, so
// every await is paired with a staleness check and clearTourTimers releases the
// pending sleeps.
// PACING LAW (owner): no dead air — breaths stay 150-350ms, the stage motion
// itself is the rhythm. A steady demo -> short breath -> demo, never a long
// pause around a burst.

const demoSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const done = (): void => {
      pendingSleeps.delete(done);
      resolve();
    };
    pendingSleeps.add(done);
    later(done, ms);
  });

const stale = (my: number): boolean => my !== demoRun || !showing || exiting;

const shelfVoidPoint = (): { x: number; y: number } => ({
  x: window.innerWidth / 2,
  y: region().y + region().height * 0.72,
});

const pressAt = async (x: number, y: number, label?: string): Promise<void> => {
  if (label !== undefined) cursorLabel(label);
  rippleAt(x, y);
  await cursorPress();
};

// the parting: the shelf parts and the artist's river rises. committedId null
// (the pre-click world) or the song that now plays — which lands CENTERED.
const partToRiver = async (my: number, artistIdx: number, committedId: string | null): Promise<void> => {
  const idx = Math.round(shelf?.scrollPosition() ?? SHELF_CENTER_ARTIST);
  shelf?.beginTransit(idx);
  await demoSleep(60);
  if (stale(my)) return;
  const anchor = committedId === null ? 0 : Number.parseInt(committedId.slice(5), 10) || 0;
  const host = stageHost();
  if (host !== null) mountDummyRiver(host, artistIdx, committedId, anchor);
  stageKind = 'river';
};

// the quiet return: the river fades, the home screen comes back — cold (nothing
// playing yet) or lit (the earned glow). A standing shelf is NEVER rebuilt: the
// parted squares perform their real return ceremony (slide home, fade back in).
// The rebuild path exists only for a stage with no shelf alive.
const walkHome = async (my: number, lit: boolean): Promise<void> => {
  const kind: StageKind = lit ? 'shelf-lit' : 'shelf-cold';
  if (river === null && stageKind === kind) return;
  const root = document.getElementById('show-river');
  if (root !== null) root.style.opacity = '0';
  await demoSleep(260);
  if (stale(my)) return;
  if (river !== null) {
    river.destroy();
    river = null;
  }
  // reuse ONLY a shelf whose root still stands in the document — a stale handle
  // over a detached root would animate nothing
  if (shelf !== null && document.getElementById('show-shelf') !== null) {
    shelf.setLitIds(lit ? [`dummy:${SHELF_CENTER_ARTIST}`] : null);
    shelf.beginReturn(SHELF_CENTER_ARTIST, () => {});
    await demoSleep(350);
    if (stale(my)) return;
  } else {
    if (shelf !== null) {
      shelf.destroy();
      shelf = null;
    }
    const host = stageHost();
    if (host !== null) mountDummyShelf(host, lit);
    await demoSleep(240);
    if (stale(my)) return;
  }
  stageKind = kind;
};

const stageSummonFeed = (): void => {
  const feed: StageSummonArtist[] = DUMMY_ARTISTS.map((artist, artistIndex) => ({
    name: artist.name,
    art: coverOf(artistIndex),
    palette: paletteFor(artist),
    songs: (ARTIST_SONGS[artistIndex] ?? DUMMY_SONGS).map((title, songIndex) => ({
      title,
      durationSec: 42 + songIndex * 17,
      absPath:
        artistIndex === SHELF_CENTER_ARTIST && songIndex === 0
          ? 'C:\\stage\\amber-static.flac'
          : `C:\\stage\\${artistIndex}-${songIndex}.flac`,
    })),
  }));
  stageSetSummonFeed(feed);
};

// beat 1 — the welcome: words only, the shelf stands cold. Nothing is staged.
const demoWelcome = async (): Promise<void> => {
  await demoSleep(300);
};

// beat 2 — SCROLL to find an artist, CLICK, the parting, her river rises.
// ENDS in the river — the chain hands beat 3 its world. Scroll and click are
// universal reflexes: the sentence carries them, the arrow performs wordlessly.
const demoFindArtist = async (my: number): Promise<void> => {
  await demoSleep(300);
  if (stale(my)) return;
  const v = shelfVoidPoint();
  await cursorGlide(v.x + Math.min(210, window.innerWidth * 0.15), v.y);
  if (stale(my)) return;
  cursorLabel('SCROLL');
  void cursorFlick();
  shelf?.glideTo(1, 1.5, 800);
  await demoSleep(880);
  if (stale(my)) return;
  void cursorFlick();
  shelf?.glideTo(SHELF_CENTER_ARTIST, 1.5, 800);
  await demoSleep(880);
  if (stale(my)) return;
  const rect = shelf?.entryRect(`dummy:${SHELF_CENTER_ARTIST}`) ?? null;
  if (rect === null) return;
  await cursorGlide(rect.x + rect.width / 2, rect.y + rect.height / 2);
  if (stale(my)) return;
  await pressAt(rect.x + rect.width / 2, rect.y + rect.height / 2, 'LEFT CLICK');
  if (stale(my)) return;
  await demoSleep(200);
  if (stale(my)) return;
  await partToRiver(my, SHELF_CENTER_ARTIST, null);
};

// beat 3 — scroll finds a song, LEFT CLICK plays it (the playing state is
// CREATED), RIGHT CLICK shows the options — the labels pair LEFT against RIGHT
// so the two clicks read as different moves. The demo ends on the playing state;
// the loop's reset unwinds it by undo, never by rebuild.
const demoPlaySong = async (my: number): Promise<void> => {
  await demoSleep(300);
  if (stale(my)) return;
  cursorLabel('SCROLL');
  void cursorFlick();
  river?.glideTo(2, 900);
  await demoSleep(950);
  if (stale(my)) return;
  const r = river?.entryRect(PLAYING_SONG) ?? null;
  if (r === null) return;
  await cursorGlide(r.x + r.width / 2, r.y + r.height / 2);
  if (stale(my)) return;
  await pressAt(r.x + r.width / 2, r.y + r.height / 2, 'LEFT CLICK');
  if (stale(my)) return;
  river?.setCommitted(PLAYING_SONG);
  riverCommit = 'current';
  document.getElementById('show-river')?.classList.add('spotlit');
  await demoSleep(700);
  if (stale(my)) return;
  const card = document.querySelector<HTMLElement>('#show-river .rv2-card.committed');
  const cr = card?.getBoundingClientRect() ?? null;
  if (card === null || cr === null) return;
  await cursorGlide(cr.x + cr.width / 2, cr.y + cr.height / 2);
  if (stale(my)) return;
  await pressAt(cr.x + cr.width / 2, cr.y + cr.height / 2, 'RIGHT CLICK');
  if (stale(my)) return;
  openSongMenu({ host: card });
  await demoSleep(1000);
  if (stale(my)) return;
  // the close is taught by the same word: right click again closes the menu —
  // and the label retires FAST, because a scroll is the very next move
  await pressAt(cr.x + cr.width / 2, cr.y + cr.height / 2, 'RIGHT CLICK');
  if (stale(my)) return;
  closeSongMenu();
  cursorLabelClear();
};

// beat 4 — the river scrolls away from the PLAYING song, a DOUBLE CLICK in the
// void returns to it. The return aims at the song carrying the bloom — never
// "whatever card happens to be centered" (owner bug report 2026-10-08).
const demoReturnSong = async (my: number): Promise<void> => {
  await demoSleep(350);
  if (stale(my)) return;
  const home = Number.parseInt(PLAYING_SONG.slice(5), 10);
  if (Number.isNaN(home)) return;
  const away = home >= 2 ? home - 2 : home + 2;
  const v = { x: window.innerWidth / 2, y: BEZEL_H + 150 };
  await cursorGlide(v.x, v.y);
  if (stale(my)) return;
  cursorLabel('SCROLL');
  void cursorFlick();
  river?.glideTo(away, 900);
  await demoSleep(950);
  if (stale(my)) return;
  await pressAt(v.x, v.y, 'DOUBLE CLICK');
  if (stale(my)) return;
  await demoSleep(60);
  if (stale(my)) return;
  await pressAt(v.x, v.y);
  if (stale(my)) return;
  river?.glideTo(home, 900);
  await demoSleep(400);
};

// beat 5 — the round trip: the arrow left-clicks the centered artist (the
// parting carries in), then the "Press ESC" tag rides the cursor and the river
// quits back to the home screen. ESC taught as the way out of any world.
const demoEscHome = async (my: number): Promise<void> => {
  await demoSleep(300);
  if (stale(my)) return;
  if (stageKind !== 'shelf-lit') {
    await walkHome(my, true);
    if (stale(my)) return;
  }
  const rect = shelf?.entryRect(`dummy:${SHELF_CENTER_ARTIST}`) ?? null;
  if (rect === null) return;
  await cursorGlide(rect.x + rect.width / 2, rect.y + rect.height / 2);
  if (stale(my)) return;
  await pressAt(rect.x + rect.width / 2, rect.y + rect.height / 2, 'LEFT CLICK');
  if (stale(my)) return;
  await demoSleep(200);
  if (stale(my)) return;
  await partToRiver(my, SHELF_CENTER_ARTIST, PLAYING_SONG);
  await demoSleep(650);
  if (stale(my)) return;
  cursorLabel('ESC');
  await demoSleep(650);
  if (stale(my)) return;
  await walkHome(my, true);
  if (stale(my)) return;
  await demoSleep(400);
};

// beat 6 — the double-click on the shelf: drift away silently, DOUBLE CLICK
// stays silent too (the move was introduced in beat 4), glide home to the lit
// artist. Self-restoring.
const demoReturnArtist = async (my: number): Promise<void> => {
  await demoSleep(350);
  if (stale(my)) return;
  const v = shelfVoidPoint();
  await cursorGlide(v.x - Math.min(190, window.innerWidth * 0.13), v.y);
  if (stale(my)) return;
  cursorLabel('SCROLL');
  void cursorFlick();
  shelf?.glideTo(4, 1.5, 800);
  await demoSleep(880);
  if (stale(my)) return;
  await cursorGlide(v.x, v.y);
  if (stale(my)) return;
  await pressAt(v.x, v.y, 'DOUBLE CLICK');
  if (stale(my)) return;
  await demoSleep(60);
  if (stale(my)) return;
  await pressAt(v.x, v.y);
  if (stale(my)) return;
  shelf?.glideTo(SHELF_CENTER_ARTIST, 1.9, 500);
  await demoSleep(350);
};

// beat 7 — the triple-click: from a wrong, unlit square, straight to the song.
// The shelf SLIDES home to the artist first, then parts — the river rises with
// the playing song CENTERED and glowing, the others dimmed.
const demoGotoSong = async (my: number): Promise<void> => {
  await demoSleep(350);
  if (stale(my)) return;
  const v = shelfVoidPoint();
  await cursorGlide(v.x - Math.min(190, window.innerWidth * 0.13), v.y);
  if (stale(my)) return;
  cursorLabel('SCROLL');
  void cursorFlick();
  shelf?.glideTo(4, 1.5, 800);
  await demoSleep(880);
  if (stale(my)) return;
  await cursorGlide(v.x, v.y);
  if (stale(my)) return;
  for (let i = 0; i < 3; i++) {
    await pressAt(v.x, v.y, i === 0 ? 'TRIPLE CLICK' : undefined);
    if (stale(my)) return;
    if (i < 2) {
      await demoSleep(190);
      if (stale(my)) return;
    }
  }
  await demoSleep(150);
  if (stale(my)) return;
  shelf?.glideTo(SHELF_CENTER_ARTIST, 1.9, 500);
  await demoSleep(700);
  if (stale(my)) return;
  await partToRiver(my, SHELF_CENTER_ARTIST, PLAYING_SONG);
  // the loop learns the way home: the ESC tag rides the cursor and the river
  // quits back to the lit home screen — every world-exit in the tour reads
  // the same (owner ruling 2026-10-08)
  await demoSleep(650);
  if (stale(my)) return;
  cursorLabel('ESC');
  await demoSleep(650);
  if (stale(my)) return;
  await walkHome(my, true);
  if (stale(my)) return;
  await demoSleep(400);
};

// the summon's landing: the real world-to-world grammar — the river hands back,
// the shelf finds the other artist's square, and parts into THEIR world. The
// pass-through shelf shows all squares NORMAL (no current-artist light — owner
// ruling 2026-10-08); only the landing river dims its non-centered songs.
const summonLand = async (my: number, artistIdx: number): Promise<void> => {
  const root = document.getElementById('show-river');
  if (root !== null) root.style.opacity = '0';
  await demoSleep(280);
  if (stale(my)) return;
  if (river !== null) {
    river.destroy();
    river = null;
  }
  const host = stageHost();
  if (host !== null) mountDummyShelf(host, false);
  stageKind = 'shelf-cold';
  shelf?.glideTo(artistIdx, 1.9, 500);
  await demoSleep(820);
  if (stale(my)) return;
  await partToRiver(my, artistIdx, 'song:0');
};

// beat 8 — the summon: from inside any world, TYPE, and cross into the song's
// own world. The example ping-pongs between two artists' rivers, so the loop's
// return trip IS the next pass. No labels (owner: TYPE need not be written);
// the world behind the drawer keeps its colors — the drawer's own veil dims.
const demoSummon = async (my: number): Promise<void> => {
  resetSummon();
  stageSummonFeed();
  // the dim PERSISTS through the whole beat (owner ruling 2026-10-08): the
  // landing's dimmed river never flips bright — the drawer's own veil focuses
  const target = stageRiverArtist === SUMMON_TARGET_ARTIST ? SHELF_CENTER_ARTIST : SUMMON_TARGET_ARTIST;
  const word = SUMMON_WORDS[target] ?? 'amber';
  await demoSleep(350);
  if (stale(my)) return;
  const sx = window.innerWidth / 2;
  const sy = BEZEL_H / 2 + 8;
  await cursorGlide(sx, sy);
  if (stale(my)) return;
  await pressAt(sx, sy);
  if (stale(my)) return;
  stageOpenSummon();
  await demoSleep(500);
  if (stale(my)) return;
  let typed = '';
  for (const ch of word) {
    typed += ch;
    stageTypeSummon(typed);
    await demoSleep(160);
    if (stale(my)) return;
  }
  await demoSleep(650);
  if (stale(my)) return;
  const row = document.querySelector<HTMLElement>('#search-oracle .oracle-row.kind-song');
  if (row === null) return;
  const rr = row.getBoundingClientRect();
  await cursorGlide(rr.x + rr.width / 2, rr.y + rr.height / 2);
  if (stale(my)) return;
  await pressAt(rr.x + rr.width / 2, rr.y + rr.height / 2);
  if (stale(my)) return;
  row.classList.add('picked');
  await demoSleep(650);
  if (stale(my)) return;
  row.classList.remove('picked');
  stageCloseSummon();
  stageSetSummonFeed(null);
  await demoSleep(380);
  if (stale(my)) return;
  await summonLand(my, target);
};

// ---- the resets: conditional normalizers -----------------------------------
// The chain delivers each beat's start state intact; the reset only repairs the
// delta a mid-demo SPACE left behind. A clean run never flashes.

const ensureShelf = async (my: number, lit: boolean): Promise<void> => {
  const kind: StageKind = lit ? 'shelf-lit' : 'shelf-cold';
  if (stageKind === kind && river === null) return;
  if (river !== null) {
    await walkHome(my, lit);
    return;
  }
  forceStage(kind);
};

// A river wanted: when the stage still stands on the home screen, the REAL
// parting carries us in — never a crossfade jump (owner ruling 2026-10-08).
const wantRiver = async (my: number, commit: 'none' | 'current'): Promise<void> => {
  if (stageKind === 'river') {
    if (riverCommit === commit) return;
    // wrong commit state on a living river: undo or bloom in place
    const committed = commit === 'current';
    river?.setCommitted(committed ? PLAYING_SONG : null);
    riverCommit = commit;
    document.getElementById('show-river')?.classList.toggle('spotlit', committed);
    if (committed) river?.glideTo(Number.parseInt(PLAYING_SONG.slice(5), 10) || 0, 900);
    await demoSleep(400);
    return;
  }
  if (shelf !== null) {
    await partToRiver(my, stageRiverArtist, commit === 'current' ? PLAYING_SONG : null);
    return;
  }
  riverCommit = commit;
  forceStage('river');
};

// beat 3's cycle start: the unplayed river. Reached by UNDO when the playing
// state is live (the bloom fades, the river glides home), by the real parting
// when SPACE interrupted from the home screen — never a crossfade.
const resetRiverCold = async (my: number): Promise<void> => {
  if (stageKind === 'shelf-cold' || stageKind === 'shelf-lit') {
    await partToRiver(my, SHELF_CENTER_ARTIST, null);
    return;
  }
  if (stageKind !== 'river') return;
  if (riverCommit !== 'none') {
    river?.setCommitted(null);
    riverCommit = 'none';
    document.getElementById('show-river')?.classList.remove('spotlit');
    // the glide home IS a scroll — the arrow says so, with the usual nudge
    cursorLabel('SCROLL');
    void cursorFlick();
    river?.glideTo(0, 900);
    await demoSleep(400);
  }
};

const STEPS: TourStep[] = [
  {
    stage: 'shelf-cold',
    words: 'Welcome. Let\u2019s learn the basics of MOTIVE.',
    demo: demoWelcome,
    loop: false,
  },
  {
    stage: 'shelf-cold',
    words: 'SCROLL to find an artist. CLICK to see their songs.',
    demo: demoFindArtist,
    reset: (my) => ensureShelf(my, false),
  },
  {
    stage: 'river',
    words: 'SCROLL to find a song, CLICK to play it. RIGHT CLICK for more options.',
    demo: demoPlaySong,
    // the cycle's undo: the playing state returns to nothing by undo — the
    // bloom fades, the river glides home — and a SPACE from the home screen
    // enters through the real parting
    reset: (my) => resetRiverCold(my),
  },
  {
    stage: 'river',
    words: 'Quickly return to the playing song with a DOUBLE CLICK.',
    demo: demoReturnSong,
    reset: (my) => wantRiver(my, 'current'),
  },
  {
    stage: 'river',
    words: 'Return to the home screen at any time by pressing ESC.',
    demo: demoEscHome,
    reset: (my) => ensureShelf(my, true),
  },
  {
    stage: 'shelf-lit',
    words: 'Go to the current artist with a DOUBLE CLICK.',
    demo: demoReturnArtist,
    reset: (my) => ensureShelf(my, true),
  },
  {
    stage: 'shelf-lit',
    words: 'TRIPLE CLICK to go straight from the home screen to the current song.',
    demo: demoGotoSong,
    reset: (my) => ensureShelf(my, true),
  },
  {
    stage: 'river',
    words: 'TYPE the name of a song or artist and MOTIVE will automatically take you there.',
    demo: demoSummon,
    // the ping-pong lives here: an intact river is the next pass's start
    reset: (my) => {
      if (stageKind !== 'river') return wantRiver(my, 'current');
    },
  },
];

const stopLoop = (): void => {
  if (loopTimer !== 0) {
    window.clearTimeout(loopTimer);
    loopTimer = 0;
  }
};

// one loop cycle: normalize -> breath -> demo; the next cycle is chained off the
// demo's completion, so the cadence never chops a demo mid-flight
const runCycle = (step: TourStep, withReset: boolean): void => {
  if (!showing || exiting || closed) return;
  const my = ++demoRun;
  const cycleStart = Date.now();
  void (async () => {
    if (withReset) {
      await step.reset?.(my);
      if (my !== demoRun || !showing || exiting || closed) return;
    }
    await demoSleep(300);
    if (my !== demoRun || !showing || exiting || closed) return;
    await step.demo(my);
    if (my !== demoRun || !showing || exiting || closed) return;
    if (step.loop === false) return;
    const wait = Math.max(600, LOOP_MS - (Date.now() - cycleStart));
    loopTimer = window.setTimeout(() => {
      if (!showing || exiting || closed || my !== demoRun) return;
      stepLoops += 1;
      loopTotal += 1;
      clearTourTimers();
      runCycle(step, true);
    }, wait);
  })();
};

const startLoop = (step: TourStep): void => {
  stopLoop();
  stepLoops = 0;
  runCycle(step, true);
};

const enterStep = (index: number): void => {
  const step = STEPS[index];
  if (step === undefined || roomEl === null) return;
  stepIdx = index;
  closed = false;
  clearTourTimers();
  stopLoop();
  resetSummon();
  // the beat's RESET owns the stage repair: it performs the real ceremony when
  // the chain broke (a parting, a return), never the crossfade jump. Only a
  // beat without a reset (the welcome) mounts its stage here.
  if (step.reset === undefined) ensureStage(step.stage);
  if (firstWords) {
    firstWords = false;
    if (captionEl !== null) captionEl.textContent = step.words;
    if (hintEl !== null) hintEl.textContent = HINT_WORDS;
  } else {
    dissolveTo(step.words);
  }
  window.setTimeout(() => {
    if (captionRowEl !== null) captionRowEl.style.opacity = '';
  }, TEXT_DISSOLVE_MS + 60);
  startLoop(step);
};

const fadeWordsOut = (): void => {
  captionEl?.classList.add('fade');
  hintEl?.classList.add('fade');
};

// the close: EVERYTHING fades out, and the ending rises centered — large
// letters, the settings line beneath, the hint beneath that. The gear holds a
// STEADY glow (no flashing loop). The sound rises on the SPACE that entered
// this close (the goodbye law); the arrow simply disappears.
const startClose = (): void => {
  if (roomEl === null) return;
  closed = true;
  stopLoop();
  clearTourTimers();
  resetSummon();
  duckIn();
  fadeWordsOut();
  swapStage(() => {});
  if (shelf !== null || river !== null) scheduleTeardown();
  // the arrow's purposeful exit: it glides to the glowing SETTINGS square —
  // the thing the words just named — and fades out on arrival (owner idea)
  const gear = document.getElementById('btn-settings');
  if (gear !== null) {
    const gr = gear.getBoundingClientRect();
    void cursorGlide(gr.x + gr.width / 2, gr.y + gr.height / 2).then(() => cursorVanish());
  } else {
    cursorVanish();
  }
  document.getElementById('btn-settings')?.classList.add('tour-gear-steady');
  later(() => {
    if (!showing || !closed || roomEl === null) return;
    closeEl = document.createElement('div');
    closeEl.id = 'show-goodbye';
    const head = document.createElement('div');
    head.className = 'show-goodbye-head';
    head.textContent = CLOSE_HEAD;
    const line = document.createElement('div');
    line.className = 'show-goodbye-line';
    line.textContent = CLOSE_LINE;
    const hint = document.createElement('div');
    hint.className = 'show-goodbye-hint';
    hint.textContent = HINT_WORDS;
    closeEl.append(head, line, hint);
    roomEl?.appendChild(closeEl);
    window.requestAnimationFrame(() => closeEl?.classList.add('on'));
  }, CROSSFADE_MS + 250);
};

const advance = (): void => {
  if (!showing || exiting) return;
  if (closed) {
    finishTour();
    return;
  }
  const next = stepIdx + 1;
  if (next >= STEPS.length) {
    startClose();
    return;
  }
  enterStep(next);
};

const stagedLeave = (): void => {
  if (restoreHook !== null) {
    const hook = restoreHook;
    restoreHook = null;
    hook();
  }
  roomEl?.classList.add('leaving');
  window.setTimeout(() => {
    cleanup();
    const done = onDone;
    onDone = null;
    done?.();
  }, 430);
};

// SPACE on the close: the words go, and the landing follows. A replay hands
// straight back to settings; the first tour shows the brand card, then the
// landing. (The sound already rose when the close began; the arrow is gone.)
const finishTour = (): void => {
  if (exiting) return;
  exiting = true;
  closed = false;
  stopLoop();
  clearTourTimers();
  if (closeEl !== null) closeEl.classList.add('fade');
  if (restoreHook !== null) {
    stagedLeave();
    return;
  }
  later(() => {
    // no `exiting` guard here — the card IS the exit sequence in flight
    if (!showing || roomEl === null) return;
    const card = document.createElement('div');
    card.id = 'show-welcome';
    card.innerHTML = `<div class="show-welcome-mark">${ICON_SPARK}</div><div class="show-welcome-word">WELCOME TO MOTIVE</div>`;
    roomEl.appendChild(card);
    window.requestAnimationFrame(() => card.classList.add('on'));
    later(() => stagedLeave(), 2800);
  }, 400);
};

const cleanup = (): void => {
  stopLoop();
  clearTourTimers();
  closeSongMenu();
  resetSummon();
  resetReality();
  restoreBasePalette();
  closed = false;
  closeEl = null;
  restoreHook = null;
  ducked = false;
  firstWords = true;
  document.getElementById('btn-settings')?.classList.remove('tour-gear-steady');
  removeCursor();
  flushTeardown();
  roomEl?.remove();
  roomEl = null;
  stageEl = null;
  captionRowEl = null;
  captionEl = null;
  hintEl = null;
  rippleEl = null;
  document.body.classList.remove('show-up');
  const veil = document.getElementById('veil');
  veil?.classList.remove('show');
  if (createdVeil && veil !== null) veil.remove();
  createdVeil = false;
  showing = false;
};

export const pulseGear = (): Promise<void> =>
  new Promise((resolve) => {
    const gear = document.getElementById('btn-settings');
    if (gear === null) {
      resolve();
      return;
    }
    let settled = false;
    const cleanupGear = (): void => {
      if (settled) return;
      settled = true;
      gear.classList.remove('welcome-glow');
      resolve();
    };
    gear.addEventListener('animationend', cleanupGear, { once: true });
    gear.classList.add('welcome-glow');
    window.setTimeout(cleanupGear, 3200);
  });

const buildRoom = (veil: HTMLElement): void => {
  roomEl = document.createElement('div');
  roomEl.id = 'show-room';
  stageEl = document.createElement('div');
  stageEl.id = 'show-stage';
  const captionRow = document.createElement('div');
  captionRow.className = 'show-caption-row';
  captionRowEl = captionRow;
  captionEl = document.createElement('div');
  captionEl.className = 'show-caption';
  hintEl = document.createElement('div');
  hintEl.className = 'show-hint';
  captionRow.append(captionEl, hintEl);
  rippleEl = document.createElement('div');
  rippleEl.id = 'show-ripple';
  roomEl.append(stageEl, captionRow, rippleEl);
  mountCursor(roomEl, window.innerWidth * 0.62, window.innerHeight * 0.74);
  veil.appendChild(roomEl);
};

export interface TourOptions {
  restoreHook?: () => void;
}

export function startTour(done: () => void, options: TourOptions = {}): void {
  if (showing) return;
  let veil = document.getElementById('veil');
  if (veil === null) {
    veil = document.createElement('div');
    veil.id = 'veil';
    document.body.appendChild(veil);
    createdVeil = true;
  }
  showing = true;
  exiting = false;
  closed = false;
  closeEl = null;
  restoreHook = options.restoreHook ?? null;
  stepIdx = 0;
  loopTotal = 0;
  riverCommit = 'none';
  stageRiverArtist = SHELF_CENTER_ARTIST;
  onDone = done;
  veil.classList.add('show');
  document.body.classList.add('show-up');
  veil.querySelector('.welcome-moment')?.classList.add('leaving');
  window.setTimeout(() => {
    if (!showing) return;
    buildRoom(veil);
    duckOut();
    enterStep(0);
  }, 380);
}

export function initTour(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (!showing) return;
      e.preventDefault();
      e.stopPropagation();
      // SPACE is the only live key (held keys do not repeat-advance); ESC and
      // every other key are swallowed for the whole scene
      if (e.key === ' ' && !e.repeat) advance();
    },
    true,
  );
  window.addEventListener('resize', () => {
    if (!showing) return;
    const current = region();
    shelf?.setRegion(current, window.devicePixelRatio || 1);
    river?.setRegion(current, window.devicePixelRatio || 1);
  });
  appBus.on('tutorial-replay', () => {
    if (showing) return;
    startTour(() => {}, {
      restoreHook: () => appBus.emit('tutorial-restore', {}),
    });
  });
  (window as unknown as Record<string, unknown>).__tour = {
    up: () => showing,
    step: () => stepIdx + 1,
    count: () => STEPS.length,
    atClose: () => closed,
    words: () => captionEl?.textContent ?? null,
    hint: () => hintEl?.textContent ?? null,
    kind: () => STEPS[stepIdx]?.stage ?? null,
    stageKind: () => stageKind,
    stageRiverArtist: () => stageRiverArtist,
    loops: () => loopTotal,
    stepLoops: () => stepLoops,
    replay: () => restoreHook !== null,
    label: () => cursorLabelText(),
    goodbyeWords: () => closeEl?.textContent ?? null,
    gearSteady: () => document.getElementById('btn-settings')?.classList.contains('tour-gear-steady') ?? false,
    spotlit: () => document.querySelector('#show-river.spotlit') !== null,
    welcomeUp: () => document.getElementById('show-welcome')?.classList.contains('on') ?? false,
    menuUp: () => document.querySelector('#show-river .song-menu') !== null,
    gearGlow: () => document.getElementById('btn-settings')?.classList.contains('welcome-glow') ?? false,
    shelfCards: () => document.querySelectorAll('#show-shelf .shelf-card').length,
    riverCards: () => document.querySelectorAll('#show-river .rv2-card').length,
    litSquare: () => document.querySelector('#show-shelf .shelf-card.dimmed') !== null,
    lanternHidden: () => {
      const canvas = document.getElementById('lantern-canvas');
      return canvas === null ? null : getComputedStyle(canvas).display === 'none';
    },
    cursor: () => cursorTip(),
  };
}
