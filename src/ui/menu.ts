export interface MenuItem {
  /** A function is asked each time the menu opens, for an item that names a state ("Sound Off"). */
  label: string | (() => string);
  /** One letter, pressed together with Alt (Option on a Mac); it stands in for the Amiga key. */
  shortcut?: string;
  /** Asked each time the menu opens or the shortcut is pressed. Defaults to enabled. */
  enabled?: () => boolean;
  run: () => void;
}

export interface Menu {
  title: string;
  items: (MenuItem | 'separator')[];
}

export interface MenuBar {
  /** The text the screen title bar shows while the menus are away. */
  setTitle(text: string): void;
}

export interface MenuBarOptions {
  /** Called when the menu strip goes away, e.g. to hand the keyboard focus back to a window. */
  onClose?: () => void;
}

type KeyPress = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'code'>;

/** The enabled item whose shortcut this key press is, if any. Alt alone counts; AltGr does not. */
export function findShortcut(menus: Menu[], event: KeyPress): MenuItem | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey) return undefined;
  for (const menu of menus) {
    for (const item of menu.items) {
      if (item === 'separator' || !item.shortcut) continue;
      if (`Key${item.shortcut.toUpperCase()}` === event.code && (item.enabled?.() ?? true)) return item;
    }
  }
  return undefined;
}

interface Entry {
  button: HTMLButtonElement;
  box: HTMLElement;
  items: { element: HTMLElement; item: MenuItem }[];
}

/**
 * Turns the screen title bar into Intuition-style menus.
 *
 *   - Hold the right mouse button anywhere: the bar becomes the menu strip; move onto a
 *     title, then release over an item to choose it.
 *   - A short right click, or a click or Enter on the title bar, opens the strip and keeps
 *     it open: pick with a click or with the arrow keys and Enter; Escape closes it.
 *   - Alt plus an item's letter chooses it directly.
 *
 * `root` is the element whose right clicks belong to the menus (the whole screen).
 */
export function mountMenuBar(root: HTMLElement, bar: HTMLElement, menus: Menu[], options: MenuBarOptions = {}): MenuBar {
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'screenbar__text screenbar__title';
  title.setAttribute('aria-haspopup', 'menu');
  title.title = 'Menus: click here, or hold the right mouse button';

  const strip = document.createElement('ul');
  strip.className = 'screenbar__menu';
  strip.setAttribute('role', 'menubar');
  strip.hidden = true;
  bar.replaceChildren(title, strip);

  /** The open menu, or -1. */
  let current = -1;
  /** True while the right mouse button that opened the strip is still down. */
  let held = false;
  let openedWhileHeld = false;

  const entries: Entry[] = menus.map((menu, index) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = menu.title;
    button.setAttribute('role', 'menuitem');
    button.setAttribute('aria-haspopup', 'true');
    button.setAttribute('aria-expanded', 'false');

    const box = document.createElement('ul');
    box.className = 'menu-box';
    box.setAttribute('role', 'menu');
    box.hidden = true;

    const items: Entry['items'] = [];
    for (const item of menu.items) {
      const element = document.createElement('li');
      if (item === 'separator') {
        element.className = 'menu-box__sep';
        element.setAttribute('role', 'separator');
      } else {
        element.className = 'menu-box__item';
        element.setAttribute('role', 'menuitem');
        element.tabIndex = -1;
        element.append(typeof item.label === 'string' ? item.label : item.label());
        if (item.shortcut) {
          const key = document.createElement('span');
          key.className = 'menu-box__key';
          key.title = `Alt+${item.shortcut.toUpperCase()}`;
          const amiga = document.createElement('span');
          amiga.className = 'amiga-key';
          amiga.textContent = 'A';
          key.append(amiga, item.shortcut.toUpperCase());
          element.append(key);
        }
        element.addEventListener('click', () => choose(element, item));
        element.addEventListener('pointerenter', () => element.focus());
        element.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            choose(element, item);
          }
        });
        items.push({ element, item });
      }
      box.append(element);
    }

    button.addEventListener('pointerenter', () => openMenu(index));
    button.addEventListener('focus', () => openMenu(index));
    li.append(button, box);
    strip.append(li);
    return { button, box, items };
  });

  const isOpen = () => !strip.hidden;

  function openMenu(index: number): void {
    current = index;
    entries.forEach((entry, i) => {
      const open = i === index;
      entry.button.setAttribute('aria-expanded', String(open));
      entry.box.hidden = !open;
      if (!open) return;
      for (const { element, item } of entry.items) {
        element.setAttribute('aria-disabled', String(!(item.enabled?.() ?? true)));
        // The label is the first thing in the item; the shortcut behind it stays.
        if (typeof item.label === 'function') element.firstChild!.textContent = item.label();
      }
    });
    if (index >= 0 && held) openedWhileHeld = true;
  }

  function show(): void {
    title.hidden = true;
    strip.hidden = false;
  }

  /** Shows the strip with its first menu open, and keeps it until something is chosen. */
  function showSticky(): void {
    show();
    openMenu(0);
    entries[0]?.button.focus();
  }

  function close(): void {
    if (!isOpen()) return;
    openMenu(-1);
    strip.hidden = true;
    title.hidden = false;
    held = false;
    options.onClose?.();
  }

  function choose(element: HTMLElement, item: MenuItem): void {
    if (element.getAttribute('aria-disabled') === 'true') return;
    close();
    item.run();
  }

  title.addEventListener('click', showSticky);

  bar.addEventListener('keydown', (event) => {
    if (!isOpen()) return;
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      entries[(Math.max(current, 0) + step + entries.length) % entries.length]?.button.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const choices = (entries[current]?.items ?? [])
        .map((i) => i.element)
        .filter((el) => el.getAttribute('aria-disabled') !== 'true');
      const at = choices.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = at < 0 ? (step > 0 ? 0 : choices.length - 1) : (at + step + choices.length) % choices.length;
      choices[next]?.focus();
    }
  });

  // The right mouse button belongs to the menus, as on the Amiga.
  root.addEventListener('contextmenu', (event) => event.preventDefault());
  root.addEventListener('pointerdown', (event) => {
    if (event.button !== 2) return;
    held = true;
    openedWhileHeld = false;
    openMenu(-1);
    show();
  });
  document.addEventListener('pointerup', (event) => {
    if (event.button !== 2 || !held) return;
    held = false;
    const target = (event.target as Element | null)?.closest?.('.menu-box__item');
    const hit = entries.flatMap((e) => e.items).find((i) => i.element === target);
    if (hit) choose(hit.element, hit.item);
    else if (openedWhileHeld) close();
    else showSticky(); // a short right click: leave the menus up
  });

  // A press anywhere else puts the menus away.
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 2 && !bar.contains(event.target as Node)) close();
    },
    true,
  );

  document.addEventListener('keydown', (event) => {
    const item = findShortcut(menus, event);
    if (!item) return;
    event.preventDefault(); // also keeps Option+letter from typing a symbol
    close();
    item.run();
  });

  return {
    setTitle(text) {
      title.textContent = text;
    },
  };
}
