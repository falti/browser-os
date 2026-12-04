import type { FileSystem } from '../fs';
import { STARTUP_SEQUENCE } from '../seed';
import { Shell, ShellError } from '../shell';
import { createAboutView } from './about';
import { mountMenuBar, type Menu } from './menu';
import { createShellView } from './shell-view';
import { WindowManager, type ManagedWindow } from './window-manager';

/** Also what stops a Startup-Sequence that says "newshell" from opening windows forever. */
const MAX_SHELLS = 8;

// A terminal in the design system's pixel style: black screen, a prompt and an orange cursor.
const SHELL_ICON = `<svg viewBox="0 0 24 20" aria-hidden="true"><rect x="2" y="2" width="20" height="16" stroke-width="1" style="fill:var(--text);stroke:var(--text)"/><rect x="4" y="5" width="2" height="2" style="fill:var(--surface)"/><rect x="6" y="7" width="2" height="2" style="fill:var(--surface)"/><rect x="4" y="9" width="2" height="2" style="fill:var(--surface)"/><rect x="10" y="13" width="6" height="2" style="fill:var(--accent)"/></svg>`;

/** Builds the screen: the title bar with its menus, the desktop with its icons, and a first Shell. */
export function mountDesktop(root: HTMLElement, fs: FileSystem): void {
  root.className = 'wb-screen desktop';
  root.innerHTML = `
    <div class="screenbar"></div>
    <main class="desktop__area"><div class="wb-icons desktop__icons"><button class="wb-icon" type="button" aria-pressed="false" title="Double-click to open">${SHELL_ICON}<span class="wb-icon__label">Shell</span></button></div></main>`;
  const area = root.querySelector<HTMLElement>('.desktop__area')!;
  const shellIcon = root.querySelector<HTMLElement>('.wb-icon')!;
  const windows = new WindowManager(area);

  /** Process numbers in use; a closed Shell's number is handed out again, as on the Amiga. */
  const processes = new Set<number>();

  /** Opens a Shell window, or returns false when there are too many already. */
  const openShell = (): boolean => {
    if (processes.size >= MAX_SHELLS) return false;
    let process = 1;
    while (processes.has(process)) process++;
    processes.add(process);

    let win: ManagedWindow | undefined;
    const shell = new Shell(fs, {
      cwd: 'Work:',
      process,
      host: {
        newShell: () => {
          if (!openShell()) throw new ShellError('Too many Shells');
        },
        exit: () => win?.close(),
      },
    });
    const view = createShellView(shell, { onCommand: showFreeSpace });
    win = windows.open({
      title: 'Shell',
      content: view.element,
      width: 720,
      height: 440,
      onFocus: view.focus,
      onClose: () => processes.delete(process),
    });
    if (fs.exists(STARTUP_SEQUENCE)) view.run(`execute "${STARTUP_SEQUENCE}"`);
    return true;
  };

  /** The About window; asking again brings the open one to the front. */
  let about: ManagedWindow | undefined;
  const openAbout = () => {
    if (about) {
      about.activate();
      return;
    }
    const view = createAboutView(fs, () => about?.close());
    about = windows.open({
      title: 'About',
      content: view.element,
      width: 440,
      height: 384,
      onFocus: view.focus,
      onClose: () => {
        about = undefined;
      },
    });
  };

  const hasActive = () => windows.hasActive;
  const menus: Menu[] = [
    {
      title: 'Workbench',
      items: [
        { label: 'New Shell', shortcut: 'S', enabled: () => processes.size < MAX_SHELLS, run: openShell },
        { label: 'About...', run: openAbout },
      ],
    },
    {
      title: 'Window',
      items: [
        { label: 'Zoom', shortcut: 'Z', enabled: hasActive, run: () => windows.zoomActive() },
        { label: 'To front or back', shortcut: 'B', enabled: hasActive, run: () => windows.changeActiveDepth() },
        { label: 'Close', shortcut: 'K', enabled: hasActive, run: () => windows.closeActive() },
        'separator',
        { label: 'Clean up', enabled: () => windows.count > 0, run: () => windows.cleanUp() },
      ],
    },
  ];
  const menuBar = mountMenuBar(root, root.querySelector<HTMLElement>('.screenbar')!, menus, {
    onClose: () => windows.focusActive(),
  });

  function showFreeSpace(): void {
    const free = fs
      .volumes()
      .map((v) => `${v.name}: ${(v.free / (1024 * 1024)).toFixed(1)} MB`)
      .join('   ');
    menuBar.setTitle(`Browser OS 0.1   Free: ${free}`);
  }

  // One click selects an icon, a double click opens it. The keyboard and a finger open at once.
  let pointerType = 'mouse';
  shellIcon.addEventListener('pointerdown', (event) => {
    pointerType = event.pointerType;
  });
  shellIcon.addEventListener('click', (event) => {
    const opens = event.detail === 0 || event.detail >= 2 || pointerType === 'touch';
    shellIcon.setAttribute('aria-pressed', String(!opens));
    if (opens) openShell();
  });
  area.addEventListener('pointerdown', (event) => {
    if (!shellIcon.contains(event.target as Node)) shellIcon.setAttribute('aria-pressed', 'false');
  });

  showFreeSpace();
  openShell();
}
