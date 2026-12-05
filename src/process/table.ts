import type { SysLog } from '../syslog';

/**
 * What a process is: the Workbench itself, a Shell, a program of either kind, a compilation,
 * work of the language model, or a network tool.
 */
export type ProcessKind = 'workbench' | 'shell' | 'js' | 'wasm' | 'compile' | 'ask' | 'do' | 'ping' | 'talk';

/**
 * What a process does just now, as far as the system can see it from outside: waiting in one
 * of its system calls, or running. A program that sleeps does so inside its sandbox and is
 * shown as running.
 */
export type ProcessState = 'running' | 'input' | 'window' | 'sound' | 'ai' | 'net' | 'child';

/** One line of the process table, as plain data. */
export interface ProcessInfo {
  pid: number;
  kind: ProcessKind;
  /** The command line, or what stands for one. */
  command: string;
  /** The number of the Shell the process runs in (a Shell's own number; 0 for the Workbench). */
  shell: number;
  /** When it started, in milliseconds since 1970. */
  started: number;
  state: ProcessState;
  /** System calls made so far (programs only). */
  calls: number;
  /** Lines it printed so far, as its Shell window counts them (`printed()`). */
  lines: number;
  /** Windows of its own it has open now (programs only). */
  windows: number;
  /** Sound channels it has tunes on now (programs only). */
  channels: number;
}

/** What a waiting system call shows a process as; calls that are not here are not waits. */
function waitOf(call: string, args: readonly unknown[]): ProcessState | null {
  if (call === 'input') return 'input';
  if (call === 'win.event') return 'window';
  if (call === 'sound.play' && args[2] === true) return 'sound';
  if (call === 'ai.ask') return 'ai';
  return null;
}

/** Which wait wins when a process waits for several things at once. */
const STATE_ORDER: ProcessState[] = ['input', 'window', 'ai', 'net', 'sound', 'child'];

/** A process's own handle on its line in the table. Everything after `end()` is ignored. */
export interface ProcessEntry {
  readonly pid: number;
  /** How the process is stopped: the same way as Ctrl+C in its Shell. Until then, kill does nothing. */
  setStopper(stop: (reason: string) => void): void;
  /** A system call begins; returns what to call when its answer has gone back. */
  call(name: string, args: readonly unknown[]): () => void;
  /** A wait that is not a system call: the compiler's work, a question to the model. */
  wait(state: ProcessState): () => void;
  /** What the process shows as its command from now on (a Shell: its current directory). */
  setCommand(command: string): void;
  /** The process printed so many lines. */
  printed(lines?: number): void;
  setWindows(count: number): void;
  /** A tune began on a channel; returns what to call when it is over. */
  sounding(channel: number): () => void;
  /** The process is over; with a text, why it failed or was stopped. */
  end(error?: string): void;
}

interface Line {
  info: ProcessInfo;
  waits: Map<ProcessState, number>;
  sounds: Map<number, number>;
  stop: ((reason: string) => void) | null;
}

const MAX_COMMAND = 200;

/**
 * The list of everything that runs: the Workbench, Shells, programs, compilations, answers of
 * the language model.
 * DOM-free. Process numbers count up from 1 and are not handed out again while the page lives,
 * so a number never names a different process than the one it was read for. Starts and ends
 * are reported to the system log as `proc`.
 */
export class ProcessTable {
  private readonly lines = new Map<number, Line>();
  private readonly listeners = new Set<() => void>();
  private nextPid = 1;
  private readonly now: () => number;
  private readonly log: SysLog | undefined;

  constructor(options: { log?: SysLog; now?: () => number } = {}) {
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  /** Enters a process that has just started. */
  start(what: { kind: ProcessKind; command: string; shell: number }): ProcessEntry {
    const pid = this.nextPid++;
    const tidy = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_COMMAND);
    const command = tidy(what.command);
    const line: Line = {
      info: { pid, kind: what.kind, command, shell: what.shell, started: this.now(), state: 'running', calls: 0, lines: 0, windows: 0, channels: 0 },
      waits: new Map(),
      sounds: new Map(),
      stop: null,
    };
    this.lines.set(pid, line);
    this.log?.info('proc', `[${pid}] start ${command}${what.shell > 0 && what.kind !== 'shell' ? ` (Shell ${what.shell})` : ''}`);
    this.changed();

    const live = () => this.lines.get(pid) === line;
    const update = (change: () => void) => {
      if (!live()) return;
      change();
      this.changed();
    };
    const waiting = (state: ProcessState) => {
      let over = false;
      update(() => {
        line.waits.set(state, (line.waits.get(state) ?? 0) + 1);
        this.restate(line);
      });
      return () => {
        if (over) return;
        over = true;
        update(() => {
          const left = (line.waits.get(state) ?? 1) - 1;
          if (left > 0) line.waits.set(state, left);
          else line.waits.delete(state);
          this.restate(line);
        });
      };
    };
    const nothing = () => {};

    return {
      pid,
      setStopper: (stop) => {
        if (live()) line.stop = stop;
      },
      call: (name, args) => {
        update(() => line.info.calls++);
        const state = waitOf(name, args);
        return state ? waiting(state) : nothing;
      },
      wait: (state) => waiting(state),
      setCommand: (text) => update(() => (line.info.command = tidy(text))),
      printed: (count = 1) => update(() => (line.info.lines += count)),
      setWindows: (count) => update(() => (line.info.windows = count)),
      sounding: (channel) => {
        let over = false;
        update(() => {
          line.sounds.set(channel, (line.sounds.get(channel) ?? 0) + 1);
          line.info.channels = line.sounds.size;
        });
        return () => {
          if (over) return;
          over = true;
          update(() => {
            const left = (line.sounds.get(channel) ?? 1) - 1;
            if (left > 0) line.sounds.set(channel, left);
            else line.sounds.delete(channel);
            line.info.channels = line.sounds.size;
          });
        };
      },
      end: (error) => {
        if (!live()) return;
        this.lines.delete(pid);
        if (error === undefined) this.log?.info('proc', `[${pid}] ${line.info.command} ended`);
        else this.log?.warn('proc', `[${pid}] ${line.info.command} ended: ${error}`);
        this.changed();
      },
    };
  }

  /** Every process, oldest first, as copies. */
  list(): ProcessInfo[] {
    return [...this.lines.values()].map((line) => ({ ...line.info }));
  }

  get(pid: number): ProcessInfo | undefined {
    const line = this.lines.get(pid);
    return line && { ...line.info };
  }

  get size(): number {
    return this.lines.size;
  }

  /**
   * Stops a process the way Ctrl+C in its Shell does. False when there is no such process.
   * The process leaves the table when its Shell has seen it end, which may be at once.
   */
  kill(pid: number, reason = '*** Break'): boolean {
    const line = this.lines.get(pid);
    if (!line) return false;
    this.log?.info('proc', `[${pid}] kill ${line.info.command} (${reason})`);
    line.stop?.(reason);
    return true;
  }

  /** Calls `listener` after every change of the table. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private restate(line: Line): void {
    line.info.state = STATE_ORDER.find((state) => line.waits.has(state)) ?? 'running';
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** How a state is worded in `ps` and the Process Monitor. */
export const STATE_NAMES: Record<ProcessState, string> = {
  running: 'running',
  input: 'input',
  window: 'window',
  sound: 'sound',
  ai: 'thinking',
  net: 'network',
  child: 'waiting',
};
