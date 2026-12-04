import type { FileSystem } from '../fs';
import { listDrawer, samePath, type DrawerEntry } from './drawer-model';
import { createIcon, type IconSelection } from './icon';

export interface DrawerView {
  readonly element: HTMLElement;
  /** The drawer shown, as an absolute path. */
  readonly path: string;
  focus(): void;
  /** Reads the drawer again. Returns false when the drawer is gone. */
  refresh(): boolean;
}

/** The inside of a drawer window: one icon for each drawer and file in `path`. */
export function createDrawerView(
  fs: FileSystem,
  path: string,
  selection: IconSelection,
  onOpen: (entry: DrawerEntry) => void,
): DrawerView {
  const element = document.createElement('div');
  element.className = 'drawer';
  element.tabIndex = -1;
  const icons = document.createElement('div');
  icons.className = 'wb-icons';
  element.append(icons);

  // A press on the empty part of the drawer selects nothing.
  element.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && !(event.target as Element).closest('.wb-icon')) selection.clear();
  });

  /** What is on show, to leave the icons alone when nothing changed. */
  let shown: string | null = null;

  const focus = () => {
    const selected = selection.element;
    (selected && element.contains(selected) ? selected : element).focus();
  };

  const refresh = (): boolean => {
    let entries: DrawerEntry[];
    try {
      entries = listDrawer(fs, path);
    } catch {
      return false;
    }
    const signature = JSON.stringify(entries.map((e) => [e.name, e.kind]));
    if (signature === shown) return true;
    shown = signature;

    const hadFocus = element.contains(document.activeElement);
    const selectedPath = selection.element && element.contains(selection.element) ? selection.target?.path : undefined;
    if (selectedPath !== undefined) selection.clear();

    icons.replaceChildren();
    for (const entry of entries) {
      const target = { kind: entry.kind, label: entry.name, path: entry.path, open: () => onOpen(entry) };
      const icon = createIcon(target, selection);
      icons.append(icon);
      if (selectedPath !== undefined && samePath(selectedPath, entry.path)) selection.set(icon, target);
    }
    if (hadFocus) focus();
    return true;
  };

  refresh();
  return { element, path, focus, refresh };
}
