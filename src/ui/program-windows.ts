import { SyscallError, type Gadget, type WindowEvent, type WindowHost, type WindowSpec } from '../process';

/** A window on the screen, as far as a program's side of it needs to know. */
export interface Surface {
  setContent(content: Gadget[]): void;
  setTitle(title: string): void;
  /** Takes the window from the screen. `onClosed` is told, as for a close by the user. */
  close(): void;
}

/** Puts a window on the screen. `onEvent` gets what happens in it, `onClosed` that it is gone. */
export type SurfaceOpener = (spec: WindowSpec, onEvent: (event: WindowEvent) => void, onClosed: () => void) => Surface;

/** How many windows one program may have open at a time. */
export const MAX_PROGRAM_WINDOWS = 4;
/** How many events wait for a program that does not ask for them; further ones are dropped. */
const MAX_WAITING_EVENTS = 64;

interface Entry {
  surface: Surface;
  events: WindowEvent[];
  /** The program's pending wait for the next event. */
  waiter: ((event: WindowEvent) => void) | null;
}

/**
 * The windows of one running program, DOM-free: their numbers, the events that wait for the
 * program, and the limits. The user stays in charge: a window can always be closed with its
 * close gadget, and the program only hears of it.
 */
export class ProgramWindows implements WindowHost {
  private readonly entries = new Map<number, Entry>();
  private nextId = 1;

  constructor(private readonly openSurface: SurfaceOpener) {}

  get count(): number {
    return this.entries.size;
  }

  open(spec: WindowSpec): number {
    if (this.entries.size >= MAX_PROGRAM_WINDOWS) throw new SyscallError('Too many windows');
    const id = this.nextId++;
    const surface = this.openSurface(
      spec,
      (event) => this.emit(id, event),
      () => this.closed(id),
    );
    this.entries.set(id, { surface, events: [], waiter: null });
    return id;
  }

  setContent(id: number, content: Gadget[]): boolean {
    const entry = this.entries.get(id);
    entry?.surface.setContent(content);
    return entry !== undefined;
  }

  setTitle(id: number, title: string): boolean {
    const entry = this.entries.get(id);
    entry?.surface.setTitle(title);
    return entry !== undefined;
  }

  close(id: number): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.closed(id);
    entry.surface.close();
  }

  nextEvent(id: number): Promise<WindowEvent> {
    const entry = this.entries.get(id);
    if (!entry) return Promise.resolve({ type: 'close' });
    const waiting = entry.events.shift();
    if (waiting) return Promise.resolve(waiting);
    if (entry.waiter) throw new SyscallError('The program is waiting for this window already');
    return new Promise((resolve) => {
      entry.waiter = resolve;
    });
  }

  /** Closes every window; for when the program has ended. */
  closeAll(): void {
    for (const id of [...this.entries.keys()]) this.close(id);
  }

  private emit(id: number, event: WindowEvent): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.waiter) {
      const resolve = entry.waiter;
      entry.waiter = null;
      resolve(event);
    } else if (entry.events.length < MAX_WAITING_EVENTS) {
      entry.events.push(event);
    }
  }

  /** The window is gone: what waited in it is dropped, and a waiting program hears of it. */
  private closed(id: number): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.waiter?.({ type: 'close' });
  }
}
