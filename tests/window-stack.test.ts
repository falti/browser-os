import { describe, expect, it } from 'vitest';
import { fitRect, moveRect, resizeRect, WindowStack } from '../src/ui/window-stack';

const area = { width: 1000, height: 600 };
const min = { width: 240, height: 120 };

describe('fitRect', () => {
  it('leaves a window alone that is already inside', () => {
    const rect = { x: 48, y: 32, width: 720, height: 440 };
    expect(fitRect(rect, area, min)).toEqual(rect);
  });

  it('shifts a window back inside', () => {
    expect(fitRect({ x: 900, y: -50, width: 400, height: 300 }, area, min)).toEqual({
      x: 600,
      y: 0,
      width: 400,
      height: 300,
    });
  });

  it('shrinks a window that is larger than the area', () => {
    expect(fitRect({ x: 48, y: 32, width: 720, height: 440 }, { width: 375, height: 300 }, min)).toEqual({
      x: 0,
      y: 0,
      width: 375,
      height: 300,
    });
  });

  it('never goes below the minimum size, even in a tiny area', () => {
    expect(fitRect({ x: 50, y: 50, width: 100, height: 50 }, { width: 200, height: 100 }, min)).toEqual({
      x: 0,
      y: 0,
      width: 240,
      height: 120,
    });
  });
});

describe('moveRect', () => {
  const rect = { x: 100, y: 100, width: 400, height: 300 };

  it('moves freely inside the area', () => {
    expect(moveRect(rect, 250, 40, area)).toEqual({ x: 250, y: 40, width: 400, height: 300 });
  });

  it('stops at every edge and keeps the size', () => {
    expect(moveRect(rect, -80, -80, area)).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    expect(moveRect(rect, 5000, 5000, area)).toEqual({ x: 600, y: 300, width: 400, height: 300 });
  });
});

describe('resizeRect', () => {
  const rect = { x: 100, y: 100, width: 400, height: 300 };

  it('resizes from the bottom right and keeps the top left', () => {
    expect(resizeRect(rect, 500, 350, area, min)).toEqual({ x: 100, y: 100, width: 500, height: 350 });
  });

  it('stops at the minimum size and at the edges of the area', () => {
    expect(resizeRect(rect, 10, 10, area, min)).toEqual({ x: 100, y: 100, width: 240, height: 120 });
    expect(resizeRect(rect, 5000, 5000, area, min)).toEqual({ x: 100, y: 100, width: 900, height: 500 });
  });
});

describe('WindowStack', () => {
  it('puts new windows in front', () => {
    const stack = new WindowStack<string>();
    expect(stack.top).toBeUndefined();
    stack.toFront('a');
    stack.toFront('b');
    stack.toFront('c');
    expect(stack.order()).toEqual(['a', 'b', 'c']);
    expect(stack.top).toBe('c');
    expect(stack.size).toBe(3);
  });

  it('moves a window to the front or the back without duplicating it', () => {
    const stack = new WindowStack<string>();
    for (const w of ['a', 'b', 'c']) stack.toFront(w);
    stack.toFront('a');
    expect(stack.order()).toEqual(['b', 'c', 'a']);
    stack.toBack('a');
    expect(stack.order()).toEqual(['a', 'b', 'c']);
    stack.toBack('c');
    expect(stack.order()).toEqual(['c', 'a', 'b']);
  });

  it('removes windows', () => {
    const stack = new WindowStack<string>();
    for (const w of ['a', 'b', 'c']) stack.toFront(w);
    stack.remove('c');
    stack.remove('missing');
    expect(stack.order()).toEqual(['a', 'b']);
    expect(stack.top).toBe('b');
    expect(stack.has('c')).toBe(false);
    expect(stack.has('a')).toBe(true);
  });
});
