import type { FileSystem } from '../fs';
import { STARTUP_SEQUENCE } from '../seed';
import { Shell } from '../shell';
import { createShellWindow } from './shell-window';

/** Builds the screen: the title bar and, for now, one Shell window on the desktop. */
export function mountDesktop(root: HTMLElement, fs: FileSystem): Shell {
  root.className = 'wb-screen desktop';
  root.innerHTML = `
    <div class="screenbar"><span class="screenbar__text"></span></div>
    <main class="desktop__area"></main>`;
  const title = root.querySelector<HTMLElement>('.screenbar__text')!;
  const area = root.querySelector<HTMLElement>('.desktop__area')!;

  const showFreeSpace = () => {
    const free = fs
      .volumes()
      .map((v) => `${v.name}: ${(v.free / (1024 * 1024)).toFixed(1)} MB`)
      .join('   ');
    title.textContent = `Browser OS 0.1   Free: ${free}`;
  };

  const shell = new Shell(fs, { cwd: 'Work:' });
  const shellWindow = createShellWindow(shell, { onCommand: showFreeSpace, startup: STARTUP_SEQUENCE });
  area.append(shellWindow);
  showFreeSpace();
  shellWindow.querySelector('input')?.focus();
  return shell;
}
