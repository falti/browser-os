import { describe, expect, it } from 'vitest';
import { diskSummary, freeSize, percentFull, usedSize } from '../src/ui/disk-usage';

const disk = (used: number, capacity = 2 * 1024 * 1024) => ({ name: 'Work', capacity, used, free: capacity - used });

describe('sizes', () => {
  it('rounds space in use up and space left down', () => {
    expect(usedSize(0)).toBe('0K');
    expect(usedSize(1)).toBe('1K');
    expect(usedSize(1025)).toBe('2K');
    expect(freeSize(1023)).toBe('0K');
    expect(freeSize(2 * 1024 * 1024 - 1)).toBe('2,047K');
    expect(freeSize(2 * 1024 * 1024)).toBe('2,048K');
  });
});

describe('percentFull', () => {
  it('says 0% and 100% only when that is exactly so', () => {
    expect(percentFull(disk(0))).toBe('0%');
    expect(percentFull(disk(1))).toBe('<1%');
    expect(percentFull(disk(2 * 1024 * 1024 - 1))).toBe('99%');
    expect(percentFull(disk(2 * 1024 * 1024))).toBe('100%');
  });

  it('rounds in between', () => {
    expect(percentFull(disk(512 * 1024))).toBe('25%');
    expect(percentFull(disk(30, 2048))).toBe('1%');
  });
});

describe('diskSummary', () => {
  it('shows a small file on a big disk', () => {
    expect(diskSummary(disk(600))).toBe('Work: <1% full, 2,047K free');
    expect(diskSummary(disk(0))).toBe('Work: 0% full, 2,048K free');
  });
});
