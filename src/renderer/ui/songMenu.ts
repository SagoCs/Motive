import { appBus } from '../core/appBus';
import { libraryDelete, libraryForget, removePlaylistTrack, queueAppend, queueRemoveAt } from '../core/songActions';
import type { IndexedTrack } from '../../shared/types';

const WORD_MS = 900;
const FADE_MS = 240;

let root: HTMLDivElement | null = null;
let leftPanel: HTMLDivElement | null = null;
let rightPanel: HTMLDivElement | null = null;
let open = false;
let track: IndexedTrack | null = null;
let playlistContext: { id: string; index: number } | null = null;
let queueContext: { index: number } | null = null;
let closeTimer = 0;
let fadeTimer = 0;
let wired = false;
let deleteArmed = false;
let afterClose: (() => void) | null = null;

const sm = (cls: string, text?: string): HTMLDivElement => {
  const node = document.createElement('div');
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

const openFiling = (): void => {
  if (track === null) return;
  const song = track;
  closeSongMenu();
  appBus.emit('summon-close', {});
  appBus.emit('file-requested', { track: song });
};

const speakAfterQueueAppend = (): void => {
  if (track === null) return;
  const outcome = queueAppend(track);
  renderWord(outcome === 'already' ? 'Already there' : 'Added', 'left');
};

const renderFork = (): void => {
  if (leftPanel === null || rightPanel === null) return;
  leftPanel.classList.add('sm-center');
  leftPanel.replaceChildren();
  const fork = sm('sm-fork');
  if (playlistContext !== null) {
    const target = playlistContext;
    const removeBtn = sm('sm-fork-btn', 'Remove from playlist');
    removeBtn.addEventListener('click', () => {
      closeSongMenu();
      void removePlaylistTrack(target.id, target.index);
    });
    const queueBtn = sm('sm-fork-btn', 'Add to queue');
    queueBtn.addEventListener('click', () => speakAfterQueueAppend());
    fork.append(removeBtn, queueBtn);
  } else if (queueContext !== null) {
    const target = queueContext;
    const removeBtn = sm('sm-fork-btn', 'Remove from queue');
    removeBtn.addEventListener('click', () => {
      closeSongMenu();
      queueRemoveAt(target.index);
    });
    const playlistBtn = sm('sm-fork-btn', 'Add to playlist');
    playlistBtn.addEventListener('click', () => openFiling());
    fork.append(removeBtn, playlistBtn);
  } else {
    const queueBtn = sm('sm-fork-btn', 'Add to queue');
    queueBtn.addEventListener('click', () => speakAfterQueueAppend());
    const playlistBtn = sm('sm-fork-btn', 'Add to playlist');
    playlistBtn.addEventListener('click', () => openFiling());
    fork.append(queueBtn, playlistBtn);
  }
  leftPanel.append(fork);

  rightPanel.classList.add('sm-center');
  rightPanel.replaceChildren();
  const hardFork = sm('sm-fork');
  const forgetBtn = sm('sm-fork-btn', 'Remove from library');
  forgetBtn.addEventListener('click', () => {
    if (track === null) return;
    const t = track;
    renderWord('Forgotten.', 'right');
    afterClose = () => {
      void libraryForget(t);
    };
  });
  const deleteBtn = sm('sm-fork-btn', 'Move to recycle bin');
  deleteBtn.addEventListener('click', () => {
    if (track === null) return;
    const t = track;
    if (!deleteArmed) {
      deleteArmed = true;
      deleteBtn.textContent = 'Confirm?';
      deleteBtn.classList.add('sm-armed');
      return;
    }
    renderWord('Deleted.', 'right');
    afterClose = () => {
      void libraryDelete(t);
    };
  });
  hardFork.append(forgetBtn, deleteBtn);
  rightPanel.append(hardFork);
};

const renderWord = (word: string, panel: 'left' | 'right' = 'left'): void => {
  const target = panel === 'right' ? rightPanel : leftPanel;
  if (target === null) return;
  target.classList.add('sm-center');
  target.replaceChildren();
  target.append(sm('sm-word', word));
  window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(() => {
    closeSongMenu();
  }, WORD_MS);
};

const ensureWired = (): void => {
  if (wired) return;
  wired = true;

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!open) return;
      if (root !== null && root.contains(e.target as Node)) return;
      if (e.button === 2 && root !== null && root.parentElement !== null && root.parentElement.contains(e.target as Node)) return;
      closeSongMenu();
    },
    true,
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (!open) return;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeSongMenu();
    },
    true,
  );

  window.addEventListener(
    'wheel',
    (e) => {
      if (!open) return;
      if (root !== null && root.contains(e.target as Node)) {
        e.stopPropagation();
        return;
      }
      closeSongMenu();
    },
    { capture: true, passive: true },
  );
};

export function openSongMenu(opts: {
  track?: IndexedTrack | null;
  host: HTMLElement;
  playlist?: { id: string; index: number };
  queue?: { index: number };
}): void {
  ensureWired();
  window.clearTimeout(closeTimer);
  window.clearTimeout(fadeTimer);
  if (open && root !== null && root.parentElement === opts.host) {
    closeSongMenu();
    return;
  }
  track = opts.track ?? null;
  playlistContext = opts.playlist ?? null;
  queueContext = opts.queue ?? null;
  deleteArmed = false;
  afterClose = null;

  if (root === null) {
    root = document.createElement('div');
    root.className = 'song-menu';
    root.addEventListener('pointerdown', (e) => e.stopPropagation());
    root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    leftPanel = sm('sm-panel sm-panel-left sm-center');
    rightPanel = sm('sm-panel sm-panel-right sm-center');
    root.append(leftPanel, rightPanel);
  }
  root.classList.remove('closing');
  opts.host.append(root);

  open = true;
  renderFork();
  requestAnimationFrame(() => root?.classList.add('on'));
  appBus.emit('song-menu-opened', { row: null });
}

export function closeSongMenu(): void {
  window.clearTimeout(closeTimer);
  const wasOpen = open;
  if (!open && root === null) return;
  open = false;
  if (wasOpen) appBus.emit('song-menu-closed', {});
  const act = afterClose;
  afterClose = null;
  const node = root;
  if (node === null) return;
  node.classList.remove('on');
  node.classList.add('closing');
  fadeTimer = window.setTimeout(() => {
    node.remove();
    node.classList.remove('closing');
  }, FADE_MS);
  if (act !== null) act();
}

export function isSongMenuOpen(): boolean {
  return open;
}
