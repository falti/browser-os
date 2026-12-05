import { StorageFullError, type StorageBackend } from '../storage/backend';
import type { Rect } from './window-stack';

/** A window that can be opened again after a reload. */
export interface SavedWindow {
  kind: 'shell' | 'drawer' | 'trash' | 'about' | 'editor' | 'hex' | 'syslog' | 'processes' | 'ai-models' | 'chat';
  /** The drawer shown, the file edited, or a Shell's current directory. */
  path?: string;
  /** A Shell's process number. */
  process?: number;
  /** True for a window that fills the desktop; its remembered place is the one to return to. */
  zoomed?: boolean;
}

/**
 * What a window's place is remembered under. A Shell is known by its number, a drawer or an
 * edited file by its path, so each drawer keeps a place of its own, as on the Amiga.
 */
export function windowKey(win: SavedWindow): string {
  if (win.kind === 'shell') return `shell:${win.process ?? 1}`;
  if (win.kind === 'drawer' || win.kind === 'editor' || win.kind === 'hex') return `${win.kind}:${(win.path ?? '').toLowerCase()}`;
  return win.kind;
}

interface Stored {
  version: 1;
  /** Place and size by window key, least recently stored first. */
  rects: Record<string, Rect>;
  /** The open windows from back to front, or null if no session was ever saved. */
  open: SavedWindow[] | null;
}

const KEY = 'bos:ui:windows';
/** Places are kept for this many windows; beyond that the oldest are forgotten. */
const MAX_RECTS = 200;

const isRect = (value: unknown): value is Rect =>
  typeof value === 'object' &&
  value !== null &&
  (['x', 'y', 'width', 'height'] as const).every((k) => Number.isFinite((value as Record<string, unknown>)[k]));

const KINDS: SavedWindow['kind'][] = ['shell', 'drawer', 'trash', 'about', 'editor', 'hex', 'syslog', 'processes', 'ai-models', 'chat'];

/**
 * Remembers across reloads where each window was and which windows were open. Kept in one
 * key of the storage backend; anything unreadable there is treated as nothing remembered.
 */
export class WindowMemory {
  constructor(private readonly backend: StorageBackend) {}

  /** The place a window had the last time it was seen, if any. */
  rect(key: string): Rect | undefined {
    return this.load().rects[key];
  }

  /** The windows that were open, from back to front; null if no session was ever saved. */
  session(): SavedWindow[] | null {
    return this.load().open;
  }

  /** Stores the open windows, from back to front, each with its place. */
  save(windows: { window: SavedWindow; rect: Rect }[]): void {
    const stored = this.load();
    for (const { window, rect } of windows) {
      const key = windowKey(window);
      delete stored.rects[key]; // so that it moves to the end, as the most recent
      stored.rects[key] = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    const keys = Object.keys(stored.rects);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_RECTS))) delete stored.rects[key];
    stored.open = windows.map((w) => w.window);
    try {
      this.backend.set(KEY, JSON.stringify(stored));
    } catch (e) {
      if (!(e instanceof StorageFullError)) throw e; // a full disk only costs the memory of places
    }
  }

  private load(): Stored {
    const empty: Stored = { version: 1, rects: {}, open: null };
    try {
      const data: unknown = JSON.parse(this.backend.get(KEY) ?? 'null');
      if (typeof data !== 'object' || data === null) return empty;
      const { version, rects, open } = data as Record<string, unknown>;
      if (version !== 1 || typeof rects !== 'object' || rects === null) return empty;
      const stored = empty;
      for (const [key, rect] of Object.entries(rects)) {
        if (isRect(rect)) stored.rects[key] = rect;
      }
      if (Array.isArray(open)) {
        stored.open = open.filter(
          (w): w is SavedWindow => typeof w === 'object' && w !== null && KINDS.includes((w as SavedWindow).kind),
        );
      }
      return stored;
    } catch {
      return empty;
    }
  }
}
