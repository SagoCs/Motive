// The one world crown: a single element that every river world borrows while
// it stands. A world opens with a name and its two functions; the crown
// re-wires its Play and Shuffle words to them, seats itself, and lights the
// word the queue currently is. Worlds are exclusive, so one crown serves all.
import { seatCrownOnShelf } from '../core/dom';

export type CrownGlow = 'play' | 'shuffle' | null;

export interface CrownOptions {
  name: string;
  onPlay: () => void;
  onShuffle: () => void;
  seat?: (el: HTMLElement) => void;
}

let crownEl: HTMLDivElement | null = null;
let nameEl: HTMLDivElement | null = null;
let actionsEl: HTMLDivElement | null = null;
let playBtnEl: HTMLButtonElement | null = null;
let shuffleBtnEl: HTMLButtonElement | null = null;
let playFn: () => void = () => {};
let shuffleFn: () => void = () => {};

function ensure(): void {
  if (crownEl !== null) return;
  const node = document.createElement('div');
  node.id = 'world-title';
  const name = document.createElement('div');
  name.className = 'world-title-name';
  const actions = document.createElement('div');
  actions.className = 'world-crown-actions';
  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'world-crown-word';
  playBtn.textContent = 'Play';
  const shuffleBtn = document.createElement('button');
  shuffleBtn.type = 'button';
  shuffleBtn.className = 'world-crown-word';
  shuffleBtn.textContent = 'Shuffle';
  actions.append(playBtn, shuffleBtn);
  actions.addEventListener('pointerdown', (e) => e.stopPropagation());
  actions.addEventListener('click', (e) => e.stopPropagation());
  playBtn.addEventListener('click', () => playFn());
  shuffleBtn.addEventListener('click', () => shuffleFn());
  playBtnEl = playBtn;
  shuffleBtnEl = shuffleBtn;
  const extra = document.createElement('div');
  extra.className = 'world-crown-extra';
  extra.append(actions);
  node.append(name, extra);
  document.body.append(node);
  nameEl = name;
  actionsEl = actions;
  crownEl = node;
}

export const worldCrown = {
  element(): HTMLElement | null {
    return crownEl;
  },
  litWord(): 'play' | 'shuffle' | null {
    if (playBtnEl?.classList.contains('lit') === true) return 'play';
    if (shuffleBtnEl?.classList.contains('lit') === true) return 'shuffle';
    return null;
  },
  open(opts: CrownOptions): void {
    ensure();
    playFn = opts.onPlay;
    shuffleFn = opts.onShuffle;
    if (nameEl !== null) nameEl.textContent = opts.name;
    (opts.seat ?? seatCrownOnShelf)(crownEl!);
    crownEl!.classList.add('on');
  },
  seat(): void {
    if (crownEl !== null) seatCrownOnShelf(crownEl);
  },
  setName(name: string): void {
    if (nameEl !== null) nameEl.textContent = name;
  },
  setActionsVisible(visible: boolean): void {
    actionsEl?.classList.toggle('on', visible && (crownEl?.classList.contains('on') ?? false));
  },
  setGlow(glow: CrownGlow): void {
    playBtnEl?.classList.toggle('lit', glow === 'play');
    shuffleBtnEl?.classList.toggle('lit', glow === 'shuffle');
  },
  close(): void {
    crownEl?.classList.remove('on');
    actionsEl?.classList.remove('on');
    worldCrown.setGlow(null);
  },
  wordsOn(): boolean {
    return actionsEl?.classList.contains('on') ?? false;
  },
  wordTexts(): string[] {
    return [...(crownEl?.querySelectorAll('.world-crown-word') ?? [])].map((w) => w.textContent ?? '');
  },
};
