const DWELL_MS = 350;

export function attachHoverLabel(
  el: HTMLElement,
  text: string | (() => string),
  placement: 'right' | 'left' | 'above' = 'right',
): void {
  if (el.dataset.hoverLabel === '1') return;
  el.dataset.hoverLabel = '1';
  if (el.style.position === '' && !el.classList.contains('mode-dot') && el.id !== 'np-open' && el.id !== 'queue-toggle') {
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  }
  const label = document.createElement('span');
  label.className =
    placement === 'above'
      ? 'hover-label above'
      : placement === 'left'
        ? 'hover-label left'
        : 'hover-label';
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
