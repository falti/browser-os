/** From chatter to trouble. A viewer picks the lowest level it wants to see. */
export const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LEVELS)[number];

export interface LogEntry {
  /** Counts up from 1 for as long as the page lives; gaps never occur, clearing does not reset it. */
  seq: number;
  /** Milliseconds since 1970. */
  time: number;
  level: LogLevel;
  /** The part of the system that reports: "boot", "storage", "fs", "shell", "wm", "js". */
  source: string;
  message: string;
}

export interface SysLogOptions {
  /** How many entries are kept; older ones are dropped. */
  capacity?: number;
  now?: () => number;
}

/**
 * The system log: every layer reports here what it does, the last `capacity` entries are
 * kept in memory, and listeners get each entry the moment it is made. It depends on nothing,
 * so any layer may use it; it lives only as long as the page.
 */
export class SysLog {
  private readonly kept: LogEntry[] = [];
  private readonly listeners = new Set<(entry: LogEntry) => void>();
  private readonly capacity: number;
  private readonly now: () => number;
  private seq = 0;

  constructor(options: SysLogOptions = {}) {
    this.capacity = options.capacity ?? 1000;
    this.now = options.now ?? Date.now;
  }

  add(level: LogLevel, source: string, message: string): LogEntry {
    const entry: LogEntry = { seq: ++this.seq, time: this.now(), level, source, message };
    this.kept.push(entry);
    if (this.kept.length > this.capacity) this.kept.shift();
    for (const listener of [...this.listeners]) {
      try {
        listener(entry);
      } catch {
        // A broken viewer must not break what was being logged.
      }
    }
    return entry;
  }

  debug(source: string, message: string): void {
    this.add('debug', source, message);
  }

  info(source: string, message: string): void {
    this.add('info', source, message);
  }

  warn(source: string, message: string): void {
    this.add('warn', source, message);
  }

  error(source: string, message: string): void {
    this.add('error', source, message);
  }

  /** The entries kept, oldest first. */
  entries(): LogEntry[] {
    return [...this.kept];
  }

  clear(): void {
    this.kept.length = 0;
  }

  /** Calls `listener` for every entry from now on. Returns the function that ends that. */
  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** True when an entry of `level` is at least as serious as `minimum`. */
export function atLeast(level: LogLevel, minimum: LogLevel): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(minimum);
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** "10:02:11.042", in local time. */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** One entry as a line of text: "10:02:11.042 info  fs       write Work:Notes (12 chars)". */
export function formatEntry(entry: LogEntry): string {
  return `${formatTime(entry.time)} ${entry.level.padEnd(5)} ${entry.source.padEnd(8)} ${entry.message}`;
}
