import { describe, expect, it } from 'vitest';
import { History } from '../src/shell';

describe('History', () => {
  it('has nothing to offer at first', () => {
    const h = new History();
    expect(h.previous('typing')).toBe('typing');
    expect(h.next('typing')).toBe('typing');
  });

  it('walks back to the oldest line and stops there', () => {
    const h = new History();
    h.add('dir');
    h.add('cd Projects');
    expect(h.previous('')).toBe('cd Projects');
    expect(h.previous('cd Projects')).toBe('dir');
    expect(h.previous('dir')).toBe('dir');
  });

  it('walks forward again and restores the line being typed', () => {
    const h = new History();
    h.add('dir');
    h.add('list');
    expect(h.previous('ech')).toBe('list');
    expect(h.previous('list')).toBe('dir');
    expect(h.next('dir')).toBe('list');
    expect(h.next('list')).toBe('ech');
    expect(h.next('ech')).toBe('ech');
  });

  it('skips blank lines and immediate repeats, and starts over after a new line', () => {
    const h = new History();
    h.add('dir');
    h.add('dir');
    h.add('   ');
    h.add('list');
    h.previous('');
    h.previous('');
    h.add('info');
    expect(h.previous('')).toBe('info');
    expect(h.previous('')).toBe('list');
    expect(h.previous('')).toBe('dir');
    expect(h.previous('')).toBe('dir');
  });
});
