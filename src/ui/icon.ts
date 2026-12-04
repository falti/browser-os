export type IconKind = 'disk' | 'drawer' | 'file' | 'shell' | 'trash';

/** What an icon stands for. */
export interface IconTarget {
  kind: IconKind;
  label: string;
  /** Absolute path, for icons that stand for something in the filesystem. */
  path?: string;
  open(): void;
}

// Glyphs in the design system's pixel style, drawn with its colour tokens.
const box = (x: number, y: number, w: number, h: number, fill: string, stroke = false) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" style="fill:var(--${fill})${stroke ? ';stroke:var(--text)' : ''}"/>`;

const GLYPHS: Record<IconKind, string> = {
  // A floppy disk: blue shell, metal shutter, paper label.
  disk: box(4, 1, 16, 18, 'primary', true) + box(8, 1, 8, 6, 'surface', true) + box(13, 2, 2, 4, 'text') + box(7, 11, 10, 8, 'surface', true),
  // The front of a drawer with its handle.
  drawer: box(2, 4, 20, 13, 'surface', true) + box(4, 6, 16, 9, 'surface-2', true) + box(9, 9, 6, 3, 'text'),
  // A sheet of paper with lines of text.
  file: box(5, 1, 14, 18, 'surface', true) + box(8, 5, 8, 1, 'text') + box(8, 8, 8, 1, 'text') + box(8, 11, 5, 1, 'text'),
  // A dustbin with a lid; the paper sticking out shows only on an icon with "wb-icon--full".
  trash:
    `<g class="wb-icon__litter">${box(8, 0, 4, 3, 'surface', true)}${box(13, 1, 3, 2, 'accent', true)}</g>` +
    box(4, 3, 16, 3, 'surface', true) +
    box(6, 6, 12, 13, 'surface-2', true) +
    box(9, 9, 1, 8, 'text') +
    box(12, 9, 1, 8, 'text') +
    box(15, 9, 1, 8, 'text'),
  // A terminal: black screen, a prompt and an orange cursor.
  shell: box(2, 2, 20, 16, 'text', true) + box(4, 5, 2, 2, 'surface') + box(6, 7, 2, 2, 'surface') + box(4, 9, 2, 2, 'surface') + box(10, 13, 6, 2, 'accent'),
};

/** The one selected icon on the screen, which the Icons menu acts on. */
export class IconSelection {
  private selected: { element: HTMLElement; target: IconTarget } | null = null;

  get target(): IconTarget | null {
    return this.selected?.target ?? null;
  }

  get element(): HTMLElement | null {
    return this.selected?.element ?? null;
  }

  set(element: HTMLElement, target: IconTarget): void {
    if (this.selected?.element !== element) this.clear();
    this.selected = { element, target };
    element.setAttribute('aria-pressed', 'true');
  }

  clear(): void {
    this.selected?.element.setAttribute('aria-pressed', 'false');
    this.selected = null;
  }
}

/**
 * A Workbench icon. One click, or reaching it with the Tab key, selects it; a double click,
 * Enter or Space, or a tap with a finger opens it.
 */
export function createIcon(target: IconTarget, selection: IconSelection): HTMLButtonElement {
  const icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'wb-icon';
  icon.setAttribute('aria-pressed', 'false');
  icon.title = 'Double-click to open';
  icon.innerHTML = `<svg viewBox="0 0 24 20" aria-hidden="true">${GLYPHS[target.kind]}</svg><span class="wb-icon__label"></span>`;
  icon.querySelector('.wb-icon__label')!.textContent = target.label;
  // Disks and drawers take icons dropped on them (see icon-drag.ts).
  if (target.path !== undefined && target.kind !== 'file') icon.dataset.dropPath = target.path;

  let pointerType = 'mouse';
  icon.addEventListener('pointerdown', (event) => {
    pointerType = event.pointerType;
  });
  icon.addEventListener('focus', () => selection.set(icon, target));
  icon.addEventListener('click', (event) => {
    const opens = event.detail === 0 || event.detail >= 2 || pointerType === 'touch';
    selection.set(icon, target);
    if (opens) target.open();
  });
  return icon;
}
