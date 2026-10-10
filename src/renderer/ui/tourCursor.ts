// The spirit arrow: a drawn stand-in for the real cursor, the sole actor of the
// tour. It glides with humanized motion (a slight curve, overshoot, settle),
// dips when it presses, and gives a small nudge when it scrolls.
// Pure movement and visuals — the tour orchestrates and ripples.

let el: HTMLElement | null = null;
let body: HTMLElement | null = null;
let labelEl: HTMLElement | null = null;
let labelTimer = 0;
let gen = 0;
let px = 0;
let py = 0;

const ARROW_PATH = 'M0 0 L0 16.9 L4.6 12.7 L7.3 18.9 L10.1 17.7 L7.4 11.6 L13.6 11.6 Z';

const setPos = (x: number, y: number): void => {
  px = x;
  py = y;
  if (el !== null) {
    el.style.transform = `translate3d(${Math.round(x * 10) / 10}px, ${Math.round(y * 10) / 10}px, 0)`;
  }
};

export function mountCursor(parent: HTMLElement, startX: number, startY: number): void {
  removeCursor();
  el = document.createElement('div');
  el.id = 'tour-cursor';
  body = document.createElement('div');
  body.className = 'tour-cursor-body';
  body.innerHTML = `<svg viewBox="-1.6 -1.6 16.8 22.3" aria-hidden="true"><path d="${ARROW_PATH}"/></svg>`;
  el.appendChild(body);
  parent.appendChild(el);
  setPos(startX, startY);
}

export function removeCursor(): void {
  gen += 1;
  if (labelTimer !== 0) {
    window.clearTimeout(labelTimer);
    labelTimer = 0;
  }
  labelEl = null;
  el?.remove();
  el = null;
  body = null;
}

// the action label: a keycap-family chip beside the arrow tip naming the gesture
// as it happens (SCROLL, LEFT CLICK, RIGHT CLICK, ...)
export function cursorLabel(word: string): void {
  if (el === null) return;
  if (labelEl === null) {
    labelEl = document.createElement('div');
    labelEl.className = 'tour-label';
    el.appendChild(labelEl);
  }
  labelEl.textContent = word;
  labelEl.classList.remove('on');
  void labelEl.offsetWidth;
  labelEl.classList.add('on');
  if (labelTimer !== 0) window.clearTimeout(labelTimer);
  labelTimer = window.setTimeout(() => {
    labelEl?.classList.remove('on');
    labelTimer = 0;
  }, 1200);
}

export function cursorTip(): { x: number; y: number } {
  return { x: px, y: py };
}

// the label's live text while its chip is up (probe reads during a demo)
export function cursorLabelText(): string | null {
  return labelEl !== null && labelEl.classList.contains('on') ? labelEl.textContent ?? null : null;
}

// retire the current label NOW — a lingering name must not outlive its gesture
// (owner ruling 2026-10-08: beat 3's second RIGHT CLICK clears before the
// unwind's SCROLL takes over)
export function cursorLabelClear(): void {
  if (labelTimer !== 0) {
    window.clearTimeout(labelTimer);
    labelTimer = 0;
  }
  labelEl?.classList.remove('on');
}

export function cursorGlide(x: number, y: number): Promise<void> {
  if (el === null) return Promise.resolve();
  const my = ++gen;
  const fromX = px;
  const fromY = py;
  const dx = x - fromX;
  const dy = y - fromY;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) {
    setPos(x, y);
    return Promise.resolve();
  }
  const dur = Math.min(760, Math.max(340, 260 + dist * 0.5));
  // a slight curve off the straight line, so the travel never reads robotic
  const bend = Math.min(24, dist * 0.1) * (Math.random() * 2 - 1);
  const nx = -dy / dist;
  const ny = dx / dist;
  const t0 = performance.now();
  return new Promise<void>((resolve) => {
    const frame = (now: number): void => {
      if (el === null || my !== gen) {
        resolve();
        return;
      }
      const t = Math.min(1, (now - t0) / dur);
      // easeOutBack: runs slightly past the target, then settles onto it
      const c1 = 1.35;
      const c3 = c1 + 1;
      const e = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      const s = Math.sin(Math.PI * Math.min(1, e));
      setPos(fromX + dx * e + nx * bend * s, fromY + dy * e + ny * bend * s);
      if (t < 1) {
        window.requestAnimationFrame(frame);
      } else {
        setPos(x, y);
        resolve();
      }
    };
    window.requestAnimationFrame(frame);
  });
}

export function cursorPress(): Promise<void> {
  if (el === null || body === null) return Promise.resolve();
  body.classList.add('press');
  return new Promise<void>((resolve) => {
    window.setTimeout(() => {
      body?.classList.remove('press');
      window.setTimeout(resolve, 80);
    }, 90);
  });
}

// the drag: the arrow dips and STAYS pressed until released
export function cursorHold(): void {
  body?.classList.add('press');
}

export function cursorRelease(): void {
  body?.classList.remove('press');
}

// instant reposition — the arrow rides the card it is dragging
export function cursorWarp(x: number, y: number): void {
  setPos(x, y);
}

export function cursorFlick(): Promise<void> {
  if (el === null || body === null) return Promise.resolve();
  body.classList.remove('flick');
  void body.offsetWidth;
  body.classList.add('flick');
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, 540);
  });
}

// the tour no longer hands off to the hand: at the close the arrow simply
// disappears where it stands (owner ruling 2026-10-08)
export function cursorVanish(): void {
  el?.classList.add('gone');
}
