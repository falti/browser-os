/** How far the pointer must travel before a press on an icon becomes a drag. */
const THRESHOLD = 5;

/** The drawer or disk under a point, if any: an element that carries `data-drop-path`. */
function dropTargetAt(x: number, y: number, except: HTMLElement): HTMLElement | null {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-path]');
  return target && target !== except ? target : null;
}

/**
 * Lets an icon be dragged with the mouse or a pen. A copy of the icon follows the pointer and
 * the drawer or disk under it is marked; on release there, `onDrop` gets that drawer's path.
 * Escape, or a release anywhere else, drops nothing. A finger scrolls instead of dragging.
 *
 * `onStart` runs when the drag begins and returns how many icons travel with this one; more
 * than one shows as a number on the copy.
 */
export function makeDraggable(icon: HTMLElement, onDrop: (drawer: string) => void, onStart: () => number = () => 1): void {
  icon.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.pointerType === 'touch') return;
    const box = icon.getBoundingClientRect();
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;

    const mark = (target: HTMLElement | null) => {
      if (over === target) return;
      over?.classList.remove('drop-target');
      over = target;
      over?.classList.add('drop-target');
    };

    const onMove = (event: PointerEvent) => {
      const dx = event.clientX - down.clientX;
      const dy = event.clientY - down.clientY;
      if (!ghost) {
        if (Math.hypot(dx, dy) < THRESHOLD) return;
        ghost = icon.cloneNode(true) as HTMLElement;
        ghost.classList.add('wb-icon--ghost');
        ghost.removeAttribute('data-drop-path');
        const count = onStart();
        if (count > 1) {
          const badge = document.createElement('span');
          badge.className = 'badge wb-icon__count';
          badge.textContent = String(count);
          ghost.append(badge);
        }
        document.body.append(ghost);
      }
      ghost.style.left = `${box.left + dx}px`;
      ghost.style.top = `${box.top + dy}px`;
      mark(dropTargetAt(event.clientX, event.clientY, icon));
    };

    const finish = (drop: boolean) => {
      icon.removeEventListener('pointermove', onMove);
      icon.removeEventListener('pointerup', onUp);
      icon.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      if (!ghost) return; // it was a click
      ghost.remove();
      const target = over;
      mark(null);
      // The release must not count as a click on the icon, which would select or open it.
      const swallow = (event: Event) => event.stopImmediatePropagation();
      icon.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => icon.removeEventListener('click', swallow, true));
      if (drop && target) onDrop(target.dataset.dropPath!);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      finish(false);
    };

    // Captured from the start: a quick first move may already be outside the icon.
    icon.setPointerCapture(down.pointerId);
    icon.addEventListener('pointermove', onMove);
    icon.addEventListener('pointerup', onUp);
    icon.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
  });
}
