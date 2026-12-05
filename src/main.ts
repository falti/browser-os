import './styles/workbench-retro/tokens.css';
import './styles/workbench-retro/bundle.css';
import './styles/app.css';
import { createFileSystem } from './boot';
import { createTabsLink, Network } from './net';
import { Sound } from './sound';
import { createWebAudio } from './sound/web-audio';
import { IndexedDbStore } from './storage/indexeddb';
import {
  asksToShow,
  ATTENTION_CHANNEL,
  databaseName,
  hypervisorAddress,
  lockName,
  machineFromSearch,
  machineOfDatabase,
  machineOfLock,
  openMachineStore,
  suggestMachineName,
  wantsHypervisor,
} from './storage/machine';
import { LoggingBackend, SysLog } from './syslog';
import { mountDesktop } from './ui/desktop';
import { mountHypervisor } from './ui/hypervisor';
import { showMachineInUse } from './ui/machine-requester';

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

/** The machines that run in this browser now, and those that have disks; as far as the browser tells. */
async function knownMachines(locks: LockManager): Promise<{ running: Set<string>; existing: Set<string> }> {
  const running = new Set<string>();
  const existing = new Set<string>();
  try {
    const state = await locks.query();
    for (const lock of state.held ?? []) {
      const name = lock.name === undefined ? null : machineOfLock(lock.name);
      if (name) running.add(name);
    }
  } catch {
    // Not told: every name is offered.
  }
  try {
    for (const database of await indexedDB.databases()) {
      const name = database.name === undefined ? null : machineOfDatabase(database.name);
      if (name) existing.add(name);
    }
  } catch {
    // Some browsers cannot list databases; then nothing counts as existing.
  }
  return { running, existing };
}

/**
 * Takes the machine's lock and holds it for the life of the page, so that a machine runs in
 * one tab only: each tab keeps the disks in memory, and two would overwrite each other. If
 * another tab has the machine, this one offers to start another machine instead, and starts
 * this one by itself once that tab is closed.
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
      let free = false;
      let requester: { close(): void } | null = null;
      void knownMachines(locks).then(({ running, existing }) => {
        if (free) return;
        requester = showMachineInUse(screen, {
          machine,
          suggestion: suggestMachineName(machine, [...running, ...existing, machine]),
          href: location.href,
          running,
          existing,
          go: (address) => location.assign(address),
          hypervisor: hypervisorAddress(location.href),
          log,
        });
      });
      void locks.request(lockName(machine), () => {
        free = true;
        requester?.close();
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

/**
 * The hypervisor may ask this machine's tab to show itself. A page may not switch tabs, so it
 * asks the browser for the focus (which most refuse to a tab in the background) and makes its
 * title blink until the tab is looked at, or for ten seconds.
 */
function answerAttention(machine: string): void {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(ATTENTION_CHANNEL);
  let blinking: ReturnType<typeof setInterval> | undefined;
  channel.onmessage = (event: MessageEvent) => {
    if (!asksToShow(event.data, machine) || blinking !== undefined) return;
    window.focus();
    const title = document.title;
    let count = 0;
    const stop = () => {
      clearInterval(blinking);
      blinking = undefined;
      document.title = title;
    };
    blinking = setInterval(() => {
      count++;
      if (count > 20 || (document.visibilityState === 'visible' && count > 2)) stop();
      else document.title = count % 2 ? `*** ${machine} is here ***` : title;
    }, 500);
  };
}

/** Hands text to the user as a file to keep. */
function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Asks the user for a file; resolves with its text, or null when none was chosen. */
function pickFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) resolve(null);
      else file.text().then(resolve, () => resolve(null));
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/** The page as the hypervisor (`?hypervisor`): no machine of its own, a list of them all. */
function startHypervisor(): void {
  document.title = 'Browser OS: Hypervisor';
  const locks = navigator.locks as LockManager | undefined;
  mountHypervisor(screen, {
    href: location.href,
    running: async () => (locks ? (await knownMachines(locks)).running : new Set()),
    openTab: (address, target) => {
      // Not "noopener": the handle is what lets the hypervisor switch to the tab later. The
      // tab itself gets no way back to this page.
      const tab = window.open(address, target);
      if (tab) tab.opener = null;
      return tab;
    },
    callAttention: (machine) => {
      const channel = new BroadcastChannel(ATTENTION_CHANNEL);
      channel.postMessage({ type: 'show', machine });
      channel.close();
    },
    download,
    pickFile,
    log,
  });
  log.info('boot', 'Hypervisor ready');
  Object.assign(globalThis, { bos: { log } });
}

async function start(): Promise<void> {
  if (wantsHypervisor(location.search)) {
    startHypervisor();
    return;
  }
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
  answerAttention(machine);
  log.info('boot', 'Desktop ready');

  // For poking around from the browser console.
  Object.assign(globalThis, { bos: { fs, log, sound, machine, net } });
}

void start();
