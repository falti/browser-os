import { machineNameProblem, machinePageAddress, suggestMachineName } from '../storage/machine';
import {
  cloneMachine,
  createMachine,
  deleteMachine,
  exportMachine,
  listMachines,
  machineSize,
  parseMachineFile,
  readMachine,
  renameMachine,
} from '../storage/machines';
import type { SysLog } from '../syslog';
import { usedSize } from './disk-usage';
import { createRequester } from './requester';
import { WindowManager, type ManagedWindow } from './window-manager';

/** What the hypervisor needs of the browser; the tests of its parts need none of it. */
export interface HypervisorHost {
  /** The address of the hypervisor's page, to build the machines' addresses from. */
  href: string;
  /** The machines running now, in any tab or frame. */
  running(): Promise<Set<string>>;
  /**
   * Opens an address in a tab named `target` (a tab of that name is reused) and returns a
   * handle on it, through which the tab can be brought forward later; null if the browser
   * gave none (a blocked popup).
   */
  openTab(address: string, target: string): Window | null;
  /** Asks the tab that runs `machine` to draw attention to itself, for a tab no handle reaches. */
  callAttention(machine: string): void;
  /** Hands a file to the user to keep. */
  download(fileName: string, text: string): void;
  /** Asks the user for a file and resolves with its text, or null when none was chosen. */
  pickFile(): Promise<string | null>;
  log?: SysLog;
}

interface Row {
  name: string;
  /** Characters kept, or null while unknown. */
  size: number | null;
}

/** How often the hypervisor asks which machines run. */
const POLL = 2000;
/** Every so many of those, it also reads the list and the sizes again. */
const SIZES_EVERY = 5;

/**
 * The hypervisor: a Workbench screen with a Machines window that lists every machine of this
 * browser and acts on the one selected: start it in a new tab or in a window here, make a new
 * one, clone, rename, export to a file, import from one, delete. A machine that runs cannot be
 * renamed or deleted; one in a window here runs in a frame of its own page, so it is a whole
 * machine with its own lock, and closing the window ends it.
 */
export function mountHypervisor(screen: HTMLElement, host: HypervisorHost): void {
  screen.className = 'wb-screen desktop';
  screen.innerHTML = `
    <div class="screenbar"><span class="screenbar__text">Browser OS Hypervisor</span></div>
    <main class="desktop__area"></main>`;
  const area = screen.querySelector<HTMLElement>('.desktop__area')!;
  const windows = new WindowManager(area, () => {}, host.log);

  let rows: Row[] = [];
  let running = new Set<string>();
  let selected: string | null = null;
  /** Machines running in a window of this screen. */
  const frames = new Map<string, ManagedWindow>();

  const view = document.createElement('div');
  view.className = 'hypervisor';
  // Static markup only; names and messages go in as text.
  view.innerHTML = `
    <div class="hypervisor__list" tabindex="0" role="listbox" aria-label="Machines">
      <table class="hypervisor__table"><thead><tr><th scope="col">Machine</th><th scope="col">State</th><th scope="col">Size</th></tr></thead><tbody></tbody></table>
    </div>
    <p class="hypervisor__status" role="status"></p>
    <div class="hypervisor__actions">
      <button class="btn btn--secondary" type="button" data-act="open">Open</button>
      <button class="btn btn--secondary" type="button" data-act="here">Open Here</button>
      <button class="btn btn--secondary" type="button" data-act="new">New...</button>
      <button class="btn btn--secondary" type="button" data-act="clone">Clone...</button>
      <button class="btn btn--secondary" type="button" data-act="rename">Rename...</button>
      <button class="btn btn--secondary" type="button" data-act="export">Export</button>
      <button class="btn btn--secondary" type="button" data-act="import">Import...</button>
      <button class="btn btn--secondary" type="button" data-act="delete">Delete...</button>
    </div>`;
  const list = view.querySelector<HTMLElement>('.hypervisor__list')!;
  const body = view.querySelector('tbody')!;
  const status = view.querySelector<HTMLElement>('.hypervisor__status')!;
  const button = (act: string) => view.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle('error', error);
  };
  const names = () => rows.map((row) => row.name);
  const isRunning = (name: string) => running.has(name) || frames.has(name);

  /** The row of each machine, kept from one drawing to the next so that a double click lands. */
  const rowElements = new Map<string, HTMLTableRowElement>();
  let emptyRow: HTMLTableRowElement | null = null;

  /** Brings the list up to date, changing the rows in place rather than making them anew. */
  const draw = () => {
    for (const [name, tr] of rowElements) {
      if (!rows.some((row) => row.name === name)) {
        tr.remove();
        rowElements.delete(name);
      }
    }
    rows.forEach((row, index) => {
      let tr = rowElements.get(row.name);
      if (!tr) {
        tr = document.createElement('tr');
        tr.className = 'hypervisor__row';
        tr.setAttribute('role', 'option');
        tr.dataset.name = row.name;
        for (let i = 0; i < 3; i++) tr.insertCell();
        rowElements.set(row.name, tr);
      }
      if (body.rows[index] !== tr) body.insertBefore(tr, body.rows[index] ?? null);
      tr.setAttribute('aria-selected', String(row.name === selected));
      const state = frames.has(row.name) ? 'running here' : running.has(row.name) ? 'running' : 'stopped';
      const size = row.size === null ? '...' : row.size === 0 ? 'new' : usedSize(row.size);
      [row.name, state, size].forEach((text, i) => {
        const cell = tr!.cells[i]!;
        if (cell.textContent !== text) cell.textContent = text;
      });
    });
    if (rows.length === 0 && !emptyRow) {
      emptyRow = body.insertRow();
      const cell = emptyRow.insertCell();
      cell.colSpan = 3;
      cell.textContent = 'No machines yet. New... makes one.';
    } else if (rows.length > 0 && emptyRow) {
      emptyRow.remove();
      emptyRow = null;
    }
    const chosen = selected !== null;
    const busy = chosen && isRunning(selected!);
    // Open also shows a machine that runs: its window here, its tab, or as near as the browser allows.
    button('open').disabled = !chosen;
    button('here').disabled = !chosen || busy;
    button('clone').disabled = !chosen;
    button('rename').disabled = !chosen || busy;
    button('export').disabled = !chosen;
    button('delete').disabled = !chosen || busy;
  };

  /** Reads which machines run; with `sizes`, also the list and what each keeps. */
  const refresh = async (sizes = false) => {
    running = await host.running();
    if (sizes) {
      const found = await listMachines();
      rows = found.map((name) => ({ name, size: rows.find((row) => row.name === name)?.size ?? null }));
      if (selected !== null && !found.includes(selected)) selected = null;
      draw();
      for (const row of rows) {
        try {
          row.size = machineSize(await readMachine(row.name));
        } catch {
          row.size = null;
        }
      }
    }
    draw();
  };

  const select = (name: string | null) => {
    selected = name;
    draw();
  };

  list.addEventListener('pointerdown', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.hypervisor__row');
    if (row?.dataset.name) select(row.dataset.name);
  });
  list.addEventListener('dblclick', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.hypervisor__row');
    if (row?.dataset.name) open(row.dataset.name);
  });
  list.addEventListener('keydown', (event) => {
    const all = names();
    if (all.length === 0) return;
    const at = selected === null ? -1 : all.indexOf(selected);
    if (event.key === 'ArrowDown') select(all[Math.min(all.length - 1, at + 1)]!);
    else if (event.key === 'ArrowUp') select(all[Math.max(0, at - 1)]!);
    else if (event.key === 'Enter' && selected !== null) open(selected);
    else if (event.key === 'Delete' && selected !== null) remove(selected);
    else return;
    event.preventDefault();
  });

  /** A requester in a window of its own. `onOk` returns a problem to keep it open. */
  const ask = (title: string, text: string, options: { value?: string; ok: string; onOk(value: string): string | void }) => {
    let win: ManagedWindow | undefined;
    const requester = createRequester({
      text,
      value: options.value,
      ok: options.ok,
      cancel: 'Cancel',
      onOk: (value) => {
        const problem = options.onOk(value);
        if (problem) return problem;
        win?.close();
      },
      onCancel: () => win?.close(),
    });
    const width = 420;
    const height = options.value === undefined ? 200 : 232;
    win = windows.open({
      title,
      content: requester.element,
      width,
      height,
      x: Math.max(0, (area.clientWidth - width) / 2),
      y: Math.max(0, (area.clientHeight - height) / 3),
      onFocus: requester.focus,
    });
  };

  /** A name typed into a requester, checked: null when it can be taken, else why not. */
  const newName = (value: string): { name: string; problem: string | null } => {
    const name = value.trim().toLowerCase();
    const problem = machineNameProblem(name) ?? (names().includes(name) ? `There is a machine "${name}" already` : null);
    return { name, problem };
  };

  /** Runs an operation, says how it went, and reads the list again. */
  const attempt = async (doing: string, work: () => Promise<string>) => {
    say(`${doing}...`);
    try {
      say(await work());
      host.log?.info('boot', `Hypervisor: ${doing}`);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), true);
      host.log?.warn('boot', `Hypervisor: ${doing} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    await refresh(true);
  };

  /** The tabs this hypervisor opened, by machine; through these it can bring a tab forward. */
  const tabs = new Map<string, Window>();

  /**
   * Opens a machine: one that is stopped in a new tab; one that runs is shown where it runs,
   * as far as a page may do that: its window here comes to the front, a tab this hypervisor
   * opened is switched to, and any other tab is asked to make its title blink.
   */
  const open = (name: string) => {
    const frame = frames.get(name);
    if (frame) {
      frame.activate();
      say(`"${name}" runs in the window in front.`);
      return;
    }
    const tab = tabs.get(name);
    if (isRunning(name)) {
      if (tab && !tab.closed) {
        tab.focus();
        say(`"${name}" runs in its tab; switched there.`);
      } else {
        host.callAttention(name);
        say(`"${name}" runs in a tab this hypervisor did not open. Its title blinks now: switch to it yourself.`);
      }
      return;
    }
    const opened = host.openTab(machinePageAddress(host.href, name), `bos-machine-${name}`);
    if (opened) tabs.set(name, opened);
    else tabs.delete(name);
    say(opened ? `"${name}" opens in a new tab.` : `The browser did not open a tab for "${name}"; it may block pop-ups here.`, !opened);
    // The new tab takes the machine's lock in a moment.
    setTimeout(() => void refresh(), 1000);
  };

  const openHere = (name: string) => {
    const frame = document.createElement('iframe');
    frame.className = 'hypervisor__frame';
    frame.title = `Machine ${name}`;
    frame.src = machinePageAddress(host.href, name);
    const content = document.createElement('div');
    content.className = 'hypervisor__machine';
    content.append(frame);
    const win = windows.open({
      title: name,
      content,
      width: Math.min(820, area.clientWidth),
      height: Math.min(640, area.clientHeight),
      onFocus: () => frame.focus(),
      onClose: () => {
        frames.delete(name);
        frame.remove();
        say(`"${name}" stopped.`);
        // The lock goes with the frame, a moment later.
        setTimeout(() => void refresh(true), 300);
      },
    });
    frames.set(name, win);
    say(`"${name}" runs in a window here; closing the window stops it.`);
    draw();
  };

  const remove = (name: string) => {
    if (isRunning(name)) {
      say(`"${name}" is running; close it before deleting it.`, true);
      return;
    }
    ask('Delete Machine', `Delete the machine "${name}" with all its disks and settings? This cannot be undone.`, {
      ok: 'Delete',
      onOk: () => {
        void attempt(`Deleting "${name}"`, async () => {
          // Asked again: it may have started since the question.
          if ((await host.running()).has(name)) throw new Error(`"${name}" started meanwhile; it was not deleted`);
          await deleteMachine(name);
          if (selected === name) selected = null;
          return `"${name}" is deleted.`;
        });
      },
    });
  };

  const actions: Record<string, () => void> = {
    open: () => selected && open(selected),
    here: () => selected && openHere(selected),
    new: () =>
      ask('New Machine', 'Name of the new machine:', {
        value: suggestMachineName('amiga', [...names(), 'amiga']),
        ok: 'Make',
        onOk: (value) => {
          const { name, problem } = newName(value);
          if (problem) return problem;
          void attempt(`Making "${name}"`, async () => {
            await createMachine(name, new Map());
            selected = name;
            return `"${name}" is made; its disks are filled when it first starts.`;
          });
        },
      }),
    clone: () => {
      const from = selected;
      if (!from) return;
      ask('Clone Machine', `Name of the copy of "${from}":`, {
        value: suggestMachineName(from, names()),
        ok: 'Clone',
        onOk: (value) => {
          const { name, problem } = newName(value);
          if (problem) return problem;
          void attempt(`Cloning "${from}" to "${name}"`, async () => {
            await cloneMachine(from, name);
            selected = name;
            return isRunning(from) ? `"${name}" is a copy of "${from}" as far as it was written; it is still running.` : `"${name}" is a copy of "${from}".`;
          });
        },
      });
    },
    rename: () => {
      const from = selected;
      if (!from) return;
      ask('Rename Machine', `New name for "${from}":`, {
        value: from,
        ok: 'Rename',
        onOk: (value) => {
          const { name, problem } = newName(value);
          if (problem) return problem;
          void attempt(`Renaming "${from}" to "${name}"`, async () => {
            if ((await host.running()).has(from)) throw new Error(`"${from}" started meanwhile; it was not renamed`);
            await renameMachine(from, name);
            selected = name;
            return `"${from}" is now "${name}".`;
          });
        },
      });
    },
    export: () => {
      const name = selected;
      if (!name) return;
      void attempt(`Exporting "${name}"`, async () => {
        host.download(`browser-os-${name}.json`, exportMachine(name, await readMachine(name)));
        return `"${name}" is exported to browser-os-${name}.json${isRunning(name) ? ' (as far as it was written; it is still running)' : ''}.`;
      });
    },
    import: () => {
      void host.pickFile().then((text) => {
        if (text === null) return;
        let file: ReturnType<typeof parseMachineFile>;
        try {
          file = parseMachineFile(text);
        } catch (e) {
          say(e instanceof Error ? e.message : String(e), true);
          return;
        }
        const wanted = file.machine ?? 'imported';
        ask('Import Machine', 'Name of the imported machine:', {
          value: names().includes(wanted) ? suggestMachineName(wanted, names()) : wanted,
          ok: 'Import',
          onOk: (value) => {
            const { name, problem } = newName(value);
            if (problem) return problem;
            void attempt(`Importing "${name}"`, async () => {
              await createMachine(name, file.data);
              selected = name;
              return `"${name}" is imported.`;
            });
          },
        });
      });
    },
    delete: () => selected && remove(selected),
  };
  view.querySelector('.hypervisor__actions')!.addEventListener('click', (event) => {
    const act = (event.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act) actions[act]?.();
  });

  const machinesWindow = windows.open({
    title: 'Machines',
    content: view,
    width: Math.min(560, area.clientWidth),
    height: Math.min(380, area.clientHeight),
    x: 24,
    y: 24,
    onFocus: () => list.focus(),
    canClose: () => false,
  });
  machinesWindow.activate();
  draw();
  void refresh(true);
  let polls = 0;
  setInterval(() => void refresh(++polls % SIZES_EVERY === 0), POLL);
}
