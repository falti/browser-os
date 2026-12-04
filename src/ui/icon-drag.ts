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
 * Holding Alt (Option on a Mac) or Ctrl at the release asks for a copy instead of a move;
 * the copy that follows the pointer then carries a plus sign, and `onDrop` is told.
 *
 * `onStart` runs when the drag begins and returns how many icons travel with this one; more
 * than one shows as a number on the copy.
 */
export function makeDraggable(
  icon: HTMLElement,
  onDrop: (drawer: string, copy: boolean) => void,
  onStart: () => number = () => 1,
): void {
  icon.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.pointerType === 'touch') return;
    const box = icon.getBoundingClientRect();
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    let copy = false;
    const setCopy = (event: PointerEvent | KeyboardEvent) => {
      copy = event.altKey || event.ctrlKey;
      ghost?.classList.toggle('wb-icon--copying', copy);
    };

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
      setCopy(event);
      ghost.style.left = `${box.left + dx}px`;
      ghost.style.top = `${box.top + dy}px`;
      mark(dropTargetAt(event.clientX, event.clientY, icon));
    };

    const finish = (drop: boolean) => {
      icon.removeEventListener('pointermove', onMove);
      icon.removeEventListener('pointerup', onUp);
      icon.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('keyup', onKey, true);
      if (!ghost) return; // it was a click
      ghost.remove();
      const target = over;
      mark(null);
      // The release must not count as a click on the icon, which would select or open it.
      const swallow = (event: Event) => event.stopImmediatePropagation();
      icon.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => icon.removeEventListener('click', swallow, true));
      if (drop && target) onDrop(target.dataset.dropPath!, copy);
    };
    const onUp = (event: PointerEvent) => {
      setCopy(event);
      finish(true);
    };
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Alt' || event.key === 'Control') {
        if (ghost) event.preventDefault(); // Alt alone must not open the browser's menu
        setCopy(event);
      } else if (event.key === 'Escape' && event.type === 'keydown') {
        event.stopPropagation();
        finish(false);
      }
    };

    // Captured from the start: a quick first move may already be outside the icon.
    icon.setPointerCapture(down.pointerId);
    icon.addEventListener('pointermove', onMove);
    icon.addEventListener('pointerup', onUp);
    icon.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKey, true);
  });
}
