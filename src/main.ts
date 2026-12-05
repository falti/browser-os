import './styles/workbench-retro/tokens.css';
import './styles/workbench-retro/bundle.css';
import './styles/app.css';
import { createFileSystem } from './boot';
import { createTabsLink, Network } from './net';
import { Sound } from './sound';
import { createWebAudio } from './sound/web-audio';
import { IndexedDbStore } from './storage/indexeddb';
import { databaseName, lockName, machineFromSearch, openMachineStore } from './storage/machine';
import { LoggingBackend, SysLog } from './syslog';
import { mountDesktop } from './ui/desktop';

const log = new SysLog();
log.info('boot', 'Browser OS 0.1 starting');
// Trouble in the page itself belongs in the log too.
window.addEventListener('error', (event) => log.error('js', event.message));
window.addEventListener('unhandledrejection', (event) => log.error('js', `Unhandled rejection: ${event.reason}`));

const screen = document.getElementById('screen')!;

/** A few lines on the bare screen, before or instead of the desktop. */
function say(...lines: string[]): void {
  const box = document.createElement('div');
  box.className = 'boot-message';
  for (const line of lines) box.appendChild(document.createElement('p')).textContent = line;
  screen.replaceChildren(box);
}

/**
 * Takes the machine's lock and holds it for the life of the page, so that a machine runs in
 * one tab only: each tab keeps the disks in memory, and two would overwrite each other. If
 * another tab has the machine, this one says so and starts once that tab is closed.
 */
function holdMachine(machine: string): Promise<void> {
  const locks = navigator.locks as LockManager | undefined;
  if (!locks) {
    log.warn('boot', 'This browser has no Web Locks: nothing keeps a second tab off this machine');
    return Promise.resolve();
  }
  const forever = () => new Promise<never>(() => {});
  return new Promise((resolve) => {
    void locks.request(lockName(machine), { ifAvailable: true }, (lock) => {
      if (lock) {
        resolve();
        return forever();
      }
      log.info('boot', `Machine ${machine} runs in another tab; waiting for it to close`);
      say(
        `The machine "${machine}" is running in another tab.`,
        'It starts here as soon as that tab is closed.',
        'To run another machine at the same time, add ?machine=<name> to the address.',
      );
      void locks.request(lockName(machine), () => {
        resolve();
        return forever();
      });
      return undefined;
    });
  });
}

/** The localStorage of older versions, if the page may read it. */
function legacyStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

async function start(): Promise<void> {
  const { name: machine, problem } = machineFromSearch(location.search);
  if (problem) log.warn('boot', problem);
  if (machine !== 'default') document.title = `Browser OS: ${machine}`;
  await holdMachine(machine);
  log.info('boot', `Machine ${machine}`);

  let store: IndexedDbStore;
  try {
    store = await IndexedDbStore.open(databaseName(machine));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    log.error('storage', `Cannot open the disks: ${reason}`);
    say('Browser OS cannot start: the browser does not let it keep its disks (IndexedDB).', reason);
    return;
  }
  const { backend, migrated } = await openMachineStore(machine, store, legacyStorage(), (e) =>
    log.error('storage', `Writing to IndexedDB failed: ${e instanceof Error ? e.message : String(e)}`),
  );
  if (migrated > 0) log.info('storage', `Moved ${migrated} keys from localStorage into machine ${machine}`);
  // Hand the last changes over while the page can still do so.
  window.addEventListener('pagehide', () => void backend.flush());

  // One store for the disks, for what the desktop remembers about its windows and for the
  // settings; what is written to it shows in the log.
  const storage = new LoggingBackend(backend, log);
  const fs = createFileSystem(storage, log);
  // Sound is made in the page, by Web Audio; the switch and the volume are kept with the rest.
  const sound = new Sound({ backend: createWebAudio(), store: storage, log });
  // A restart (after a factory reset) waits until the store has taken every change.
  const restart = () => void backend.flush().then(() => location.reload());
  // The network: the other machines of this browser, each in its own tab.
  const net = new Network(machine, { log });
  if (typeof BroadcastChannel === 'function') net.attach(createTabsLink());
  else log.warn('net', 'This browser has no BroadcastChannel: only this machine is reachable');
  mountDesktop(screen, fs, storage, log, restart, sound, machine, net);
  log.info('boot', 'Desktop ready');

  // For poking around from the browser console.
  Object.assign(globalThis, { bos: { fs, log, sound, machine, net } });
}

void start();
