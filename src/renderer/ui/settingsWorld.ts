import { mediaUrl } from '../core/player';
import { libraryRestore, libraryRestoreArtist, libraryDeleteArtist } from '../core/songActions';
import { playlistsStore } from '../core/playlistsStore';
import { seatBetweenInstruments, thumbOf } from '../core/dom';
import { deriveRowWash } from '../core/palette';
import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { primaryOf } from '../core/searchIndex';
import { ICON_MOTION, ICON_LIBRARY, ICON_RESTORE, ICON_NOTE, ICON_HELP } from './icons';
import { buildVoidDust } from './starfield';
import { createShelf, type ShelfEntry, type ShelfHandle, type ShelfRegion } from './shelf';
import { createRiverV2, type RiverV2Entry } from './riverV2';
import type { IndexedTrack, LibraryResult } from '../../shared/types';

export interface SettingChoice {
  value: string;
  label: string;
}

export interface SettingSample {
  text: string;
  sizeFor: (value: string) => string;
  sizeCurrent: () => string;
}

export interface SettingDef {
  id: string;
  label: string;
  description?: string;
  type: 'toggle' | 'choice' | 'action';
  options?: SettingChoice[];
  value: () => string;
  activate?: () => void;
  choose?: (value: string) => void;
  enabled?: () => boolean;
  sample?: SettingSample;
}

export interface SettingsWorldCategories {
  motion: SettingDef[];
  lyrics: SettingDef[];
}

const CARD_DEFS: Array<{ id: string; panel: 'tutorial' | 'motion' | 'lyrics' | 'vault' | 'forgotten'; label: string; ledger: string; icon: string }> = [
  { id: 'settings:forgotten', panel: 'forgotten', label: 'Forgotten', ledger: 'Bring back forgotten songs', icon: ICON_RESTORE },
  { id: 'settings:vault', panel: 'vault', label: 'Library', ledger: 'Change how Motive manages music', icon: ICON_LIBRARY },
  { id: 'settings:tutorial', panel: 'tutorial', label: 'Tutorial', ledger: 'Watch the tour again', icon: ICON_HELP },
  { id: 'settings:lyrics', panel: 'lyrics', label: 'Lyrics', ledger: 'Words and timing', icon: ICON_NOTE },
  { id: 'settings:motion', panel: 'motion', label: 'Motion', ledger: 'Effects and pulse', icon: ICON_MOTION },
];

let forgottenNote: HTMLDivElement | null = null;
let moveVeil: HTMLDivElement | null = null;
let moveCount: HTMLDivElement | null = null;

const pluralish = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

// — The FORGOTTEN shelf (spec-artist-management): the forgotten door opens a
// shelf of artist squares, each with its own slide-away (RESTORE / DELETE),
// and each square enters a per-artist world of forgotten songs. —
let fShelf: ShelfHandle | null = null;
let fShelfNote: HTMLDivElement | null = null;
let fRestoreEl: HTMLButtonElement | null = null;
let fDeleteEl: HTMLButtonElement | null = null;
let fDepartEl: HTMLDivElement | null = null;
let fSceneOpen = false;
let fSceneId: string | null = null;
let fSceneIdx = -1;
let fSceneFocus: 'restore' | 'delete' = 'restore';
let fDeleteHover = false;
let fSceneRiseTimer = 0;
let fPendingManage: string | null = null;
// the depart window: from the click until the shelf has returned without the
// square, the store listener stands down — its mid-flight rebuild would snap
// the neighbors into place and kill the close-the-gap slide
let fDeparting = false;
let forgottenArtist: string | null = null;

const artistForgottenSongs = (name: string): IndexedTrack[] =>
  libraryStore.getForgotten().filter((t) => primaryOf(t) === name);

const forgottenArtistEntries = (): ShelfEntry[] => {
  interface Group {
    n: number;
    artFile: string | null;
    tone: IndexedTrack | undefined;
  }
  const groups = new Map<string, Group>();
  for (const t of libraryStore.getForgotten()) {
    const name = primaryOf(t);
    if (name === null || name.trim() === '') continue;
    let g = groups.get(name);
    if (g === undefined) {
      g = { n: 0, artFile: null, tone: undefined };
      groups.set(name, g);
    }
    g.n += 1;
    if (g.artFile === null && t.artFile !== null) g.artFile = t.artFile;
    if (g.tone === undefined && t.palette !== null) g.tone = t;
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : 1))
    .map(([name, g]) => ({
      id: `forgotten-artist:${name}`,
      name,
      ledger: pluralish(g.n, 'song'),
      art: g.artFile !== null ? mediaUrl(g.artFile) : null,
      initial: name.charAt(0).toUpperCase(),
    }));
};

const fCardEl = (id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`#settings-forgotten-shelf .shelf-card[data-id="${id}"]`) ?? null;

const setFCardDissolved = (id: string, dissolved: boolean): void => {
  const el = fCardEl(id);
  if (el === null) return;
  el.style.transition = 'opacity 300ms var(--ease-drift)';
  el.style.opacity = dissolved ? '0' : '1';
  if (dissolved) return;
  window.setTimeout(() => {
    el.style.transition = '';
    el.style.opacity = '';
  }, 330);
};

const makeForgottenNote = (): HTMLDivElement => {
  const node = document.createElement('div');
  node.className = 'libraries-forgotten-note';
  const main = document.createElement('div');
  main.className = 'libraries-forgotten-note-main';
  main.textContent = 'Nothing is forgotten';
  const hint = document.createElement('div');
  hint.className = 'libraries-forgotten-note-hint';
  hint.textContent = 'Esc to return';
  node.append(main, hint);
  node.append(buildVoidDust());
  return node;
};

const syncForgottenNote = (): void => {
  const shelfEmpty = view === 'forgotten' && forgottenArtistEntries().length === 0;
  const worldEmpty =
    view === 'forgotten-artist' && forgottenArtist !== null && artistForgottenSongs(forgottenArtist).length === 0;
  fShelfNote?.classList.toggle('on', shelfEmpty);
  forgottenNote?.classList.toggle('on', worldEmpty);
};

let root: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let nameEl: HTMLDivElement | null = null;
let subEl: HTMLDivElement | null = null;
let shelf: ShelfHandle | null = null;
let river: ReturnType<typeof createRiverV2> | null = null;
let libRiver: ReturnType<typeof createRiverV2> | null = null;
let categories: SettingsWorldCategories = { motion: [], lyrics: [] };
let focusId = 'settings:tutorial';
let view: 'cards' | 'river' | 'forgotten' | 'forgotten-artist' = 'cards';
let riverCategory: 'motion' | 'lyrics' | 'vault' | null = null;

const vaultDefs: SettingDef[] = [
  { id: 'library:location', type: 'action', label: 'Change Location', description: 'Change where Motive scans for files', value: () => '', activate: () => startVaultChoose() },
  { id: 'library:move', type: 'action', label: 'Move Library', description: 'Your songs are copied to the folder you choose. Nothing is deleted.', value: () => '', activate: () => startVaultMove() },
];
let fieldToken = 0;
let openChoiceId: string | null = null;
let choiceFocus = 0;
let onClosed: (() => void) | null = null;
let open = false;

const region = (): ShelfRegion => ({
  x: 0,
  y: 52,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - 114),
});

const cardIndexFor = (panel: 'tutorial' | 'motion' | 'lyrics' | 'vault' | 'forgotten'): number =>
  CARD_DEFS.findIndex((d) => d.panel === panel);

const oracleOpen = (): boolean => {
  const panel = document.getElementById('search-oracle');
  return panel !== null && !panel.hidden;
};

const setFocus = (id: string): void => {
  focusId = id;
  shelf?.setSelected(id);
};

const wordFor = (def: SettingDef): string => (def.value() === 'on' ? 'Toggle Off' : 'Toggle On');

const cardEl = (id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`#settings-river .rv2-card[data-id="${id}"]`) ?? null;

const defsFor = (): SettingDef[] => {
  if (riverCategory === 'vault') return vaultDefs;
  if (riverCategory === null) return [];
  return categories[riverCategory];
};

const defById = (id: string): SettingDef | null => {
  if (riverCategory === null) return null;
  return defsFor().find((d) => d.id === id) ?? null;
};

const riverEntries = (cat: 'motion' | 'lyrics' | 'vault'): RiverV2Entry[] => {
  if (cat === 'vault') {
    return vaultDefs.map((def) => ({
      id: def.id,
      title: def.label,
      meta: [],
      art: null,
      ghost: false,
    }));
  }
  return categories[cat].map((def) => ({
    id: def.id,
    title: def.label,
    meta: [],
    art: null,
    ghost: def.enabled?.() === false,
  }));
};

let replayFromSettings = false;

// the Tutorial card IS the trigger: clicking it (or Enter on it) replays the
// tour immediately — no secondary screen. Settings returns when the tour ends.
const replayTour = (): void => {
  replayFromSettings = true;
  settingsWorld.close();
  appBus.emit('tutorial-replay', {});
};

const ensureVeil = (el: HTMLElement, def: SettingDef): void => {
  if (def.type !== 'choice' || def.options === undefined) return;
  if (el.querySelector('.sw-veil') !== null) return;
  const veil = document.createElement('div');
  veil.className = 'sw-veil';
  const row = document.createElement('div');
  row.className = 'sw-opts';
  for (const choice of def.options) {
    const opt = document.createElement('button');
    opt.type = 'button';
    opt.className = 'sw-opt';
    opt.textContent = choice.label;
    opt.addEventListener('pointerdown', (e) => e.stopPropagation());
    opt.addEventListener('pointerenter', () => {
      if (def.sample === undefined) return;
      const sample = el.querySelector<HTMLElement>('.sw-sample');
      if (sample !== null) sample.style.fontSize = def.sample.sizeFor(choice.value);
    });
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      def.choose?.(choice.value);
      refresh();
    });
    row.append(opt);
  }
  veil.append(row);
  el.append(veil);
};

const syncRiverCards = (): void => {
  if (riverCategory === null) return;
  for (const def of defsFor()) {
    const el = cardEl(def.id);
    if (el === null) continue;
    if (def.type === 'toggle') {
      let cap = el.querySelector<HTMLElement>('.rv2-cap');
      if (cap === null) {
        cap = document.createElement('span');
        cap.className = 'rv2-cap';
        // the open word IS the switch: clicking it commits (the two-stage
        // grammar's second press); the click must not fall through to the card
        cap.addEventListener('pointerdown', (e) => e.stopPropagation());
        cap.addEventListener('click', (e) => {
          e.stopPropagation();
          def.activate?.();
          flipWord(def);
          scheduleToggleClose();
        });
        el.append(cap);
      }
      const word = wordFor(def);
      if (cap.textContent !== word) cap.textContent = word;
    } else {
      ensureVeil(el, def);
      const value = def.value();
      def.options?.forEach((choice, i) => {
        const opt = el.querySelectorAll('.sw-opt')[i];
        if (opt !== undefined) opt.classList.toggle('committed', choice.value === value);
      });
    }
    const text = el.querySelector<HTMLElement>('.rv2-text');
    if (text === null) continue;
    if (def.sample !== undefined) {
      let sample = text.querySelector<HTMLElement>('.sw-sample');
      if (sample === null) {
        sample = document.createElement('span');
        sample.className = 'sw-sample';
        text.append(sample);
      }
      if (sample.textContent !== def.sample.text) sample.textContent = def.sample.text;
      sample.style.fontSize = def.sample.sizeCurrent();
    } else if (def.description !== undefined) {
      let desc = text.querySelector<HTMLElement>('.sw-desc');
      if (desc === null) {
        desc = document.createElement('span');
        desc.className = 'sw-desc';
        text.append(desc);
      }
      if (desc.textContent !== def.description) desc.textContent = def.description;
    }
  }
};

const flipWord = (def: SettingDef): void => {
  const cap = cardEl(def.id)?.querySelector<HTMLElement>('.rv2-cap') ?? null;
  if (cap === null) return;
  cap.style.opacity = '0';
  window.setTimeout(() => {
    cap.textContent = wordFor(def);
    cap.style.opacity = '';
  }, 150);
};

const refresh = (): void => {
  if (view === 'river' && riverCategory !== null) {
    river?.setEntries(riverEntries(riverCategory));
    syncRiverCards();
    syncOptionFocus();
  }
  if (view === 'forgotten') {
    if (fSceneOpen) syncForgottenNote();
    else syncForgottenShelf();
  }
  if (view === 'forgotten-artist') syncForgottenRiver();
};

const closeChoice = (): void => {
  if (toggleHoldTimer !== 0) {
    window.clearTimeout(toggleHoldTimer);
    toggleHoldTimer = 0;
  }
  if (openChoiceId === null) return;
  cardEl(openChoiceId)?.classList.remove('open-opts');
  cardEl(openChoiceId)?.querySelectorAll('.sw-opt').forEach((o) => o.classList.remove('focused'));
  openChoiceId = null;
  choiceFocus = 0;
};

// after a commit the On/Off word HOLDS for a beat before the card fades back
// to its title (owner ask 2026-10-08) — flipping again during the hold
// restarts it; anything that opens or closes cancels it
let toggleHoldTimer = 0;
const scheduleToggleClose = (): void => {
  if (toggleHoldTimer !== 0) window.clearTimeout(toggleHoldTimer);
  toggleHoldTimer = window.setTimeout(() => {
    toggleHoldTimer = 0;
    closeChoice();
  }, 1000);
};

const openChoice = (id: string): void => {
  const def = defById(id);
  const card = cardEl(id);
  if (def === null || card === null) return;
  // toggles open too (the two-stage grammar, owner ruling 2026-10-08): the
  // On/Off word rises, the title steps aside, and a second click/Enter on the
  // word itself commits
  if (def.type === 'toggle') {
    closeChoice();
    openChoiceId = id;
    card.classList.add('open-opts');
    return;
  }
  if (def.type !== 'choice') return;
  closeChoice();
  openChoiceId = id;
  const options = def.options ?? [];
  choiceFocus = Math.max(0, options.findIndex((o) => o.value === def.value()));
  card.classList.add('open-opts');
  card.querySelectorAll('.sw-opt').forEach((o, i) => o.classList.toggle('focused', i === choiceFocus));
};

const activateCenter = (): void => {
  if (riverCategory === null) return;
  const def = defsFor()[optionFocus];
  if (def === undefined || def.enabled?.() === false) return;
  if (riverCategory === 'vault') {
    def.activate?.();
    return;
  }
  // every card is two-stage now (owner ruling 2026-10-08): the first
  // click/Enter OPENS — a choice raises its options, a toggle raises its
  // On/Off word — and the second commits (click the word, or Enter again)
  openChoice(def.id);
};

// Pinned option rivers walk a FOCUS (the chapter grammar): arrows move the ring,
// Enter activates the ringed card, a click activates directly.
let optionFocus = 0;

const syncOptionFocus = (): void => {
  if (riverCategory === null) return;
  const focusId = defsFor()[optionFocus]?.id ?? null;
  for (const el of document.querySelectorAll('#settings-river .rv2-card')) {
    el.classList.toggle('focused', el.getAttribute('data-id') === focusId);
  }
};

const restoreForgottenCenter = (): void => {
  const id = libRiver?.centerId() ?? null;
  if (id === null) return;
  const track = libraryStore.getForgotten().find((t) => t.id === id);
  if (track === undefined) return;
  void libraryRestore(track);
};

// In the per-artist world the river holds only that artist's forgotten songs.
const forgottenEntries = (): RiverV2Entry[] =>
  (forgottenArtist !== null ? artistForgottenSongs(forgottenArtist) : libraryStore.getForgotten()).map((t) => ({
    id: t.id,
    title: t.title,
    meta: [t.artist, t.album].filter((x): x is string => x !== null),
    art: t.artFile !== null ? mediaUrl(t.artFile) : null,
    artThumb: t.artFile !== null ? mediaUrl(thumbOf(t.artFile)) : null,
    tone: deriveRowWash(t.palette, t.paletteWeights),
  }));

// The forgotten river speaks the artist-river grammar (owner ruling
// 2026-10-10): full-depth plain ends, no pin, ring gated by size — re-checked
// at every open and feed change, because restores shrink the set while the
// world is open.
const syncLibRiverLayout = (): void => {
  libRiver?.setLayout({
    ring: forgottenEntries().length > 5,
    smallSetPin: false,
    plainEnds: true,
  });
};

const startVaultMove = (): void => {
  if (moveVeil === null) return;
  moveVeil.classList.add('on');
  if (moveCount !== null) moveCount.textContent = 'Preparing…';
  void window.mr.vaultMove().then((result) => {
    if (result.ok) {
      void playlistsStore.remapPrefix(result.oldVault, result.newVault);
    }
    window.setTimeout(() => moveVeil?.classList.remove('on'), 450);
  });
};

const startVaultChoose = (): void => {
  void window.mr.vaultChoose().then((result) => {
    if (moveVeil === null) return;
    if (!result.ok) {
      if (result.reason !== 'canceled') {
        moveVeil.classList.add('on');
        if (moveCount !== null) moveCount.textContent = result.reason ?? 'Could not change';
        window.setTimeout(() => moveVeil?.classList.remove('on'), 1400);
      }
      return;
    }
    moveVeil.classList.add('on');
    if (moveCount !== null) moveCount.textContent = 'Scanning…';
    window.setTimeout(() => moveVeil?.classList.remove('on'), 700);
  });
};

const syncForgottenRiver = (): void => {
  if (libRiver === null) return;
  const entries = forgottenEntries();
  libRiver.setEntries(entries);
  const cards = [...(root?.querySelectorAll<HTMLElement>('#settings-libraries-river .rv2-card') ?? [])];
  for (const entry of entries) {
    const el = cards.find((c) => c.dataset.id === entry.id);
    if (el == null || el.dataset.libWired === '1') continue;
    el.dataset.libWired = '1';
    let cap = el.querySelector<HTMLElement>('.rv2-cap');
    if (cap === null) {
      cap = document.createElement('span');
      cap.className = 'rv2-cap';
      el.append(cap);
    }
    const word = document.createElement('button');
    word.type = 'button';
    word.className = 'rv2-cap-word';
    word.textContent = 'Click to restore';
    word.addEventListener('pointerdown', (e) => e.stopPropagation());
    word.addEventListener('click', (e) => {
      e.stopPropagation();
      const track = libraryStore.getForgotten().find((t) => t.id === (el.dataset.id ?? ''));
      if (track !== undefined) void libraryRestore(track);
    });
    cap.append(word);
  }
  syncForgottenNote();
};

const activateForgottenCenter = (): void => {
  restoreForgottenCenter();
};

const syncForgottenShelf = (): void => {
  if (fShelf === null) return;
  fShelf.setEntries(forgottenArtistEntries());
  syncForgottenNote();
};

// — The forgotten shelf's slide-away (the main shelf's management scene in
// miniature): RESTORE on the left, two-stage DELETE on the right. —
const positionForgottenScene = (): void => {
  if (fSceneId === null || fRestoreEl === null || fDeleteEl === null) return;
  const rect = fShelf?.entryRect(fSceneId);
  if (rect == null) return;
  const cy = rect.top + rect.height / 2;
  const gap = 44;
  fRestoreEl.style.left = `${rect.left - gap - fRestoreEl.offsetWidth}px`;
  fDeleteEl.style.left = `${rect.right + gap}px`;
  fRestoreEl.style.top = `${cy}px`;
  fDeleteEl.style.top = `${cy}px`;
};

const showFSceneWords = (): void => {
  fRestoreEl?.classList.add('on');
  fDeleteEl?.classList.add('on');
};

const hideFSceneWords = (): void => {
  fRestoreEl?.classList.remove('on');
  fDeleteEl?.classList.remove('on');
};

const syncFDeleteLook = (): void => {
  if (fDeleteEl === null) return;
  const armed = fSceneFocus === 'delete' || fDeleteHover;
  fDeleteEl.classList.toggle('armed', armed);
  fDeleteEl.textContent = armed ? 'Confirm?' : 'Delete';
};

const setFSceneFocus = (next: 'restore' | 'delete'): void => {
  fSceneFocus = next;
  fRestoreEl?.classList.toggle('focused', next === 'restore');
  fDeleteEl?.classList.toggle('focused', next === 'delete');
  syncFDeleteLook();
};

const openForgottenScene = (idx: number, id: string, fromMotion = false): void => {
  if (fSceneOpen || view !== 'forgotten') return;
  fSceneOpen = true;
  fSceneId = id;
  fSceneIdx = idx;
  fSceneFocus = 'restore';
  fDeleteHover = false;
  fShelf?.setSelected(id);
  if (fromMotion) fShelf?.beginTransitFromMotion(idx, true);
  else fShelf?.beginTransit(idx, true);
  window.clearTimeout(fSceneRiseTimer);
  fSceneRiseTimer = window.setTimeout(() => {
    fSceneRiseTimer = 0;
    if (!fSceneOpen) return;
    positionForgottenScene();
    showFSceneWords();
  }, 340);
};

const closeForgottenScene = (restore = true): void => {
  if (!fSceneOpen) return;
  fSceneOpen = false;
  const idx = fSceneIdx;
  fSceneId = null;
  fSceneIdx = -1;
  window.clearTimeout(fSceneRiseTimer);
  fSceneRiseTimer = 0;
  hideFSceneWords();
  fRestoreEl?.classList.remove('focused');
  fDeleteEl?.classList.remove('focused', 'armed');
  if (fDeleteEl !== null) fDeleteEl.textContent = 'Delete';
  if (restore && idx >= 0) {
    const entries = forgottenArtistEntries();
    const entry = entries[idx];
    fShelf?.setSelected(entry?.id ?? null);
    fShelf?.returnFromScene(idx, entries, () => {});
  }
};

// The depart choreography for both forgotten verbs (mirror of the main shelf's
// departArtistSquare): the word speaks on the seat, the scene closes, the
// action lands, the shelf returns without the square.
const departForgottenSquare = (
  id: string,
  idx: number,
  word: string,
  action: () => Promise<LibraryResult>,
): void => {
  fDeparting = true;
  hideFSceneWords();
  setFCardDissolved(id, true);
  const rect = fShelf?.entryRect(id);
  if (fDepartEl !== null && rect != null) {
    fDepartEl.textContent = word;
    fDepartEl.style.left = `${rect.left + rect.width / 2}px`;
    fDepartEl.style.top = `${rect.top + rect.height / 2}px`;
    fDepartEl.classList.add('on');
  }
  window.setTimeout(() => {
    fDepartEl?.classList.remove('on');
    closeForgottenScene(false);
    void action().then((result) => {
      if (!result.ok) {
        fDeparting = false;
        setFCardDissolved(id, false);
        closeForgottenScene(); // the held square glides back; the scene can be re-opened
        return;
      }
      const entries = forgottenArtistEntries();
      if (entries.length > 0) {
        // NO setEntries here — the return ceremony diffs the entries itself,
        // so the survivors fade back in and glide home instead of popping
        const target = Math.min(Math.max(idx, 0), entries.length - 1);
        fShelf?.returnFromScene(target, entries, () => {
          fDeparting = false; // the ceremony owns the shelf until it lands
        });
      } else {
        // the last square left: no survivors to animate home, clear the field
        syncForgottenShelf();
        fShelf?.cancelTransit();
        fShelf?.setSelected(null);
        fDeparting = false;
      }
      syncForgottenNote();
    });
  }, 1000);
};

const performForgottenRestore = (): void => {
  if (fSceneId === null) return;
  const name = fSceneId.slice('forgotten-artist:'.length);
  const id = fSceneId;
  departForgottenSquare(id, fSceneIdx, 'Restored', () => libraryRestoreArtist(name));
};

const performForgottenDelete = (): void => {
  if (fSceneId === null) return;
  const name = fSceneId.slice('forgotten-artist:'.length);
  const id = fSceneId;
  departForgottenSquare(id, fSceneIdx, 'Deleted', () => libraryDeleteArtist(name, 'forgotten'));
};

const enterForgotten = (): void => {
  if (root === null || view === 'forgotten' || view === 'forgotten-artist') return;
  view = 'forgotten';
  const token = ++fieldToken;
  const idx = cardIndexFor('forgotten');
  shelf?.beginTransit(idx < 0 ? 0 : idx);
  syncForgottenShelf();
  fShelf?.scrollTo(0);
  fShelf?.setVisible(true);
  const el = document.getElementById('settings-forgotten-shelf');
  if (el !== null) {
    el.classList.add('pre');
    window.setTimeout(() => {
      if (token !== fieldToken) return;
      el.classList.remove('pre');
    }, 140);
  }
  window.setTimeout(() => {
    if (token !== fieldToken) return;
    if (subEl !== null) {
      subEl.textContent = 'Forgotten';
      subEl.classList.add('on');
    }
  }, 140);
};

const exitForgotten = (): void => {
  if (view !== 'forgotten') return;
  const token = ++fieldToken;
  view = 'cards';
  closeForgottenScene(false);
  document.getElementById('settings-forgotten-shelf')?.classList.add('pre');
  subEl?.classList.remove('on');
  shelf?.beginReturn(cardIndexFor('forgotten') < 0 ? 0 : cardIndexFor('forgotten'), () => {});
  window.setTimeout(() => {
    if (token !== fieldToken) return;
    fShelf?.setVisible(false);
    fShelf?.cancelTransit();
  }, 420);
  const def = CARD_DEFS[cardIndexFor('forgotten')];
  if (def !== undefined) setFocus(def.id);
};

const enterForgottenArtist = (name: string): void => {
  if (root === null || view !== 'forgotten') return;
  view = 'forgotten-artist';
  forgottenArtist = name;
  const token = ++fieldToken;
  const idx = forgottenArtistEntries().findIndex((e) => e.name === name);
  fShelf?.beginTransit(idx < 0 ? 0 : idx);
  syncLibRiverLayout();
  syncForgottenRiver();
  libRiver?.scrollTo(0);
  libRiver?.setVisible(true);
  const el = document.getElementById('settings-libraries-river');
  if (el !== null) {
    el.classList.add('pre');
    window.setTimeout(() => {
      if (token !== fieldToken) return;
      el.classList.remove('pre');
    }, 140);
  }
};

const exitForgottenArtist = (): void => {
  if (view !== 'forgotten-artist') return;
  const token = ++fieldToken;
  const name = forgottenArtist;
  view = 'forgotten';
  forgottenArtist = null;
  document.getElementById('settings-libraries-river')?.classList.add('pre');
  syncForgottenShelf();
  const idx = name !== null ? forgottenArtistEntries().findIndex((e) => e.name === name) : -1;
  if (idx >= 0) fShelf?.beginReturn(idx, () => {});
  window.setTimeout(() => {
    if (token !== fieldToken) return;
    libRiver?.setVisible(false);
  }, 420);
  syncForgottenNote();
};

const activateCard = (panel: 'tutorial' | 'motion' | 'lyrics' | 'vault' | 'forgotten'): void => {
  if (panel === 'vault') enterRiver('vault');
  else if (panel === 'forgotten') enterForgotten();
  else if (panel === 'tutorial') replayTour();
  else enterRiver(panel);
};

const enterRiver = (cat: 'motion' | 'lyrics' | 'vault'): void => {
  if (root === null || view === 'river') return;
  view = 'river';
  riverCategory = cat;
  const token = ++fieldToken;
  const idx = cardIndexFor(cat);
  shelf?.beginTransit(idx < 0 ? 0 : idx);
  const entries = riverEntries(cat);
  river?.setEntries(entries);
  optionFocus = Math.round((entries.length - 1) / 2);
  syncOptionFocus();
  syncRiverCards();
  river?.setVisible(true);
  const el = document.getElementById('settings-river');
  if (el !== null) {
    el.classList.add('pre');
    window.setTimeout(() => {
      if (token !== fieldToken) return;
      el.classList.remove('pre');
    }, 140);
  }
  window.setTimeout(() => {
    if (token !== fieldToken) return;
    if (subEl !== null) {
      subEl.textContent = cat === 'motion' ? 'Motion' : cat === 'vault' ? 'Library' : 'Lyrics';
      subEl.classList.add('on');
    }
  }, 140);
};

const exitRiver = (): void => {
  if (view !== 'river' || riverCategory === null) return;
  const cat = riverCategory;
  const token = ++fieldToken;
  closeChoice();
  riverCategory = null;
  view = 'cards';
  document.getElementById('settings-river')?.classList.add('pre');
  subEl?.classList.remove('on');
  const idx = cardIndexFor(cat);
  shelf?.beginReturn(idx < 0 ? 0 : idx, () => {});
  window.setTimeout(() => {
    if (token !== fieldToken) return;
    river?.setVisible(false);
  }, 420);
  const def = CARD_DEFS[idx];
  if (def !== undefined) setFocus(def.id);
};

export const settingsWorld = {
  init(
    cats: SettingsWorldCategories,
    hooks: { onClosed: () => void },
  ): void {
    if (root !== null) return;
    categories = cats;
    onClosed = hooks.onClosed;
    root = document.createElement('div');
    root.id = 'settings-world';
    titleEl = document.createElement('div');
    titleEl.id = 'settings-world-title';
    nameEl = document.createElement('div');
    nameEl.className = 'world-title-name';
    nameEl.textContent = 'Settings';
    subEl = document.createElement('div');
    subEl.className = 'world-title-sub';
    titleEl.append(nameEl, subEl);
    root.append(titleEl);
    shelf = createShelf({ id: 'settings-shelf' });
    shelf.onEntryTap((id) => {
      if (!open || view !== 'cards') return;
      const def = CARD_DEFS.find((d) => d.id === id);
      if (def === undefined) return;
      const idx = cardIndexFor(def.panel);
      if (idx < 0) return;
      if (idx === shelf?.centerIndex()) {
        setFocus(id);
        activateCard(def.panel);
        return;
      }
      setFocus(id);
      shelf?.glideTo(idx);
    });
    shelf.onSettle((index) => {
      if (!open || view !== 'cards') return;
      const def = CARD_DEFS[index];
      if (def !== undefined) setFocus(def.id);
    });
    shelf.mount(region(), window.devicePixelRatio || 1);
    shelf.setEntries(
      CARD_DEFS.map<ShelfEntry>((def) => ({
        id: def.id,
        name: def.label,
        ledger: def.ledger,
        art: null,
        initial: '',
        icon: def.icon,
      })),
    );
    shelf.scrollTo(Math.max(0, cardIndexFor('tutorial')));
    const shelfEl = document.getElementById('settings-shelf');
    if (shelfEl !== null) root.append(shelfEl);
    river = createRiverV2();
    river.setLayout({ ring: false, smallSetPin: true });
    river.mount(region(), window.devicePixelRatio || 1, 'settings-river');
    river.setVisible(false);
    const riverEl = document.getElementById('settings-river');
    if (riverEl !== null) root.append(riverEl);
    river.onEntryActivated((id) => {
      if (view !== 'river' || riverCategory === null) return;
      const idx = defsFor().findIndex((d) => d.id === id);
      if (idx < 0) return;
      // One click activates any card (the chapter grammar); the focus follows.
      optionFocus = idx;
      syncOptionFocus();
      activateCenter();
    });
    river.onHome(() => {
      if (view === 'river' && riverCategory !== null) {
        river?.scrollTo(Math.floor(riverEntries(riverCategory).length / 2));
      }
    });
    libRiver = createRiverV2();
    libRiver.setLayout({ ring: false, smallSetPin: false, plainEnds: true });
    libRiver.mount(region(), window.devicePixelRatio || 1, 'settings-libraries-river');
    forgottenNote = makeForgottenNote();
    libRiver.setVisible(false);
    const libRiverEl = document.getElementById('settings-libraries-river');
    if (libRiverEl !== null) {
      libRiverEl.append(forgottenNote);
      root.append(libRiverEl);
    }
    fShelf = createShelf({ id: 'settings-forgotten-shelf' });
    fShelf.onEntryTap((id) => {
      if (!open || view !== 'forgotten' || fSceneOpen) return;
      const idx = forgottenArtistEntries().findIndex((e) => e.id === id);
      if (idx < 0) return;
      const entry = forgottenArtistEntries()[idx];
      if (entry === undefined) return;
      if (idx === fShelf?.centerIndex()) {
        enterForgottenArtist(entry.name);
        return;
      }
      fShelf?.glideTo(idx);
    });
    fShelf.onEntryContext((id) => {
      if (!open || view !== 'forgotten') return;
      if (fSceneOpen) {
        if (fSceneId === id) closeForgottenScene();
        return;
      }
      const idx = forgottenArtistEntries().findIndex((e) => e.id === id);
      if (idx < 0) return;
      if (idx === fShelf?.centerIndex()) {
        openForgottenScene(idx, id);
        return;
      }
      fPendingManage = id;
      fShelf?.glideTo(idx, 1, 1400, () => {
        if (fPendingManage !== id || fSceneOpen) return;
        fPendingManage = null;
        const entries = forgottenArtistEntries();
        if (entries.findIndex((e) => e.id === id) !== idx) return;
        openForgottenScene(idx, id, true);
      });
    });
    fShelf.onSettle((index) => {
      if (!open || view !== 'forgotten' || fSceneOpen) return;
      const entry = forgottenArtistEntries()[index];
      fShelf?.setSelected(entry?.id ?? null);
    });
    fShelf.mount(region(), window.devicePixelRatio || 1);
    fShelf.setVisible(false);
    fShelfNote = makeForgottenNote();
    const fShelfEl = document.getElementById('settings-forgotten-shelf');
    if (fShelfEl !== null) {
      fShelfEl.append(fShelfNote);
      root.append(fShelfEl);
    }
    fRestoreEl = document.createElement('button');
    fRestoreEl.type = 'button';
    fRestoreEl.className = 'shelf-manage-opt';
    fRestoreEl.textContent = 'Restore';
    fDeleteEl = document.createElement('button');
    fDeleteEl.type = 'button';
    fDeleteEl.className = 'shelf-manage-opt danger';
    fDeleteEl.textContent = 'Delete';
    fRestoreEl.addEventListener('click', () => {
      if (!fSceneOpen) return;
      setFSceneFocus('restore');
      performForgottenRestore();
    });
    fDeleteEl.addEventListener('click', () => {
      if (!fSceneOpen) return;
      setFSceneFocus('delete');
      performForgottenDelete();
    });
    fRestoreEl.addEventListener('mouseenter', () => syncFDeleteLook());
    fDeleteEl.addEventListener('mouseenter', () => {
      fDeleteHover = true;
      syncFDeleteLook();
    });
    fDeleteEl.addEventListener('mouseleave', () => {
      fDeleteHover = false;
      syncFDeleteLook();
    });
    fDepartEl = document.createElement('div');
    fDepartEl.className = 'shelf-depart-word';
    root.append(fRestoreEl, fDeleteEl, fDepartEl);
    moveVeil = document.createElement('div');
    moveVeil.id = 'vault-move-veil';
    const mvTitle = document.createElement('div');
    mvTitle.className = 'vault-move-title';
    mvTitle.textContent = 'Moving your library';
    moveCount = document.createElement('div');
    moveCount.className = 'vault-move-count';
    moveCount.textContent = 'Preparing…';
    moveVeil.append(mvTitle, moveCount);
    root.append(moveVeil);
    window.mr.onVaultMoveProgress(({ done, total }) => {
      if (moveCount !== null && total > 0) moveCount.textContent = `${done}/${total} songs`;
    });
    libRiver.onEntryActivated((id) => {
      if (view !== 'forgotten-artist') return;
      if (id === libRiver?.centerId()) {
        activateForgottenCenter();
        return;
      }
      const idx = forgottenEntries().findIndex((entry) => entry.id === id);
      if (idx >= 0) libRiver?.glideTo(idx);
    });
    libRiver.onHome(() => {
      if (view !== 'forgotten-artist') return;
      libRiver?.scrollTo(0);
    });
    libraryStore.onChange(() => {
      if (view === 'forgotten') {
        if (fSceneOpen || fDeparting) syncForgottenNote();
        else syncForgottenShelf();
      } else if (view === 'forgotten-artist') {
        syncLibRiverLayout();
        syncForgottenRiver();
        syncForgottenNote();
      }
    });
    (window as unknown as Record<string, unknown>).__settingsWorld = {
      ...settingsWorld,
      forgottenView: () => view,
      forgottenArtists: () => forgottenArtistEntries().map((e) => e.name),
      worldArtist: () => forgottenArtist,
      fScene: () => fSceneOpen,
      fSceneFocus: () => fSceneFocus,
      fLeftWord: () => fRestoreEl?.textContent ?? null,
      fDeleteWord: () => fDeleteEl?.textContent ?? null,
      fCenter: () => fShelf?.centerIndex() ?? -1,
      libLayout: () => libRiver?.layoutOptions() ?? null,
      fNote: () => fShelfNote?.classList.contains('on') ?? false,
      fWorldNote: () => forgottenNote?.classList.contains('on') ?? false,
    };
    shelf.setSelected(focusId);
    document.body.append(root);
    appBus.on('summon-activated', () => {
      if (open) settingsWorld.close();
    });
    appBus.on('track-selected', () => {
      if (open) refresh();
    });
    appBus.on('tutorial-restore', () => {
      if (!replayFromSettings) return;
      replayFromSettings = false;
      settingsWorld.open();
    });
    window.addEventListener('keydown', (e) => {
      if (!open || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        if (oracleOpen()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (openChoiceId !== null) closeChoice();
        else if (view === 'forgotten' && fSceneOpen) closeForgottenScene();
        else if (view === 'river') exitRiver();
        else if (view === 'forgotten-artist') exitForgottenArtist();
        else if (view === 'forgotten') exitForgotten();
        else settingsWorld.close();
        return;
      }
      if (view === 'forgotten') {
        // The forgotten shelf walks the cards grammar; its slide-away walks
        // its two rows.
        if (fSceneOpen) {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            setFSceneFocus(fSceneFocus === 'restore' ? 'delete' : 'restore');
            e.preventDefault();
          } else if (e.key === 'Enter') {
            if (fSceneFocus === 'restore') performForgottenRestore();
            else performForgottenDelete();
            e.preventDefault();
          }
          return;
        }
        const n = forgottenArtistEntries().length;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          if (n > 0) {
            const dir = e.key === 'ArrowRight' ? 1 : -1;
            const cur = fShelf?.centerIndex() ?? 0;
            fShelf?.glideTo(Math.max(0, Math.min(n - 1, cur + dir)));
          }
          e.preventDefault();
        } else if (e.key === 'Enter') {
          const entry = forgottenArtistEntries()[fShelf?.centerIndex() ?? -1];
          if (entry !== undefined) enterForgottenArtist(entry.name);
          e.preventDefault();
        }
        return;
      }
      if (view === 'river' || view === 'forgotten-artist') {
        const active = view === 'forgotten-artist' ? libRiver : river;
        if (view === 'river' && openChoiceId !== null) {
          const card = cardEl(openChoiceId);
          const opts = card !== null ? [...card.querySelectorAll('.sw-opt')] : [];
          // an OPEN TOGGLE commits on Enter (the two-stage grammar's second
          // press), then the card returns to its title
          const openDef = defById(openChoiceId);
          if (openDef?.type === 'toggle') {
            if (e.key === 'Enter') {
              openDef.activate?.();
              flipWord(openDef);
              scheduleToggleClose();
            }
            e.preventDefault();
            return;
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            if (opts.length > 0) {
              const dir = e.key === 'ArrowRight' ? 1 : -1;
              choiceFocus = (((choiceFocus + dir) % opts.length) + opts.length) % opts.length;
              opts.forEach((o, i) => o.classList.toggle('focused', i === choiceFocus));
              const def = defById(openChoiceId);
              const opt = def?.options?.[choiceFocus];
              if (def?.sample !== undefined && opt !== undefined) {
                const sample = card?.querySelector<HTMLElement>('.sw-sample');
                if (sample != null) sample.style.fontSize = def.sample.sizeFor(opt.value);
              }
            }
            e.preventDefault();
            return;
          }
          if (e.key === 'Enter') {
            const def = defById(openChoiceId);
            const opt = def?.options?.[choiceFocus];
            if (def !== null && opt !== undefined) {
              def.choose?.(opt.value);
              refresh();
            }
            closeChoice();
            e.preventDefault();
            return;
          }
          return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (view === 'river') {
            // Pinned option rivers never scroll: arrows walk the focus ring.
            const dir: 1 | -1 = e.key === 'ArrowDown' ? 1 : -1;
            const n = riverCategory !== null ? riverEntries(riverCategory).length : 0;
            optionFocus = Math.max(0, Math.min(n - 1, optionFocus + dir));
            syncOptionFocus();
          } else {
            const dir: 1 | -1 = e.key === 'ArrowDown' ? 1 : -1;
            if (e.repeat) active?.stepHold(dir);
            else active?.step(dir);
          }
          e.preventDefault();
          return;
        }
        if (e.key === 'Enter') {
          if (view === 'forgotten-artist') {
            activateForgottenCenter();
          } else {
            activateCenter();
          }
          e.preventDefault();
        }
        return;
      }
      if (view !== 'cards') return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const current = shelf?.centerIndex() ?? 1;
        const next = Math.max(0, Math.min(CARD_DEFS.length - 1, current + dir));
        const def = CARD_DEFS[next];
        if (def !== undefined) {
          setFocus(def.id);
          shelf?.glideTo(next);
        }
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        const def = CARD_DEFS.find((d) => d.id === focusId);
        if (def !== undefined) activateCard(def.panel);
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (!open || (view !== 'river' && view !== 'forgotten-artist')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (view === 'forgotten-artist') libRiver?.stepRelease();
      }
    });
    window.addEventListener('resize', () => {
      shelf?.setRegion(region(), window.devicePixelRatio || 1);
      river?.setRegion(region(), window.devicePixelRatio || 1);
      libRiver?.setRegion(region(), window.devicePixelRatio || 1);
      fShelf?.setRegion(region(), window.devicePixelRatio || 1);
    });
  },

  refresh,

  open(): void {
    if (root === null || open) return;
    open = true;
    root.classList.remove('closing');
    document.body.classList.add('settings-open');
    root.style.display = '';
    seatBetweenInstruments(titleEl ?? root);
    requestAnimationFrame(() => {
      root?.classList.add('on');
      titleEl?.classList.add('on');
    });
    const homeIdx = Math.max(0, cardIndexFor('tutorial'));
    setFocus(CARD_DEFS[homeIdx]?.id ?? focusId);
    shelf?.setVisible(true);
    shelf?.scrollTo(homeIdx);
    shelf?.setSelected(focusId);
  },

  close(): void {
    if (root === null || !open) return;
    open = false;
    ++fieldToken;
    closeChoice();
    const closingView = view;
    if (closingView === 'river') riverCategory = null;
    root.classList.add('closing');
    window.setTimeout(() => {
      root?.classList.remove('closing');
      if (open) return;
      if (closingView === 'river') {
        river?.setVisible(false);
        shelf?.cancelTransit();
      }
      if (closingView === 'forgotten' || closingView === 'forgotten-artist') {
        closeForgottenScene(false);
        fShelf?.setVisible(false);
        fShelf?.cancelTransit();
        libRiver?.setVisible(false);
        forgottenArtist = null;
      }
      view = 'cards';
      if (nameEl !== null) nameEl.textContent = 'Settings';
      root?.classList.remove('on');
      titleEl?.classList.remove('on');
      document.body.classList.remove('settings-open');
      shelf?.setVisible(false);
      onClosed?.();
    }, 320);
  },

  toggle(): void {
    if (open) this.close();
    else this.open();
  },

  isOpen(): boolean {
    return open;
  },
};
