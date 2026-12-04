import { fitRect, moveRect, resizeRect, WindowStack, type Rect, type Size } from './window-stack';

export interface WindowOptions {
  title: string;
  /** Fills the window below the title bar. */
  content: HTMLElement;
  /** Position and size in pixels inside the desktop area. New windows cascade by default. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Called when the window is activated, to put the keyboard focus where it belongs. */
  onFocus?: () => void;
  /**
   * Asked when the user closes the window (close gadget, Window menu). Return false to keep
   * it open, e.g. to ask about unsaved changes first. `close()` on the handle does not ask.
   */
  canClose?: () => boolean;
  onClose?: () => void;
}

export interface ManagedWindow {
  readonly element: HTMLElement;
  /** Closes the window at once, without asking `canClose`. */
  close(): void;
  setTitle(title: string): void;
  /** Brings the window to the front and makes it the active one. */
  activate(): void;
}

interface Win {
  element: HTMLElement;
  rect: Rect;
  /** Set while zoomed: the size and place to return to. */
  restore: Rect | null;
  options: WindowOptions;
  /** What open() gave the caller. */
  handle?: ManagedWindow;
}

const MIN_SIZE: Size = { width: 240, height: 120 };
const CASCADE = 24;

// Gadget glyphs from the Workbench Retro design system.
const GLYPHS = {
  close: '<rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><rect x="5" y="5" width="2" height="2" fill="currentColor"/>',
  zoom: '<rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><rect x="1" y="1" width="5" height="5" fill="currentColor"/>',
  depth: '<rect x="1" y="1" width="7" height="7" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="4" width="7" height="7" fill="currentColor"/>',
};

const gadget = (action: keyof typeof GLYPHS, label: string) =>
  `<button class="gadget" type="button" data-action="${action}" aria-label="${label}"><svg viewBox="0 0 12 12" aria-hidden="true">${GLYPHS[action]}</svg></button>`;

const TEMPLATE = `
<div class="window__titlebar">${gadget('close', 'Close window')}<span class="window__title"></span><span class="window__dragbar" aria-hidden="true"></span>${gadget('zoom', 'Zoom window')}${gadget('depth', 'Window to front or back')}</div>
<div class="window__body"><div class="window__size" aria-hidden="true"><svg viewBox="0 0 10 10"><path d="M9 1V9H1z" fill="currentColor"/></svg></div></div>`;

/**
 * Windows on the desktop area, Intuition style: drag by the title bar, resize by the corner
 * gadget, and close, zoom and depth gadgets. A click anywhere in a window brings it to the
 * front. Windows never leave the area.
 */
export class WindowManager {
  private readonly stack = new WindowStack<Win>();
  private active: Win | null = null;

  constructor(private readonly area: HTMLElement) {
    new ResizeObserver(() => this.refit()).observe(area);
    // A click on the bare desktop leaves no window active.
    area.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && event.target === area) this.setActive(null);
    });
  }

  open(options: WindowOptions): ManagedWindow {
    const element = document.createElement('section');
    element.className = 'window';
    element.setAttribute('aria-label', options.title);
    element.innerHTML = TEMPLATE; // static markup; the title goes in as text
    element.querySelector('.window__title')!.textContent = options.title;
    element.querySelector('.window__body')!.prepend(options.content);

    const offset = this.stack.size * CASCADE;
    const win: Win = {
      element,
      options,
      restore: null,
      rect: fitRect(
        {
          x: options.x ?? 48 + offset,
          y: options.y ?? 32 + offset,
          width: options.width ?? 480,
          height: options.height ?? 320,
        },
        this.areaSize,
        MIN_SIZE,
      ),
    };

    const actions: Record<string, () => void> = {
      close: () => this.requestClose(win),
      zoom: () => this.zoom(win),
      depth: () => this.changeDepth(win),
    };
    for (const button of element.querySelectorAll<HTMLElement>('[data-action]')) {
      button.addEventListener('click', () => actions[button.dataset.action!]?.());
    }

    // Any press inside raises the window, except on the depth gadget, which decides for itself.
    element.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return; // the right button belongs to the menus
        if (!(event.target as Element).closest('[data-action="depth"]')) this.raise(win);
      },
      true,
    );
    // Reaching the window with the Tab key activates it too, without moving the focus.
    element.addEventListener('focusin', () => this.setActive(win));

    const titlebar = element.querySelector<HTMLElement>('.window__titlebar')!;
    const sizeGadget = element.querySelector<HTMLElement>('.window__size')!;
    // Pressing the bar or the corner must not take the keyboard focus away (or select text).
    for (const handle of [titlebar, sizeGadget]) {
      handle.addEventListener('mousedown', (event) => {
        if (!(event.target as Element).closest('button')) event.preventDefault();
      });
    }
    onDrag(titlebar, (event) => {
      if ((event.target as Element).closest('button')) return null;
      options.onFocus?.();
      const origin = win.rect;
      return (dx, dy) => this.place(win, moveRect(origin, origin.x + dx, origin.y + dy, this.areaSize));
    });
    onDrag(sizeGadget, () => {
      options.onFocus?.();
      const origin = win.rect;
      return (dx, dy) =>
        this.place(win, resizeRect(origin, origin.width + dx, origin.height + dy, this.areaSize, MIN_SIZE));
    });

    win.handle = {
      element,
      close: () => this.close(win),
      activate: () => this.activate(win),
      setTitle: (title) => {
        element.setAttribute('aria-label', title);
        element.querySelector('.window__title')!.textContent = title;
      },
    };
    this.area.append(element);
    this.place(win, win.rect);
    this.activate(win);
    return win.handle;
  }

  /** How many windows are open. */
  get count(): number {
    return this.stack.size;
  }

  /** False when there is no window, or the bare desktop was clicked last. */
  get hasActive(): boolean {
    return this.active !== null;
  }

  /** The active window, as open() returned it. */
  get activeWindow(): ManagedWindow | null {
    return this.active?.handle ?? null;
  }

  // What the Window menu does, each to the active window.
  closeActive(): void {
    if (this.active) this.requestClose(this.active);
  }

  zoomActive(): void {
    if (this.active) this.zoom(this.active);
  }

  changeActiveDepth(): void {
    if (this.active) this.changeDepth(this.active);
  }

  /** Gives the keyboard focus back to the active window, e.g. after a menu closed. */
  focusActive(): void {
    this.active?.options.onFocus?.();
  }

  /** Lines all windows up in a cascade from the top left, back to front, keeping their sizes. */
  cleanUp(): void {
    this.stack.order().forEach((win, i) => {
      win.restore = null;
      this.place(
        win,
        fitRect({ ...win.rect, x: 48 + i * CASCADE, y: 32 + i * CASCADE }, this.areaSize, MIN_SIZE),
      );
    });
    this.focusActive();
  }

  private get areaSize(): Size {
    return { width: this.area.clientWidth, height: this.area.clientHeight };
  }

  private place(win: Win, rect: Rect): void {
    win.rect = rect;
    const { style } = win.element;
    style.left = `${rect.x}px`;
    style.top = `${rect.y}px`;
    style.width = `${rect.width}px`;
    style.height = `${rect.height}px`;
  }

  /** Depth lives in z-index only; reordering the DOM would drop the keyboard focus. */
  private restack(): void {
    this.stack.order().forEach((win, i) => {
      win.element.style.zIndex = String(i + 1);
    });
  }

  private setActive(active: Win | null): void {
    this.active = active;
    for (const win of this.stack.order()) {
      win.element.classList.toggle('window--active', win === active);
    }
  }

  private raise(win: Win): void {
    this.stack.toFront(win);
    this.restack();
    this.setActive(win);
  }

  private activate(win: Win): void {
    this.raise(win);
    win.options.onFocus?.();
  }

  private activateTop(): void {
    const top = this.stack.top;
    if (top) this.activate(top);
    else this.setActive(null);
  }

  private requestClose(win: Win): void {
    if (win.options.canClose?.() ?? true) this.close(win);
  }

  private close(win: Win): void {
    if (!this.stack.has(win)) return;
    this.stack.remove(win);
    win.element.remove();
    win.options.onClose?.();
    this.restack();
    this.activateTop();
  }

  /** Toggles between filling the desktop and the size and place the window had before. */
  private zoom(win: Win): void {
    if (win.restore) {
      this.place(win, fitRect(win.restore, this.areaSize, MIN_SIZE));
      win.restore = null;
    } else {
      win.restore = win.rect;
      this.place(win, { x: 0, y: 0, ...this.areaSize });
    }
    this.activate(win);
  }

  /** The depth gadget: a window in front goes to the back, any other comes to the front. */
  private changeDepth(win: Win): void {
    if (this.stack.top === win && this.stack.size > 1) {
      this.stack.toBack(win);
      this.restack();
      this.activateTop();
    } else {
      this.activate(win);
    }
  }

  /** After the browser window changed size, pulls every window back inside. */
  private refit(): void {
    for (const win of this.stack.order()) {
      this.place(win, fitRect(win.rect, this.areaSize, MIN_SIZE));
    }
  }
}

/**
 * Follows the pointer from a press on `handle` until release.
 * `start` returns what to do with the distance moved, or null to ignore this press.
 */
function onDrag(
  handle: HTMLElement,
  start: (event: PointerEvent) => ((dx: number, dy: number) => void) | null,
): void {
  handle.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    const move = start(down);
    if (!move) return;
    handle.setPointerCapture(down.pointerId);
    const onMove = (event: PointerEvent) => move(event.clientX - down.clientX, event.clientY - down.clientY);
    const stop = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  });
}
