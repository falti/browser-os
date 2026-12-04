/** The DOM-free half of the window manager: where windows may be, and which is in front. */

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/**
 * Brings a window fully inside the area: first shrinks it to the area (never below `min`),
 * then shifts it. If the area is smaller than `min`, the window sticks to the top left.
 */
export function fitRect(rect: Rect, area: Size, min: Size): Rect {
  const width = Math.max(min.width, Math.min(rect.width, area.width));
  const height = Math.max(min.height, Math.min(rect.height, area.height));
  return {
    x: clamp(rect.x, 0, Math.max(0, area.width - width)),
    y: clamp(rect.y, 0, Math.max(0, area.height - height)),
    width,
    height,
  };
}

/** Moves a window without changing its size, stopping at the edges of the area. */
export function moveRect(rect: Rect, x: number, y: number, area: Size): Rect {
  return fitRect({ ...rect, x, y }, area, rect);
}

/** Resizes from the bottom right corner; the top left stays put. */
export function resizeRect(rect: Rect, width: number, height: number, area: Size, min: Size): Rect {
  return {
    ...rect,
    width: Math.max(min.width, Math.min(width, area.width - rect.x)),
    height: Math.max(min.height, Math.min(height, area.height - rect.y)),
  };
}

/** Windows in depth order, from the one at the back to the one in front. */
export class WindowStack<T> {
  private items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  /** The window in front. */
  get top(): T | undefined {
    return this.items[this.items.length - 1];
  }

  /** Back to front. */
  order(): readonly T[] {
    return this.items;
  }

  has(item: T): boolean {
    return this.items.includes(item);
  }

  /** Adds a new window in front, or brings an existing one there. */
  toFront(item: T): void {
    this.remove(item);
    this.items.push(item);
  }

  toBack(item: T): void {
    this.remove(item);
    this.items.unshift(item);
  }

  remove(item: T): void {
    this.items = this.items.filter((i) => i !== item);
  }
}
