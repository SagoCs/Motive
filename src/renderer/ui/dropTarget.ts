import { libraryStore } from '../core/libraryStore';
import { buildStarfield } from './starfield';

// The whole window is a drop target. Files and folders are copied into the vault
// by the main process; the scan picks them up afterwards. The overlay is the teacher.
let veil: HTMLDivElement | null = null;
let word: HTMLDivElement | null = null;
let count: HTMLDivElement | null = null;
let hideTimer = 0;

const vaultReady = (): boolean => {
  const r = libraryStore.result;
  return r !== null && r.ok && r.roots.length > 0;
};

export function initDropTarget(): void {
  if (veil !== null) return;
  veil = document.createElement('div');
  veil.id = 'drop-veil';
  // the drag sky: the world melts, the sky stays — held still (the hand is
  // working) by the veil's own CSS
  veil.append(buildStarfield({ count: 30, seed: 20261012, exclude: { x: 50, y: 50, rx: 32, ry: 40 } }));
  word = document.createElement('div');
  word.className = 'drop-word';
  word.textContent = 'Drop to add to MOTIVE';
  count = document.createElement('div');
  count.className = 'drop-count';
  veil.append(word, count);
  document.body.append(veil);

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!vaultReady()) return;
    veil?.classList.add('hover');
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => veil?.classList.remove('hover'), 180);
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    veil?.classList.remove('hover');
    window.clearTimeout(hideTimer);
    if (!vaultReady()) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const paths: string[] = [];
    for (const f of files) {
      const p = window.mr.pathForFile(f);
      if (typeof p === 'string' && p.length > 0) paths.push(p);
    }
    if (paths.length === 0) return;
    veil?.classList.add('copying');
    if (count !== null) count.textContent = '';
    void window.mr.vaultIngest(paths).then(() => {
      window.setTimeout(() => veil?.classList.remove('copying'), 400);
    });
  });

  window.mr.onVaultIngestProgress(({ songs, lyrics }) => {
    if (count === null) return;
    const parts: string[] = [];
    if (songs.total > 0) parts.push(`${songs.done}/${songs.total} songs`);
    if (lyrics.total > 0) parts.push(`${lyrics.done}/${lyrics.total} lyrics`);
    count.textContent = parts.length > 0 ? `Copying ${parts.join(' · ')}` : '';
  });
}
