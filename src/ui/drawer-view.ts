import { samePath, type DrawerEntry } from './drawer-model';
import { createIcon, extendsSelection, type IconKind, type IconSelection, type IconTarget } from './icon';
import { makeDraggable } from './icon-drag';
import { isTrashDrawer } from './trash';

export interface DrawerView {
  readonly element: HTMLElement;
  /** The drawer shown, as an absolute path; for the Trashcan window, its drop target name. */
  readonly path: string;
  focus(): void;
  /** Lists the drawer again. Returns false when the drawer is gone. */
  refresh(): boolean;
  /** Selects every icon in the drawer, and nothing else. */
  selectAll(): void;
}

export interface DrawerHandlers {
  onOpen(entry: DrawerEntry): void;
  /**
   * An icon of this drawer was dragged onto the drawer or disk `target`. If the icon is part
   * of the selection, all selected icons are meant. `copy` is true when the copy key was held.
   */
  onDrop(entry: DrawerEntry, target: string, copy: boolean): void;
}

/**
 * The inside of a drawer window: one icon for each drawer and file that `list` returns. The
 * icons can be dragged, and the view takes icons dropped on it, which `handlers.onDrop` of
 * the icon's own view then gets with `path` as the target. `list` throws when the drawer is gone.
 */
export function createDrawerView(
  list: () => DrawerEntry[],
  path: string,
  selection: IconSelection,
  handlers: DrawerHandlers,
): DrawerView {
  const element = document.createElement('div');
  element.className = 'drawer';
  element.tabIndex = -1;
  element.dataset.dropPath = path;
  const icons = document.createElement('div');
  icons.className = 'wb-icons';
  element.append(icons);

  /** The icons on show. */
  let items: { icon: HTMLElement; target: IconTarget }[] = [];

  // A press on the empty part of the drawer selects nothing; dragging from there draws a
  // box that selects the icons it touches. With Shift (or Ctrl or Cmd) the selection is kept
  // and added to.
  element.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || (down.target as Element).closest('.wb-icon')) return;
    if (down.offsetX >= element.clientWidth || down.offsetY >= element.clientHeight) return; // a scrollbar
    const extend = extendsSelection(down);
    if (!extend) selection.clear();
    if (down.pointerType === 'touch') return; // a finger scrolls

    const kept = new Set(items.filter((item) => selection.has(item.icon)).map((item) => item.icon));
    const bounds = element.getBoundingClientRect();
    const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
    let lasso: HTMLElement | null = null;

    const onMove = (event: PointerEvent) => {
      const x = clamp(event.clientX, bounds.left, bounds.right);
      const y = clamp(event.clientY, bounds.top, bounds.bottom);
      if (!lasso) {
        if (Math.hypot(x - down.clientX, y - down.clientY) < 4) return;
        lasso = document.createElement('div');
        lasso.className = 'drawer__lasso';
        element.append(lasso);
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
      for (const { icon, target } of items) {
        const r = icon.getBoundingClientRect();
        const touched = r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
        if (touched || kept.has(icon)) selection.add(icon, target);
        else selection.remove(icon);
      }
    };
    const stop = () => {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', stop);
      element.removeEventListener('pointercancel', stop);
      lasso?.remove();
    };
    element.setPointerCapture(down.pointerId);
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', stop);
    element.addEventListener('pointercancel', stop);
  });

  /** What is on show, to leave the icons alone when nothing changed. */
  let shown: string | null = null;

  const focus = () => {
    (selection.elements.find((selected) => element.contains(selected)) ?? element).focus();
  };

  const refresh = (): boolean => {
    let entries: DrawerEntry[];
    try {
      entries = list();
    } catch {
      return false;
    }
    const signature = JSON.stringify(entries.map((e) => [e.name, e.kind]));
    if (signature === shown) return true;
    shown = signature;

    const hadFocus = element.contains(document.activeElement);
    // The icons are made anew; what was selected here stays selected if it is still there.
    const selectedPaths: string[] = [];
    for (const { icon, target } of items) {
      if (!selection.has(icon)) continue;
      selection.remove(icon);
      if (target.path !== undefined) selectedPaths.push(target.path);
    }

    icons.replaceChildren();
    items = entries.map((entry) => {
      const kind: IconKind = isTrashDrawer(entry.path) ? 'trash' : entry.kind;
      const target = { kind, label: entry.name, path: entry.path, open: () => handlers.onOpen(entry) };
      const icon = createIcon(target, selection);
      makeDraggable(
        icon,
        (drawer, copy) => handlers.onDrop(entry, drawer, copy),
        () => {
          // Dragging an icon that is not selected drags it alone.
          if (!selection.has(icon)) selection.set(icon, target);
          return selection.size;
        },
      );
      icons.append(icon);
      if (selectedPaths.some((path) => samePath(path, entry.path))) selection.add(icon, target);
      return { icon, target };
    });
    if (hadFocus) focus();
    return true;
  };

  refresh();
  const selectAll = () => {
    selection.clear();
    for (const { icon, target } of items) selection.add(icon, target);
  };

  return { element, path, focus, refresh, selectAll };
}
