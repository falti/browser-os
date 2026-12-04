import { FsError, type FileSystem } from '../fs';
import { STARTUP_SEQUENCE } from '../seed';
import { Shell, ShellError } from '../shell';
import { createAboutView } from './about';
import { baseName, childPath, nameProblem, parentPath, samePath, type DrawerEntry } from './drawer-model';
import { createDrawerView, type DrawerView } from './drawer-view';
import { createIcon, IconSelection } from './icon';
import { mountMenuBar, type Menu } from './menu';
import { createRequester, type RequesterOptions } from './requester';
import { createShellView } from './shell-view';
import { createTextView } from './viewer';
import { WindowManager, type ManagedWindow } from './window-manager';

/** Also what stops a Startup-Sequence that says "newshell" from opening windows forever. */
const MAX_SHELLS = 8;

/** Builds the screen: the title bar with its menus, the desktop with its icons, and a first Shell. */
export function mountDesktop(root: HTMLElement, fs: FileSystem): void {
  root.className = 'wb-screen desktop';
  root.innerHTML = `
    <div class="screenbar"></div>
    <main class="desktop__area"><div class="wb-icons desktop__icons"></div></main>`;
  const area = root.querySelector<HTMLElement>('.desktop__area')!;
  const windows = new WindowManager(area);
  const selection = new IconSelection();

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
    const view = createShellView(shell, { onCommand: update });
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

  /** Opens a requester in the middle of the desktop. It closes on Cancel, or when onOk has no complaint. */
  const ask = (title: string, options: Omit<RequesterOptions, 'onCancel'>) => {
    let win: ManagedWindow | undefined;
    const view = createRequester({
      ...options,
      onOk: (value) => {
        let problem: string | void;
        try {
          problem = options.onOk(value);
        } catch (e) {
          if (!(e instanceof FsError)) throw e;
          problem = e.message;
        }
        if (problem) return problem;
        win?.close();
        update();
      },
      onCancel: () => win?.close(),
    });
    const width = 400;
    const height = options.value === undefined ? 200 : 232;
    win = windows.open({
      title,
      content: view.element,
      width,
      height,
      x: Math.max(0, (area.clientWidth - width) / 2),
      y: Math.max(0, (area.clientHeight - height) / 3),
      onFocus: view.focus,
    });
  };

  const tell = (title: string, text: string) => ask(title, { text, onOk: () => {} });

  /** Runs something that reads the disks; a failure is shown in a requester. */
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
      tell('Workbench', e.message);
    }
  };

  /** The open drawer windows. */
  const drawers = new Map<ManagedWindow, DrawerView>();

  /** Opens the window of a drawer; a drawer that is open already comes to the front. */
  const openDrawer = (path: string) =>
    attempt(() => {
      const real = fs.realPath(path);
      for (const [win, view] of drawers) {
        if (samePath(view.path, real)) {
          win.activate();
          return;
        }
      }
      const view = createDrawerView(fs, real, selection, openEntry);
      const win = windows.open({
        title: real,
        content: view.element,
        width: 440,
        height: 280,
        onFocus: view.focus,
        onClose: () => drawers.delete(win),
      });
      drawers.set(win, view);
    });

  const openFile = (path: string) =>
    attempt(() => {
      const view = createTextView(fs.readFile(path));
      windows.open({ title: baseName(path), content: view.element, width: 560, height: 360, onFocus: view.focus });
    });

  function openEntry(entry: DrawerEntry): void {
    if (entry.kind === 'drawer') openDrawer(entry.path);
    else openFile(entry.path);
  }

  /** The drawer in the active window, if that is a drawer window. */
  const activeDrawer = () => {
    const win = windows.activeWindow;
    return (win && drawers.get(win)) || null;
  };

  /** The selected icon, if it stands for a file or drawer that can be renamed and deleted. */
  const selectedEntry = () => {
    const target = selection.target;
    return target?.path !== undefined && target.kind !== 'disk' ? { ...target, path: target.path } : null;
  };

  const newDrawer = () => {
    const drawer = activeDrawer();
    if (!drawer) return;
    ask('New Drawer', {
      text: `Name of the new drawer in ${drawer.path}`,
      value: 'Unnamed',
      cancel: 'Cancel',
      onOk: (name) => nameProblem(name) ?? fs.makeDir(childPath(drawer.path, name.trim())),
    });
  };

  const openParent = () => {
    const drawer = activeDrawer();
    const parent = drawer && parentPath(drawer.path);
    if (parent) openDrawer(parent);
  };

  const renameSelected = () => {
    const entry = selectedEntry();
    if (!entry) return;
    ask('Rename', {
      text: `New name for "${entry.label}"`,
      value: entry.label,
      cancel: 'Cancel',
      onOk: (name) => nameProblem(name) ?? fs.rename(entry.path, childPath(parentPath(entry.path)!, name.trim())),
    });
  };

  const deleteSelected = () => {
    const entry = selectedEntry();
    if (!entry) return;
    const what = entry.kind === 'drawer' ? `the drawer "${entry.label}" and everything in it` : `"${entry.label}"`;
    ask('Delete', {
      text: `Delete ${what}? This cannot be undone.`,
      ok: 'Delete',
      cancel: 'Cancel',
      onOk: () => fs.remove(entry.path, { recursive: true }),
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
        { label: 'New Drawer...', enabled: () => activeDrawer() !== null, run: newDrawer },
        { label: 'Open Parent', enabled: () => parentPath(activeDrawer()?.path ?? 'x:') !== null, run: openParent },
        'separator',
        { label: 'Zoom', shortcut: 'Z', enabled: hasActive, run: () => windows.zoomActive() },
        { label: 'To front or back', shortcut: 'B', enabled: hasActive, run: () => windows.changeActiveDepth() },
        { label: 'Close', shortcut: 'K', enabled: hasActive, run: () => windows.closeActive() },
        'separator',
        { label: 'Clean up', enabled: () => windows.count > 0, run: () => windows.cleanUp() },
      ],
    },
    {
      title: 'Icons',
      items: [
        { label: 'Open', shortcut: 'O', enabled: () => selection.target !== null, run: () => selection.target?.open() },
        { label: 'Rename...', shortcut: 'R', enabled: () => selectedEntry() !== null, run: renameSelected },
        { label: 'Delete...', shortcut: 'D', enabled: () => selectedEntry() !== null, run: deleteSelected },
      ],
    },
  ];
  const menuBar = mountMenuBar(root, root.querySelector<HTMLElement>('.screenbar')!, menus, {
    onClose: () => windows.focusActive(),
  });

  /** Brings the screen in line with the disks: the free space and every open drawer window. */
  function update(): void {
    const free = fs
      .volumes()
      .map((v) => `${v.name}: ${(v.free / (1024 * 1024)).toFixed(1)} MB`)
      .join('   ');
    menuBar.setTitle(`Browser OS 0.1   Free: ${free}`);
    // A drawer that was deleted or renamed takes its window with it.
    for (const [win, view] of [...drawers]) {
      if (!view.refresh()) win.close();
    }
  }
  // Another tab changed the disks.
  window.addEventListener('storage', update);

  // The desktop's own icons: one for each disk, and the Shell.
  const icons = root.querySelector<HTMLElement>('.desktop__icons')!;
  for (const volume of fs.volumes()) {
    const path = `${volume.name}:`;
    icons.append(createIcon({ kind: 'disk', label: volume.name, path, open: () => openDrawer(path) }, selection));
  }
  icons.append(createIcon({ kind: 'shell', label: 'Shell', open: openShell }, selection));
  // A press on the bare desktop selects nothing.
  area.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && (event.target === area || event.target === icons)) selection.clear();
  });

  update();
  openShell();
}
