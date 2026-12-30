import {
  deriveSecondaryAccent,
  deriveSecondaryHorizon,
  deriveShelfAmbient,
  deriveStage,
  hasDistinctSecondary,
} from './palette';

type AccentSet = { a: string; b: string; g: string };

type FloorSet = AccentSet & { hover: string };

let base: AccentSet | null = null;
let baseHasSecondary = false;
let horizonBase: FloorSet = deriveSecondaryHorizon(null);
let stageBase: string = deriveStage(null);
let selection: { set: AccentSet; floor: FloorSet; stage: string; hasSecondary: boolean } | null = null;
let fullscreenLocked = false;

function apply(set: AccentSet, floor: FloorSet, stage: string, hasSecondary: boolean): void {
  const style = document.documentElement.style;
  style.setProperty('--acc-a', set.a);
  style.setProperty('--acc-b', set.b);
  style.setProperty('--acc-glow', set.g);
  style.setProperty('--star-ink', set.a);
  style.setProperty('--acc-grad-a', set.a);
  style.setProperty('--acc-grad-b', set.b);
  style.setProperty('--hz-a', floor.a);
  style.setProperty('--hz-glow', floor.g);
  style.setProperty('--hz-quiet-scale', hasSecondary ? '1' : '0.58');
  style.setProperty('--stage', stage);
}

function applyShelf(palette: readonly string[] | null, weights?: readonly number[]): void {
  const shelf = deriveShelfAmbient(palette, weights);
  const style = document.documentElement.style;
  style.setProperty('--shelf-bg', shelf.bg);
  style.setProperty('--shelf-halo', shelf.halo);
  style.setProperty('--shelf-ink', shelf.ink);
  style.setProperty('--shelf-glow', shelf.glow);
}

export const uiTheme = {
  setBase(palette: readonly string[] | null, weights?: readonly number[]): void {
    base = deriveSecondaryAccent(palette, weights);
    baseHasSecondary = hasDistinctSecondary(palette, weights);
    horizonBase = deriveSecondaryHorizon(palette, weights);
    stageBase = deriveStage(palette, weights);
    if (fullscreenLocked || selection === null) {
      apply(base, horizonBase, stageBase, baseHasSecondary);
    }
  },
  setShelfSelection(palette: readonly string[] | null, weights?: readonly number[]): void {
    applyShelf(palette, weights);
  },
  clearShelfSelection(): void {
    applyShelf(null);
  },
  pushSelection(palette: readonly string[] | null, weights?: readonly number[]): void {
    selection = {
      set: deriveSecondaryAccent(palette, weights),
      floor: deriveSecondaryHorizon(palette, weights),
      stage: deriveStage(palette, weights),
      hasSecondary: hasDistinctSecondary(palette, weights),
    };
    if (!fullscreenLocked) apply(selection.set, selection.floor, selection.stage, selection.hasSecondary);
  },
  popSelection(): void {
    selection = null;
    if (!fullscreenLocked) apply(base ?? deriveSecondaryAccent(null), horizonBase, stageBase, baseHasSecondary);
  },
  setFullscreenLock(locked: boolean): void {
    fullscreenLocked = locked;
    if (locked || selection === null) apply(base ?? deriveSecondaryAccent(null), horizonBase, stageBase, baseHasSecondary);
    else apply(selection.set, selection.floor, selection.stage, selection.hasSecondary);
  },
};
