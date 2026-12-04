import { el } from '../core/dom';
import { parseLrc, activeLineIndex, type ParsedLrc } from '../core/lrc';
import { player } from '../core/player';
import type { IndexedTrack } from '../../shared/types';

export type LyricsState = 'idle' | 'loading' | 'none' | 'synced' | 'plain';

let stageSheet: string | null = null;

export function stageSetLyricSheet(text: string | null): void {
  stageSheet = text;
}

export interface LyricsHandle {
  setTrack(track: IndexedTrack | null): void;
  moveSelection(dir: 1 | -1): boolean;
  seekSelection(): boolean;
  syncNow(): void;
}

export interface LyricsOptions {
  pannable?: boolean;
  anchor?: number;
  parkMs?: number;
}

const RESUME_GLIDE_MS_DEFAULT = 2500;

export function createLyrics(
  container: HTMLElement,
  onResolved?: (state: LyricsState) => void,
  onActiveLine?: (text: string | null, upcoming: boolean) => void,
  opts: LyricsOptions = {},
): LyricsHandle {
  const pannable = opts.pannable === true;
  const anchorRatio = opts.anchor ?? 0.42;
  const parkMs = opts.parkMs ?? RESUME_GLIDE_MS_DEFAULT;

  container.classList.add('lyrics');
  const status = el('div', 'lyric-status mono dim');
  const viewport = el('div', 'lyric-viewport');
  const strip = el('div', 'lyric-strip');
  viewport.append(strip);
  container.append(status, viewport);

  let trackKey: string | null = null;
  let resolved: LyricsState = 'idle';
  let parsed: ParsedLrc | null = null;
  let lineEls: HTMLElement[] = [];
  let activeIdx = -2;

  let curY = 0;
  let parked = false;
  let resumeTimer = 0;
  let snapHold = 0;
  let selectedIdx: number | null = null;

  function clearSelection(): void {
    if (selectedIdx === null) return;
    const prev = lineEls[selectedIdx];
    if (prev !== undefined) prev.classList.remove('selected');
    selectedIdx = null;
  }

  function moveSelection(dir: 1 | -1): boolean {
    if (parsed === null || !parsed.synced || lineEls.length === 0) return false;
    const base = selectedIdx ?? (activeIdx >= 0 ? activeIdx : 0);
    const next = Math.min(lineEls.length - 1, Math.max(0, base + dir));
    clearSelection();
    selectedIdx = next;
    const node = lineEls[selectedIdx];
    if (node !== undefined) node.classList.add('selected');
    if (!parked) {
      parked = true;
      container.classList.add('panning');
    }
    window.clearTimeout(resumeTimer);
    centerOn(selectedIdx);
    return true;
  }

  function seekSelection(): boolean {
    if (selectedIdx === null) return false;
    const line = parsed?.lines[selectedIdx];
    if (line === undefined) return false;
    clearSelection();
    if (pannable && parked) hardSnap();
    player.seek(line.timeMs / 1000);
    return true;
  }

  function setStatus(text: string): void {
    status.textContent = text;
    status.hidden = text === '';
  }

  function stopParkTimers(): void {
    parked = false;
    window.clearTimeout(resumeTimer);
    window.clearTimeout(snapHold);
    container.classList.remove('panning');
  }

  function reset(statusText: string): void {
    parsed = null;
    lineEls = [];
    activeIdx = -2;
    selectedIdx = null;
    curY = 0;
    stopParkTimers();
    strip.replaceChildren();
    strip.style.transform = 'translate3d(0,0,0)';
    setStatus(statusText);
    onActiveLine?.(null, false);
  }

  function renderSynced(data: ParsedLrc): void {
    parsed = data;
    strip.replaceChildren();
    const frag = document.createDocumentFragment();
    for (const line of data.lines) {
      const node = el('div', 'lyric-line');
      node.textContent = line.text;
      node.addEventListener('click', () => {
        if (pannable && parked) hardSnap();
        player.seek(line.timeMs / 1000);
      });
      frag.append(node);
    }
    strip.append(frag);
    lineEls = Array.from(strip.children) as HTMLElement[];
    activeIdx = -2;
    setStatus('');
  }

  function renderPlain(text: string): void {
    parsed = null;
    const block = el('div', 'lyric-static');
    block.textContent = text;
    strip.replaceChildren(block);
    lineEls = [];
    setStatus('');
  }

  function anchorY(vpH: number): number {
    if (opts.anchor !== undefined) return vpH * anchorRatio;
    const rect = viewport.getBoundingClientRect();
    if (rect.height <= 0) return vpH * 0.5;
    return window.innerHeight / 2 - rect.top;
  }

  function bounds(): { min: number; max: number } {
    const vpH = viewport.clientHeight;
    const first = lineEls[0];
    const last = lineEls[lineEls.length - 1];
    if (first === undefined || last === undefined || vpH === 0) return { min: 0, max: 0 };
    const ay = anchorY(vpH);
    const min = Math.max(0, first.offsetTop - ay + first.offsetHeight / 2);
    const max = Math.max(min, last.offsetTop - ay + last.offsetHeight / 2);
    return { min, max };
  }

  function applyY(y: number): void {
    curY = y;
    strip.style.transform = `translate3d(0, ${(-y).toFixed(1)}px, 0)`;
  }

  function hardSnap(): void {
    strip.classList.add('no-trans');
    stopParkTimers();
    window.clearTimeout(snapHold);
    snapHold = window.setTimeout(() => strip.classList.remove('no-trans'), 80);
  }

  function centerOn(index: number): void {
    if (index < 0 || index >= lineEls.length) {
      applyY(bounds().min);
      return;
    }
    const target = lineEls[index];
    if (target === undefined) return;
    const vpH = viewport.clientHeight;
    if (vpH === 0) return;
    const want = target.offsetTop - anchorY(vpH) + target.offsetHeight / 2;
    const b = bounds();
    applyY(Math.min(b.max, Math.max(b.min, want)));
  }

  function endPark(glide: boolean): void {
    clearSelection();
    if (!glide) {
      hardSnap();
      return;
    }
    if (!parked) return;
    parked = false;
    window.clearTimeout(resumeTimer);
    container.classList.remove('panning');
    centerOn(activeIdx);
  }

  if (pannable) {
    viewport.addEventListener(
      'wheel',
      (e) => {
        if (lineEls.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= viewport.clientHeight;
        const b = bounds();
        applyY(Math.min(b.max, Math.max(b.min, curY + dy)));
        if (!parked) {
          parked = true;
          container.classList.add('panning');
        }
        window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => endPark(true), parkMs);
      },
      { passive: false },
    );
  }

  const applyActive = (time: number, force: boolean): void => {
    if (parsed === null || !parsed.synced || lineEls.length === 0) return;
    const idx = activeLineIndex(parsed.lines, time * 1000);
    if (idx === activeIdx && !force) return;
    activeIdx = idx;
    const active = parsed.lines[idx >= 0 ? idx : 0];
    onActiveLine?.(active?.text ?? null, idx < 0);
    for (let i = 0; i < lineEls.length; i++) {
      const node = lineEls[i];
      if (node === undefined) continue;
      node.classList.toggle('active', i === idx);
      node.classList.toggle('past', idx >= 0 && i < idx);
    }
    if (!parked) centerOn(idx);
  };

  player.bus.on('tick', ({ time }) => applyActive(time, false));

  function syncNow(): void {
    hardSnap();
    applyActive(player.currentTime, true);
  }

  function emitResolved(state: LyricsState): void {
    resolved = state;
    onResolved?.(state);
  }

  async function setTrack(track: IndexedTrack | null): Promise<void> {
    if (track === null) {
      trackKey = null;
      reset('—');
      emitResolved('idle');
      return;
    }
    const key = track.id;
    if (key === trackKey) {
      onResolved?.(resolved);
      return;
    }
    trackKey = key;
    reset('Consulting the archives…');
    emitResolved('loading');

    if (stageSheet !== null) {
      renderSynced(parseLrc(stageSheet));
      setStatus('');
      emitResolved('synced');
      return;
    }

    let result;
    try {
      result = await window.mr.getLyrics({
        absPath: track.absPath,
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationSec: track.durationSec,
      });
    } catch {
      if (trackKey !== key) return;
      reset('The archives are silent.');
      emitResolved('none');
      return;
    }

    if (trackKey !== key) return;

    if (!result.ok) {
      reset('No lyrics found.');
      emitResolved('none');
      return;
    }

    if (!result.synced) {
      renderPlain(result.text);
      setStatus('');
      emitResolved('plain');
      return;
    }

    renderSynced(parseLrc(result.text));
    setStatus('');
    emitResolved('synced');
  }

  return { setTrack, moveSelection, seekSelection, syncNow };
}
