import { extendsSelection, type IconSelection, type IconTarget } from './icon';

export interface LassoItem {
  icon: HTMLElement;
  target: IconTarget;
}

/**
 * Selecting icons with a box. A press on a bare part of `surface` selects nothing; dragging
 * from there draws a dotted box and selects the icons it touches. With Shift (or Ctrl or
 * Cmd) the selection is kept and added to. A finger scrolls instead of drawing.
 *
 * `items` are the icons on the surface, asked for at each press; `isBare` tells whether a
 * press is on the surface itself rather than on something lying on it.
 */
export function enableLasso(
  surface: HTMLElement,
  selection: IconSelection,
  items: () => LassoItem[],
  isBare: (event: PointerEvent) => boolean,
): void {
  surface.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || !isBare(down)) return;
    const extend = extendsSelection(down);
    if (!extend) selection.clear();
    if (down.pointerType === 'touch') return;

    const all = items();
    const kept = new Set(all.filter((item) => selection.has(item.icon)).map((item) => item.icon));
    const bounds = surface.getBoundingClientRect();
    const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
    let lasso: HTMLElement | null = null;

    const onMove = (event: PointerEvent) => {
      const x = clamp(event.clientX, bounds.left, bounds.right);
      const y = clamp(event.clientY, bounds.top, bounds.bottom);
      if (!lasso) {
        if (Math.hypot(x - down.clientX, y - down.clientY) < 4) return;
        lasso = document.createElement('div');
        lasso.className = 'lasso';
        surface.append(lasso);
      }
      const box = {
        left: Math.min(x, down.clientX),
        top: Math.min(y, down.clientY),
        right: Math.max(x, down.clientX),
        bottom: Math.max(y, down.clientY),
      };
      lasso.style.left = `${box.left}px`;
      lasso.style.top = `${box.top}px`;
      lasso.style.width = `${box.right - box.left}px`;
      lasso.style.height = `${box.bottom - box.top}px`;
      for (const { icon, target } of all) {
        const r = icon.getBoundingClientRect();
        const touched = r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
        if (touched || kept.has(icon)) selection.add(icon, target);
        else selection.remove(icon);
      }
    };
    const stop = () => {
      surface.removeEventListener('pointermove', onMove);
      surface.removeEventListener('pointerup', stop);
      surface.removeEventListener('pointercancel', stop);
      lasso?.remove();
      document.body.classList.remove('lassoing');
    };
    // Set before the mouse event that follows, so the drag does not select text as well.
    document.body.classList.add('lassoing');
    surface.setPointerCapture(down.pointerId);
    surface.addEventListener('pointermove', onMove);
    surface.addEventListener('pointerup', stop);
    surface.addEventListener('pointercancel', stop);
  });
}
