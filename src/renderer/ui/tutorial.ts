import { libraryStore } from '../core/libraryStore';
import { startTour } from './tour';

type WelcomeChoice = 'tutorial' | 'declined';

const KV_CHOICE = 'welcomeChoice';

let choice: WelcomeChoice | null = null;
let resolved = false;
let holding = false;
let decisionReady = false;
let kvReady = false;
let dirsCount = -1;
let getLift: (() => (() => void) | null) | null = null;

const libraryEmpty = (): boolean => {
  const result = libraryStore.result;
  return result === null || !result.ok || result.tracks.length === 0;
};

export function welcomeHoldsVeil(): boolean {
  return !decisionReady || !kvReady || holding;
}

const isWelcomeUp = (): boolean => {
  const veil = document.getElementById('veil');
  return veil !== null && veil.classList.contains('ask');
};

const maybeLift = (): void => {
  if (welcomeHoldsVeil()) return;
  const fn = getLift?.();
  if (fn !== null && fn !== undefined) fn();
};

const bindWelcomeDom = (veil: HTMLElement): void => {
  if (veil.dataset.wired === '1') return;
  veil.dataset.wired = '1';
  const yes = veil.querySelector<HTMLButtonElement>('#welcome-yes');
  const no = veil.querySelector<HTMLButtonElement>('#welcome-no');
  yes?.addEventListener('click', () => resolveChoice('tutorial'));
  no?.addEventListener('click', () => resolveChoice('declined'));
};

const evaluate = (): void => {
  if (!decisionReady || !kvReady || resolved || holding) {
    maybeLift();
    return;
  }
  if (choice !== null || !libraryEmpty() || dirsCount !== 0) {
    maybeLift();
    return;
  }
  const veil = document.getElementById('veil');
  if (veil === null) {
    maybeLift();
    return;
  }
  holding = true;
  veil.classList.add('ask');
  document.body.classList.add('welcome-ask');
  bindWelcomeDom(veil);
};

const fadeOutWelcomeRows = (veil: HTMLElement): void => {
  const rows = veil.querySelector<HTMLElement>('.welcome-options');
  rows?.classList.add('gone');
};

const swapQuestion = (veil: HTMLElement, text: string): void => {
  const question = veil.querySelector<HTMLElement>('.welcome-question');
  if (question === null) return;
  question.classList.add('fade');
  window.setTimeout(() => {
    question.textContent = text;
    question.classList.remove('fade');
  }, 250);
};

const stageLeave = (veil: HTMLElement): Promise<void> =>
  new Promise((resolve) => {
    veil.querySelector('.welcome-moment')?.classList.add('leaving');
    window.setTimeout(resolve, 420);
  });

const resolveChoice = (pick: WelcomeChoice): void => {
  if (resolved || !holding) return;
  resolved = true;
  choice = pick;
  void window.mr.storageSet(KV_CHOICE, pick);
  const veil = document.getElementById('veil');
  if (veil === null) {
    holding = false;
    maybeLift();
    return;
  }
  if (pick === 'tutorial') {
    fadeOutWelcomeRows(veil);
    void stageLeave(veil);
    window.setTimeout(() => {
      startTour(() => {
        holding = false;
        maybeLift();
      });
    }, 420);
    return;
  }
  fadeOutWelcomeRows(veil);
  swapQuestion(veil, 'The tutorial is always available in Settings');
  // the close's language, not its flash (owner ruling 2026-10-08): the gear
  // holds a STEADY glow while the promise reads, a comfortable beat, then the
  // veil fades
  document.getElementById('btn-settings')?.classList.add('tour-gear-steady');
  window.setTimeout(() => {
    document.getElementById('btn-settings')?.classList.remove('tour-gear-steady');
    void stageLeave(veil).then(() => {
      holding = false;
      maybeLift();
    });
  }, 2000);
};

export function initWelcome(liftGetter: () => (() => void) | null): void {
  getLift = liftGetter;
  void window.mr.getSettings().then((s) => {
    dirsCount = (s.musicDirs ?? []).length;
    decisionReady = true;
    evaluate();
  });
  libraryStore.onChange(() => {
    window.setTimeout(evaluate, 300);
  });
  void window.mr.storageGet(KV_CHOICE).then((raw) => {
    if (raw === 'tutorial' || raw === 'declined') choice = raw;
    kvReady = true;
    evaluate();
  });
  (window as unknown as Record<string, unknown>).__welcome = {
    state: () => (choice !== null ? choice : holding ? 'pending' : null),
    up: () => isWelcomeUp(),
    question: () => document.querySelector('#veil .welcome-question')?.textContent ?? null,
    gearGlow: () => document.getElementById('btn-settings')?.classList.contains('welcome-glow') ?? false,
    choose: (pick: 'yes' | 'no') => {
      const btn = document.getElementById(pick === 'yes' ? 'welcome-yes' : 'welcome-no');
      btn?.click();
    },
  };
}
