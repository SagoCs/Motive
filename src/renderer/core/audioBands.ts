import { player } from './player';
import { fx } from './fx';

type VizDrawFn = (wave: Uint8Array | null) => void;

// The sound engine serves two lanes. The BARS are information: while the
// expanded view is open they read the real audio, motion toggles or not,
// playing or decaying after a pause. The BREATHING (--bass/--mid/--treble)
// is decoration: it only writes while a pulse/rhythm toggle is on. The
// engine sleeps when the view is closed, or once the music has been paused
// long enough for the bars to settle — a 'state' event wakes it again.

let refCount = 0;
let running = false; // a loop frame is scheduled
let awake = false; // the loop wants frames at all
let rafHandle = 0;

const smoothed = { bass: 0, mid: 0, treble: 0 };
const drawTargets = new Set<VizDrawFn>();

const BAND_SMOOTH = { bass: 0.48, mid: 0.39, treble: 0.33 };
let bandFrame = 0;
let clearedVars = true; // the breathing trio is known-reset
let settledTicks = 0; // paused work-beats since the bars had any sound

export function startBands(): void {
  refCount += 1;
  wake();
}

export function stopBands(): void {
  refCount = Math.max(0, refCount - 1);
  if (refCount === 0) sleepNow();
}

export function addVizTarget(fn: VizDrawFn): void {
  drawTargets.add(fn);
}

let stageBeat = false;

export function setStageHeartbeat(on: boolean): void {
  stageBeat = on;
  if (on) wake();
}

player.bus.on('state', ({ playing }) => {
  if (playing) wake();
});

function wake(): void {
  if (refCount === 0 && !stageBeat) return;
  awake = true;
  settledTicks = 0;
  if (!running) {
    running = true;
    loop();
  }
}

function sleepNow(): void {
  awake = false;
  if (running) {
    running = false;
    cancelAnimationFrame(rafHandle);
  }
  resetVars();
  clearedVars = true;
  for (const fn of drawTargets) fn(null);
}

// The breathing values are written ONTO the three elements that consume
// them, never on the document root: a root-level custom property change
// makes the whole document's style system re-check itself on every beat,
// and that storm was the expanded view's felt lag. This list is the CSS
// truth — every var(--bass/--mid/--treble) consumer in the styles.
const BREATH_IDS = ['palette-field', 'overlay-field', 'overlay-sigil'] as const;

function writeVars(bass: string, mid: string, treble: string): void {
  for (const id of BREATH_IDS) {
    const el = document.getElementById(id);
    if (el === null) continue;
    const s = el.style;
    s.setProperty('--bass', bass);
    s.setProperty('--mid', mid);
    s.setProperty('--treble', treble);
  }
}

function resetVars(): void {
  writeVars('0', '0', '0');
}

// The breath runs OUT instead of being cut: easing toward rest at the work
// beat makes the final rest-write invisible — a cut reads as a snap.
const BREATH_DECAY = 0.8;

function decayBreath(): boolean {
  smoothed.bass *= BREATH_DECAY;
  smoothed.mid *= BREATH_DECAY;
  smoothed.treble *= BREATH_DECAY;
  if (Math.abs(smoothed.bass) < 0.005 && Math.abs(smoothed.mid) < 0.005 && Math.abs(smoothed.treble) < 0.005) {
    resetVars();
    clearedVars = true;
    return true;
  }
  writeVars(smoothed.bass.toFixed(4), smoothed.mid.toFixed(4), smoothed.treble.toFixed(4));
  clearedVars = false;
  return false;
}

function loop(): void {
  if (!running || !awake) {
    running = false;
    return;
  }

  if (stageBeat) {
    const t = performance.now() / 1000;
    const pulse = Math.pow(Math.max(0, Math.sin(t * 2.4)), 2);
    smoothed.bass += (0.55 * pulse - smoothed.bass) * 0.25;
    smoothed.mid += (0.3 * pulse - smoothed.mid) * 0.2;
    smoothed.treble += (0.18 - smoothed.treble) * 0.15;
    writeVars(smoothed.bass.toFixed(4), smoothed.mid.toFixed(4), smoothed.treble.toFixed(4));
    clearedVars = false;
    const wave = new Uint8Array(48);
    for (let i = 0; i < wave.length; i++) {
      const sway = Math.sin(t * 2.1 + i * 0.4);
      wave[i] = Math.max(0, Math.floor(70 + 60 * sway * (1 - i / 90)));
    }
    for (const fn of drawTargets) fn(wave);
    rafHandle = requestAnimationFrame(loop);
    return;
  }

  // The work beat runs at half the frame rate: the FFT read, the breathing
  // writes, and the bars' canvas redraw land every other frame. The bars'
  // smoothing factors in ui/viz.ts are compensated for that rate.
  bandFrame = (bandFrame + 1) % 2;
  if (bandFrame === 0) {
    if (player.playing) {
      settledTicks = 0;
      if (fx.pulse || fx.rhythm) {
        const b = player.bands();
        smoothed.bass += (b.bass - smoothed.bass) * BAND_SMOOTH.bass;
        smoothed.mid += (b.mid - smoothed.mid) * BAND_SMOOTH.mid;
        smoothed.treble += (b.treble - smoothed.treble) * BAND_SMOOTH.treble;
        writeVars(smoothed.bass.toFixed(4), smoothed.mid.toFixed(4), smoothed.treble.toFixed(4));
        clearedVars = false;
      } else if (!clearedVars) {
        decayBreath();
      }
      const wave = drawTargets.size > 0 ? player.waveform() : null;
      for (const fn of drawTargets) fn(wave);
    } else {
      // Paused: the bars decay flat and the breath runs out gently; once
      // nothing has moved for a second or so the engine naps until the next
      // play ('state' event).
      settledTicks += 1;
      for (const fn of drawTargets) fn(null);
      decayBreath();
      if (settledTicks > 45) {
        sleepNow();
        return;
      }
    }
  }

  rafHandle = requestAnimationFrame(loop);
}
