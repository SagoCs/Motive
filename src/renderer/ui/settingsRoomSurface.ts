import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { primaryOf } from '../core/searchIndex';
import { libraryDelete, libraryDeleteArtist, libraryRestore, libraryRestoreArtist } from '../core/songActions';
import {
  ICON_HOVER_PROMPTS,
  ICON_LIBRARY,
  ICON_MOTION,
  ICON_RESTORE,
  ICON_SETTINGS,
  ICON_SHORTCUTS,
  ICON_SHORTCUT_PLAY_PAUSE,
  ICON_SHORTCUT_RETURN,
  ICON_SHORTCUT_SCRUB,
  ICON_SHORTCUT_SEARCH,
  ICON_SHORTCUT_SKIP,
  ICON_SHORTCUT_VOLUME,
} from './icons';
import { createRoomBody, type RoomBody, type RoomView, type TrackAppearance } from './roomBody';
import { shelfSurface } from './shelfSurface';
import type { IndexedTrack } from '../../shared/types';

export interface SettingDef {
  id: string;
  label: string;
  description: string;
  type: 'toggle' | 'action' | 'choice';
  value: () => string;
  activate: () => void;
  setValue?: (next: boolean) => void;
}

export interface SettingsWorldCategories {
  motion: SettingDef[];
}

type SettingsSection = 'home' | 'vault' | 'hidden' | 'motion' | 'shortcuts';

const PREFIX_HOME = 'settings-home:';
const PREFIX_VAULT_ADD = 'settings-vault-add';
const PREFIX_VAULT = 'settings-vault:';
const PREFIX_HIDDEN_ARTIST = 'settings-hidden-artist:';
const PREFIX_HIDDEN_SONG = 'settings-hidden-song:';
const PREFIX_MOTION = 'settings-motion:';
const PREFIX_SHORTCUT = 'settings-shortcut:';

interface ShortcutItem {
  id: string;
  title: string;
  description: string;
  keys: string;
}

const SHORTCUT_ITEMS: readonly ShortcutItem[] = [
  { id: 'play-pause', title: 'Play or pause', description: 'Toggle playback.', keys: 'Space' },
  { id: 'prev-next', title: 'Previous or next', description: 'Switch songs.', keys: 'Ctrl + Left / Right' },
  { id: 'scrub', title: 'Scrub 5 seconds', description: 'Seek backward or forward.', keys: 'Ctrl + Shift + Left / Right' },
  { id: 'volume', title: 'Volume', description: 'Adjust loudness.', keys: 'Ctrl + Up / Down' },
  { id: 'summon', title: 'Enter SUMMON', description: 'Start typing on the shelf to search.', keys: 'Type' },
  { id: 'return', title: 'Return', description: 'Go back or close.', keys: 'Esc' },
];

let body: RoomBody | null = null;
let categories: SettingsWorldCategories = { motion: [] };
let onClosed: (() => void) | null = null;
let section: SettingsSection = 'home';

const hiddenTrackMap = new Map<string, IndexedTrack>();
const hiddenArtistRepMap = new Map<string, { name: string; count: number; rep: IndexedTrack | undefined }>();
const vaultDirMap = new Map<string, { dir: string; asleep: boolean; scanning?: boolean }>();
const pendingVaultDirs = new Map<string, { dir: string; done: number; total: number }>();
let vaultProgressTimer = 0;
let vaultProgressWired = false;
const motionDefMap = new Map<string, SettingDef>();
const shortcutItemMap = new Map<string, ShortcutItem>();

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const isUnderRoot = (path: string, rootDir: string): boolean => {
  const p = path.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '');
  const r = `${rootDir.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')}\\`;
  return p.startsWith(r);
};

const activeTone = (): { palette: readonly string[] | null; weights: readonly number[] | undefined } => {
  if (libraryStore.getTrackList().length === 0) return { palette: null, weights: undefined };
  const track = player.currentTrack;
  if (track !== null && track.palette !== null && track.palette !== undefined && track.palette.length > 0) {
    return { palette: track.palette, weights: track.paletteWeights };
  }
  return { palette: null, weights: undefined };
};

const makeRowTrack = (id: string, title: string, subtitle: string, extra?: Partial<IndexedTrack>): IndexedTrack => ({
  id,
  absPath: id,
  relPath: id,
  fileName: title,
  ext: '',
  sizeBytes: 0,
  mtimeMs: 0,
  title,
  artist: subtitle,
  albumArtist: null,
  album: null,
  trackNo: null,
  discNo: null,
  year: null,
  bpm: null,
  durationSec: null,
  artFile: null,
  palette: null,
  paletteWeights: undefined,
  ...extra,
});

const buildHomeTracks = (): IndexedTrack[] => [
  makeRowTrack(`${PREFIX_HOME}vault`, 'Vault', 'Where Motive scans for songs.'),
  makeRowTrack(`${PREFIX_HOME}hidden`, 'Hidden Songs', 'Restore or permanently delete hidden songs.'),
  makeRowTrack(`${PREFIX_HOME}motion`, 'Motion and Effects', 'Change the way MOTIVE looks.'),
  makeRowTrack(`${PREFIX_HOME}shortcuts`, 'Shortcuts', 'Keyboard controls across Motive.'),
];

const buildVaultTracks = (): IndexedTrack[] => {
  vaultDirMap.clear();
  const tracks: IndexedTrack[] = [
    makeRowTrack(PREFIX_VAULT_ADD, 'Add folder', 'Choose a music folder to scan.'),
  ];
  const result = libraryStore.result;
  const roots = result !== null && result.ok ? result.roots : [];
  const unreachable = libraryStore.getUnreachableRoots();
  const libTracks = libraryStore.getTrackList();
  const normDir = (d: string): string => d.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '');
  const seenDirs = new Set<string>();
  for (const dir of roots) {
    const key = normDir(dir);
    seenDirs.add(key);
    const pending = pendingVaultDirs.get(key);
    const asleep = unreachable.some((r) => normDir(r) === key);
    let count = 0;
    for (const t of libTracks) {
      if (isUnderRoot(t.absPath, dir)) count += 1;
    }
    const id = `${PREFIX_VAULT}${dir}`;
    vaultDirMap.set(id, { dir, asleep, scanning: pending !== undefined });
    const sub =
      pending !== undefined
        ? pending.total > 0
          ? `${pending.done} / ${pending.total} songs loaded`
          : 'Scanning…'
        : asleep
          ? 'unreachable'
          : plural(count, 'song');
    tracks.push(makeRowTrack(id, dir, sub));
  }
  for (const [key, pending] of pendingVaultDirs) {
    if (seenDirs.has(key)) continue;
    const id = `${PREFIX_VAULT}${pending.dir}`;
    vaultDirMap.set(id, { dir: pending.dir, asleep: false, scanning: true });
    const sub = pending.total > 0 ? `${pending.done} / ${pending.total} songs loaded` : 'Scanning…';
    tracks.push(makeRowTrack(id, pending.dir, sub));
  }
  return tracks;
};

const buildHiddenViews = (): { artists: IndexedTrack[]; songs: IndexedTrack[] } => {
  hiddenTrackMap.clear();
  hiddenArtistRepMap.clear();
  const forgotten = libraryStore.getForgotten();
  if (forgotten.length === 0) return { artists: [], songs: [] };

  const byArtist = new Map<string, IndexedTrack[]>();
  for (const t of forgotten) {
    const key = primaryOf(t) || 'Unknown Artist';
    let arr = byArtist.get(key);
    if (arr === undefined) {
      arr = [];
      byArtist.set(key, arr);
    }
    arr.push(t);
  }
  const artistNames = Array.from(byArtist.keys()).sort((a, b) => a.localeCompare(b));
  const artists: IndexedTrack[] = artistNames.map((name) => {
    const list = byArtist.get(name)!;
    const rep = list.find((t) => t.artFile !== null) ?? list[0];
    const id = `${PREFIX_HIDDEN_ARTIST}${name}`;
    hiddenArtistRepMap.set(id, { name, count: list.length, rep });
    return makeRowTrack(id, name, plural(list.length, 'hidden song'));
  });

  const sortedSongs = [...forgotten].sort((a, b) => a.title.localeCompare(b.title));
  const songs: IndexedTrack[] = sortedSongs.map((t) => {
    const id = `${PREFIX_HIDDEN_SONG}${t.id}`;
    hiddenTrackMap.set(id, t);
    const artist = primaryOf(t) || 'Unknown Artist';
    return makeRowTrack(id, t.title, artist);
  });

  return { artists, songs };
};

const buildMotionTracks = (): IndexedTrack[] => {
  motionDefMap.clear();
  return categories.motion.map((def) => {
    const id = `${PREFIX_MOTION}${def.id}`;
    motionDefMap.set(id, def);
    return makeRowTrack(id, def.label, def.description);
  });
};

const buildShortcutTracks = (): IndexedTrack[] => {
  shortcutItemMap.clear();
  return SHORTCUT_ITEMS.map((item) => {
    const id = `${PREFIX_SHORTCUT}${item.id}`;
    shortcutItemMap.set(id, item);
    return makeRowTrack(id, item.title, item.description);
  });
};

const buildViews = (): RoomView[] => {
  if (section === 'home') {
    return [{ key: 'home', label: '', tracks: buildHomeTracks() }];
  }
  if (section === 'vault') {
    return [{ key: 'vault', label: 'VAULT', tracks: buildVaultTracks() }];
  }
  if (section === 'hidden') {
    const { artists, songs } = buildHiddenViews();
    return [
      { key: 'songs', label: 'HIDDEN SONGS', tracks: songs },
      { key: 'artists', label: 'HIDDEN ARTISTS', tracks: artists },
    ];
  }
  if (section === 'shortcuts') {
    return [{ key: 'shortcuts', label: 'SHORTCUTS', tracks: buildShortcutTracks() }];
  }
  return [{ key: 'motion', label: 'MOTION AND EFFECTS', tracks: buildMotionTracks() }];
};

type SettingsSymbol =
  | 'settings'
  | 'vault'
  | 'hidden'
  | 'motion'
  | 'shortcuts'
  | 'play-pause'
  | 'prev-next'
  | 'scrub'
  | 'volume'
  | 'summon'
  | 'return'
  | 'prompts'
  | 'frown';

const symbolAppearance = (sym: SettingsSymbol, caption: string): TrackAppearance => {
  const { palette, weights } = activeTone();
  if (sym === 'frown') {
    return {
      albumLabel: caption,
      artUrl: null,
      initial: '',
      palette,
      weights,
      sig: `sym:frown|${caption}|${palette?.join(',') ?? ''}`,
      frown: true,
    };
  }
  const symbolHtml =
    sym === 'vault'
      ? ICON_LIBRARY
      : sym === 'hidden'
        ? ICON_RESTORE
        : sym === 'motion'
          ? ICON_MOTION
          : sym === 'shortcuts'
            ? ICON_SHORTCUTS
            : sym === 'play-pause'
              ? ICON_SHORTCUT_PLAY_PAUSE
              : sym === 'prev-next'
                ? ICON_SHORTCUT_SKIP
                : sym === 'scrub'
                  ? ICON_SHORTCUT_SCRUB
                  : sym === 'volume'
                  ? ICON_SHORTCUT_VOLUME
                  : sym === 'summon'
                    ? ICON_SHORTCUT_SEARCH
                    : sym === 'return'
                      ? ICON_SHORTCUT_RETURN
                      : sym === 'prompts'
                        ? ICON_HOVER_PROMPTS
                        : ICON_SETTINGS;
  return {
    albumLabel: caption,
    artUrl: null,
    initial: '',
    palette,
    weights,
    sig: `sym:${sym}|${caption}|${palette?.join(',') ?? ''}`,
    symbolHtml,
  };
};

const shortcutSymFor = (id: string): SettingsSymbol => {
  if (id === 'play-pause') return 'play-pause';
  if (id === 'prev-next') return 'prev-next';
  if (id === 'scrub') return 'scrub';
  if (id === 'volume') return 'volume';
  if (id === 'summon') return 'summon';
  if (id === 'return') return 'return';
  return 'shortcuts';
};

const motionSymFor = (defId: string): 'motion' | 'prompts' => {
  if (defId === 'set-hover-prompts') return 'prompts';
  return 'motion';
};

const vaultCaption = (): string => {
  const rootsCount = libraryStore.result?.ok ? libraryStore.result.roots.length : 0;
  const asleepCount = libraryStore.getUnreachableRoots().length;
  if (asleepCount > 0) return `${plural(rootsCount, 'folder')} · ${asleepCount} unreachable`;
  return plural(rootsCount, 'folder');
};

const defaultAppearance = (): TrackAppearance => {
  const libCount = libraryStore.getTrackList().length;
  const hiddenCount = libraryStore.getForgotten().length;
  if (section === 'vault') return symbolAppearance('vault', vaultCaption());
  if (section === 'hidden') {
    if (hiddenCount === 0) return symbolAppearance('frown', '');
    return symbolAppearance('hidden', plural(hiddenCount, 'hidden song'));
  }
  if (section === 'motion') {
    const active = categories.motion.filter((d) => d.value() === 'on').length;
    return symbolAppearance('motion', `${active} of ${categories.motion.length} active`);
  }
  if (section === 'shortcuts') {
    return symbolAppearance('shortcuts', plural(SHORTCUT_ITEMS.length, 'shortcut'));
  }
  return symbolAppearance('settings', plural(libCount, 'song'));
};

const trackAppearanceFor = (track: IndexedTrack, caption: string): TrackAppearance => {
  const artUrl = track.artFile !== null ? mediaUrl(track.artFile) : null;
  const palette = track.palette !== null && track.palette !== undefined && track.palette.length > 0 ? track.palette : null;
  const weights = track.paletteWeights;
  const initial = (primaryOf(track) || track.title || '?').charAt(0).toUpperCase();
  return {
    albumLabel: caption,
    artUrl,
    initial,
    palette,
    weights,
    sig: `track:${track.id}|${artUrl ?? initial}|${caption}`,
  };
};

const appearanceFor = (track: IndexedTrack | undefined): TrackAppearance | undefined => {
  if (track === undefined) return defaultAppearance();
  if (track.id === `${PREFIX_HOME}vault`) {
    return symbolAppearance('vault', vaultCaption());
  }
  if (track.id === `${PREFIX_HOME}hidden`) {
    const hiddenCount = libraryStore.getForgotten().length;
    return hiddenCount === 0
      ? symbolAppearance('frown', 'No songs hidden')
      : symbolAppearance('hidden', plural(hiddenCount, 'hidden song'));
  }
  if (track.id === `${PREFIX_HOME}motion`) {
    const active = categories.motion.filter((d) => d.value() === 'on').length;
    return symbolAppearance('motion', `${active} of ${categories.motion.length} active`);
  }
  if (track.id === `${PREFIX_HOME}shortcuts`) {
    return symbolAppearance('shortcuts', plural(SHORTCUT_ITEMS.length, 'shortcut'));
  }
  if (track.id.startsWith(PREFIX_SHORTCUT)) {
    const item = shortcutItemMap.get(track.id);
    if (item !== undefined) {
      return symbolAppearance(shortcutSymFor(item.id), item.keys);
    }
  }
  if (track.id.startsWith(PREFIX_MOTION)) {
    const def = motionDefMap.get(track.id);
    if (def !== undefined) {
      return symbolAppearance(motionSymFor(def.id), def.value() === 'on' ? 'Currently On' : 'Currently Off');
    }
  }
  if (track.id.startsWith(PREFIX_HIDDEN_ARTIST)) {
    const info = hiddenArtistRepMap.get(track.id);
    if (info?.rep !== undefined) {
      return trackAppearanceFor(info.rep, plural(info.count, 'hidden song'));
    }
    return defaultAppearance();
  }
  if (track.id.startsWith(PREFIX_HIDDEN_SONG)) {
    const real = hiddenTrackMap.get(track.id);
    if (real !== undefined) {
      return trackAppearanceFor(real, real.album || primaryOf(real) || 'Hidden song');
    }
    return defaultAppearance();
  }
  return defaultAppearance();
};

const syncSectionChrome = (): void => {
  if (body === null) return;
  body.setLevel2(section !== 'home');
  body.setSingleHeading(section === 'home');
  const showDots = section === 'hidden' && libraryStore.getForgotten().length > 0;
  body.setDotsHidden(!showDots);
  body.setEmptyText('No songs hidden');
};

const enterSection = (next: SettingsSection): void => {
  if (body === null || section === next) return;
  section = next;
  syncSectionChrome();
  const nextViews = buildViews();
  body.setViews(nextViews);
  body.forceView(nextViews[0]!.key, 0);
  body.updateHeading();
};

const ensureBody = (): void => {
  if (body !== null) return;
  body = createRoomBody({
    rootId: 'settings-room',
    rootExtraClass: 'settings-room',
    dotsId: 'settings-mode-dots',
    bodyOpenClass: 'settings-open',
    hideListNav: true,
    views: buildViews,
    initialViewKey: () => 'home',
    viewLandingIndex: () => 0,
    headingLeft: () => 'SETTINGS',
    fallbackAppearance: defaultAppearance,
    appearanceFor,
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
      return null;
    },
    homeViewKey: () => 'home',
    emitOpened: () => {
      appBus.emit('settings-visibility', { open: true });
    },
    emitClosing: () => {
      appBus.emit('settings-closing', {});
    },
    emitClosed: () => {
      section = 'home';
      appBus.emit('settings-visibility', { open: false });
      onClosed?.();
    },
    onLibraryChange: () => {
      const res = libraryStore.result;
      if (pendingVaultDirs.size > 0) {
        if (res === null || !res.ok) {
          pendingVaultDirs.clear();
        } else {
          const loaded = new Set(res.roots.map((r) => r.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')));
          for (const key of [...pendingVaultDirs.keys()]) {
            if (loaded.has(key)) pendingVaultDirs.delete(key);
          }
        }
      }
      if (!body?.isOpen()) return null;
      syncSectionChrome();
      body.setViews(buildViews());
      return 'refresh';
    },
    hideActions: true,
    hideDots: true,
    showArtistSubtitle: true,
    allowEmpty: true,
    emptyTitle: 'No songs hidden',
    emptySub: '',
    suppressPlayingHighlight: true,
    noDblClick: true,
    hasRowMenu: (track) =>
      track.id.startsWith(PREFIX_HIDDEN_ARTIST) ||
      track.id.startsWith(PREFIX_HIDDEN_SONG) ||
      track.id.startsWith(PREFIX_MOTION),
    rowAction: (track) => {
      if (track.id.startsWith(PREFIX_VAULT)) {
        const info = vaultDirMap.get(track.id);
        if (info === undefined || info.scanning === true) return null;
        return {
          kind: 'remove',
          label: 'Remove folder',
          onClick: () => {
            void window.mr.archivesRemove(info.dir);
          },
        };
      }
      if (track.id.startsWith(PREFIX_MOTION)) {
        const def = motionDefMap.get(track.id);
        if (def === undefined) return null;
        return { kind: 'badge', label: def.value() === 'on' ? 'On' : 'Off' };
      }
      if (track.id.startsWith(PREFIX_SHORTCUT)) {
        const item = shortcutItemMap.get(track.id);
        if (item === undefined) return null;
        return { kind: 'badge', label: item.keys };
      }
      return null;
    },
    rowProgress: (track) => {
      if (!track.id.startsWith(PREFIX_VAULT)) return null;
      const info = vaultDirMap.get(track.id);
      if (info === undefined || info.scanning !== true) return null;
      const key = info.dir.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '');
      const pending = pendingVaultDirs.get(key);
      if (pending === undefined) return null;
      return pending.total > 0 ? pending.done / pending.total : 0;
    },
    onRowActivate: (track, _row, _idx, helpers) => {
      if (track.id === `${PREFIX_HOME}vault`) {
        enterSection('vault');
        return;
      }
      if (track.id === `${PREFIX_HOME}hidden`) {
        enterSection('hidden');
        return;
      }
      if (track.id === `${PREFIX_HOME}motion`) {
        enterSection('motion');
        return;
      }
      if (track.id === `${PREFIX_HOME}shortcuts`) {
        enterSection('shortcuts');
        return;
      }
      if (track.id === PREFIX_VAULT_ADD) {
        void window.mr.archivesAdd().then((res) => {
          if (!res.ok || res.added.length === 0) return;
          for (const dir of res.added) {
            const key = dir.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '');
            pendingVaultDirs.set(key, { dir, done: 0, total: 0 });
          }
          appBus.emit('vault-add-scan', { dirs: res.added });
          if (body?.isOpen() && section === 'vault') {
            body.setViews(buildViews());
            body.refreshKeepingId();
          }
        });
        return;
      }
      if (track.id.startsWith(PREFIX_VAULT)) {
        const info = vaultDirMap.get(track.id);
        if (info?.asleep === true) void window.mr.rescanLibrary();
        return;
      }
      if (track.id.startsWith(PREFIX_MOTION) || track.id.startsWith(PREFIX_SHORTCUT)) {
        return;
      }
      helpers.openMenu();
    },
    customMenu: (track, _rowIndex, { mkOpt, mkDot, closeMenu, flashWord }) => {

      if (track.id.startsWith(PREFIX_HIDDEN_ARTIST)) {
        const info = hiddenArtistRepMap.get(track.id);
        if (info === undefined) return null;
        let armed = false;
        return [
          mkOpt('Restore', () => {
            flashWord('Restored', () => {
              void libraryRestoreArtist(info.name);
            });
          }),
          mkDot(),
          mkOpt(
            'Delete',
            (btn) => {
              if (!armed) {
                armed = true;
                btn.textContent = 'Confirm?';
                btn.classList.add('armed');
                return;
              }
              flashWord(
                'Deleted',
                () => {
                  void libraryDeleteArtist(info.name, 'forgotten');
                },
                { danger: true },
              );
            },
            'ar-inline-danger',
          ),
          mkDot(),
          mkOpt('Close', () => closeMenu(), 'ar-inline-close'),
        ];
      }

      if (track.id.startsWith(PREFIX_HIDDEN_SONG)) {
        const real = hiddenTrackMap.get(track.id);
        if (real === undefined) return null;
        let armed = false;
        return [
          mkOpt('Restore', () => {
            flashWord('Restored', () => {
              void libraryRestore(real);
            });
          }),
          mkDot(),
          mkOpt(
            'Delete',
            (btn) => {
              if (!armed) {
                armed = true;
                btn.textContent = 'Confirm?';
                btn.classList.add('armed');
                return;
              }
              flashWord(
                'Deleted',
                () => {
                  void libraryDelete(real);
                },
                { danger: true },
              );
            },
            'ar-inline-danger',
          ),
          mkDot(),
          mkOpt('Close', () => closeMenu(), 'ar-inline-close'),
        ];
      }

      if (track.id.startsWith(PREFIX_MOTION)) {
        const def = motionDefMap.get(track.id);
        if (def === undefined) return null;
        const currentlyOn = def.value() === 'on';
        const setTo = (wantOn: boolean): void => {
          if ((def.value() === 'on') !== wantOn) def.activate();
          closeMenu();
        };
        return [
          mkOpt('On', () => setTo(true), currentlyOn ? 'ar-inline-lit' : 'ar-inline-dim'),
          mkDot(),
          mkOpt('Off', () => setTo(false), !currentlyOn ? 'ar-inline-lit' : 'ar-inline-dim'),
          mkDot(),
          mkOpt('Close', () => closeMenu(), 'ar-inline-close'),
        ];
      }

      return null;
    },
  });

  if (!vaultProgressWired) {
    vaultProgressWired = true;
    const clearFinishedPending = (): void => {
      if (pendingVaultDirs.size === 0) return;
      const res = libraryStore.result;
      if (res === null || !res.ok) {
        pendingVaultDirs.clear();
        return;
      }
      const loaded = new Set(res.roots.map((r) => r.toLowerCase().replace(/\/+/g, '\\').replace(/\\+$/, '')));
      for (const key of [...pendingVaultDirs.keys()]) {
        if (loaded.has(key)) pendingVaultDirs.delete(key);
      }
    };
    libraryStore.onChange(clearFinishedPending);
    window.mr.onLibraryProgress(({ done, total }) => {
      if (pendingVaultDirs.size === 0) return;
      for (const entry of pendingVaultDirs.values()) {
        entry.done = done;
        entry.total = total;
      }
      if (!body?.isOpen() || section !== 'vault') return;
      if (vaultProgressTimer !== 0) return;
      vaultProgressTimer = window.setTimeout(() => {
        vaultProgressTimer = 0;
        if (!body?.isOpen() || section !== 'vault') return;
        body.setViews(buildViews());
        body.refreshKeepingId();
      }, 80);
    });
  }
};

export const settingsWorld = {
  init(cats: SettingsWorldCategories, hooks?: { onClosed?: () => void }): void {
    categories = cats;
    onClosed = hooks?.onClosed ?? null;
    ensureBody();
  },

  isOpen(): boolean {
    return body?.isOpen() ?? false;
  },

  open(): void {
    ensureBody();
    if (body === null || body.isOpen()) return;
    section = 'home';
    const views = buildViews();
    const ok = body.show({
      views,
      viewKey: 'home',
      startIdx: 0,
    });
    if (ok) {
      syncSectionChrome();
      body.updateHeading();
    }
  },

  close(): void {
    body?.close();
  },

  toggle(): void {
    if (body?.isOpen() === true) settingsWorld.close();
    else settingsWorld.open();
  },

  back(): boolean {
    if (body === null || !body.isOpen()) return false;
    if (section !== 'home') {
      enterSection('home');
      return true;
    }
    return body.close();
  },

  arrowStep(dir: 1 | -1, repeat?: boolean): void {
    body?.arrowStep(dir, repeat);
  },

  arrowRelease(): void {
    body?.arrowRelease();
  },

  stepView(dir: 1 | -1): void {
    if (section !== 'hidden' || libraryStore.getForgotten().length === 0) return;
    body?.stepView(dir);
  },

  activateCenter(): void {
    body?.activateCenter();
  },

  refresh(): void {
    if (body === null || !body.isOpen()) return;
    syncSectionChrome();
    body.setViews(buildViews());
    body.rerenderCentered();
  },

  probe: () => body?.probe ?? null,
};
