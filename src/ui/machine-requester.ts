import { machineAddress, machineNameProblem } from '../storage/machine';
import type { SysLog } from '../syslog';
import { WindowManager } from './window-manager';

export interface MachineInUseOptions {
  /** The machine that runs in another tab. */
  machine: string;
  /** A free name to offer. */
  suggestion: string;
  /** The address of this page, to build the new one from. */
  href: string;
  /** Machines running now, in this browser. */
  running: ReadonlySet<string>;
  /** Machines that have disks already. */
  existing: ReadonlySet<string>;
  /** Goes to an address; the page then starts anew. */
  go(address: string): void;
  /** The address of the hypervisor, where all machines are listed. */
  hypervisor: string;
  log?: SysLog;
}

/** What the requester says about a name: why it cannot be taken, or what starting it means. */
export function describeChoice(name: string, options: Pick<MachineInUseOptions, 'machine' | 'running' | 'existing'>): { problem: string | null; note: string } {
  const problem = machineNameProblem(name);
  if (problem) return { problem, note: '' };
  if (name === options.machine || options.running.has(name)) return { problem: `"${name}" is running in another tab too`, note: '' };
  if (options.existing.has(name)) return { problem: null, note: `Starts the machine "${name}" as it was left.` };
  return { problem: null, note: `Starts a new machine "${name}" with fresh disks.` };
}

/**
 * The screen of a tab whose machine runs in another tab: an empty Workbench with a requester
 * that offers to start another machine here instead, under a name the user may change, both
 * as a link and as a button. The tab goes on waiting meanwhile; `close()` takes it all away
 * when the machine has become free and starts here after all.
 */
export function showMachineInUse(screen: HTMLElement, options: MachineInUseOptions): { close(): void } {
  screen.className = 'wb-screen desktop';
  screen.innerHTML = `
    <div class="screenbar"><span class="screenbar__text">Browser OS</span></div>
    <main class="desktop__area"></main>`;
  const area = screen.querySelector<HTMLElement>('.desktop__area')!;
  const windows = new WindowManager(area, () => {}, options.log);

  const form = document.createElement('form');
  form.className = 'requester-view machine-requester';
  // Static markup only; names and addresses go in as text.
  form.innerHTML = `
    <p class="machine-requester__busy"></p>
    <p>Start another machine in this tab instead:</p>
    <label class="machine-requester__field">Name <input class="gt-string" type="text" autocomplete="off" spellcheck="false" maxlength="32"></label>
    <p class="error" role="alert" hidden></p>
    <p class="machine-requester__note"></p>
    <p class="machine-requester__address"><a class="about__link"></a></p>
    <p class="machine-requester__wait"></p>
    <p>All machines: <a class="about__link machine-requester__hypervisor">Hypervisor</a></p>
    <div class="requester__actions"><button class="btn btn--primary" type="submit">Start</button></div>`;
  const input = form.querySelector('input')!;
  const error = form.querySelector<HTMLElement>('.error')!;
  const note = form.querySelector<HTMLElement>('.machine-requester__note')!;
  const link = form.querySelector('a')!;
  const start = form.querySelector<HTMLButtonElement>('button')!;
  form.querySelector('.machine-requester__busy')!.textContent = `The machine "${options.machine}" is already running in another tab. A machine runs in one tab at a time.`;
  form.querySelector('.machine-requester__wait')!.textContent = `Or wait: "${options.machine}" starts here by itself when the other tab is closed.`;
  input.value = options.suggestion;
  form.querySelector<HTMLAnchorElement>('.machine-requester__hypervisor')!.href = options.hypervisor;

  const chosen = () => input.value.trim().toLowerCase();
  const refresh = () => {
    const name = chosen();
    const { problem, note: text } = describeChoice(name, options);
    error.hidden = problem === null;
    error.textContent = problem ?? '';
    note.textContent = text;
    start.disabled = problem !== null;
    if (problem === null) {
      const address = machineAddress(options.href, name);
      link.href = address;
      link.textContent = address;
      link.removeAttribute('aria-disabled');
    } else {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
    }
  };
  input.addEventListener('input', refresh);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = chosen();
    if (describeChoice(name, options).problem === null) options.go(machineAddress(options.href, name));
  });
  refresh();

  const width = 500;
  const height = 420;
  const win = windows.open({
    title: 'Machine in use',
    content: form,
    width,
    height,
    x: Math.max(0, Math.round((area.clientWidth - width) / 2)),
    y: Math.max(0, Math.round((area.clientHeight - height) / 3)),
    onFocus: () => {
      if (document.activeElement !== input) {
        input.focus();
        input.select();
      }
    },
    // It is the only way on, so it stays.
    canClose: () => false,
  });
  win.activate();

  return {
    close: () => {
      win.close();
      screen.replaceChildren();
      screen.className = '';
    },
  };
}
