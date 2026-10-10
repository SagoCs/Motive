// The app's one hover-label language, born in the tutorial's cursor labels:
// bare text, no box, always moonlight. Appears after a short dwell, so
// brushing past never flashes words (owner ask 2026-10-08, scoped to the
// note, the queue, and the three view dots). Pressing the host retires the
// label at once — a squeezed button must not drag its words around (owner
// report 2026-10-08).

const DWELL_MS = 350;

// 'right' floats beside the control (the view dots); 'above' floats over it —
// for the transport strip, where a right-side label would cover the neighbors;
// 'above-left' anchors to the host's left edge and grows rightward, for
// buttons at the screen's edge (owner rulings 2026-10-08)
export function attachHoverLabel(el: HTMLElement, text: string | (() => string), placement: 'right' | 'above' | 'above-left' = 'right'): void {
  if (el.dataset.hoverLabel === '1') return;
  el.dataset.hoverLabel = '1';
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  const label = document.createElement('span');
  label.className = placement === 'above' ? 'hover-label above' : placement === 'above-left' ? 'hover-label above above-left' : 'hover-label';
  const current = (): string => (typeof text === 'function' ? text() : text);
  label.textContent = current();
  el.appendChild(label);
  let timer = 0;
  const retire = (): void => {
    if (timer !== 0) {
      window.clearTimeout(timer);
      timer = 0;
    }
    label.classList.remove('on');
  };
  el.addEventListener('pointerenter', () => {
    if (timer !== 0) return;
    timer = window.setTimeout(() => {
      timer = 0;
      label.textContent = current();
      label.classList.add('on');
    }, DWELL_MS);
  });
  el.addEventListener('pointerleave', retire);
  el.addEventListener('pointerdown', retire);
}

// the queue cards' drag hint: a label that rides the CURSOR while it rests on
// a draggable card (owner ask 2026-10-08). The getter returning null keeps it
// hidden — the queue only teaches dragging when there is something to reorder.
export function attachCursorLabel(host: HTMLElement, text: string | (() => string | null)): void {
  if (host.dataset.cursorLabel === '1') return;
  host.dataset.cursorLabel = '1';
  const label = document.createElement('span');
  label.className = 'hover-label cursor-label';
  host.appendChild(label);
  let timer = 0;
  let x = 0;
  let y = 0;
  const current = (): string | null => (typeof text === 'function' ? text() : text);
  const place = (): void => {
    label.style.left = `${x + 16}px`;
    label.style.top = `${y + 10}px`;
  };
  const retire = (): void => {
    if (timer !== 0) {
      window.clearTimeout(timer);
      timer = 0;
    }
    label.classList.remove('on');
  };
  host.addEventListener('pointermove', (e) => {
    x = e.clientX;
    y = e.clientY;
    if (timer !== 0) place();
  });
  host.addEventListener('pointerover', (e) => {
    if (timer !== 0) return;
    if (!(e.target instanceof Element) || e.target.closest('.rv2-card') === null) return;
    timer = window.setTimeout(() => {
      timer = 0;
      const word = current();
      if (word === null) return;
      label.textContent = word;
      place();
      label.classList.add('on');
    }, DWELL_MS);
  });
  host.addEventListener('pointerout', (e) => {
    if (!(e.target instanceof Element)) return;
    const card = e.target.closest('.rv2-card');
    if (card === null) return;
    if (e.relatedTarget instanceof Element && card.contains(e.relatedTarget)) return;
    retire();
  });
  host.addEventListener('pointerdown', retire);
}
