import type { VolumeInfo } from '../fs';

/**
 * A size in kilobytes with thousands separators: "1,024K". The disks here hold a megabyte or
 * two and files are small, so megabytes would hide every change.
 */
function kilobytes(bytes: number, round: (n: number) => number): string {
  return `${round(bytes / 1024).toLocaleString('en-US')}K`;
}

/** Space in use, rounded up: one byte already shows as "1K". */
export const usedSize = (bytes: number) => kilobytes(bytes, Math.ceil);

/** Space left, rounded down: never more than there is. */
export const freeSize = (bytes: number) => kilobytes(bytes, Math.floor);

/** How full a disk is: "0%" only when empty, "<1%" for a trace, "100%" only when nothing is left. */
export function percentFull({ used, capacity, free }: VolumeInfo): string {
  if (used <= 0) return '0%';
  if (free <= 0) return '100%';
  const percent = Math.round((used / capacity) * 100);
  if (percent < 1) return '<1%';
  return `${Math.min(percent, 99)}%`;
}

/** One disk as the screen title bar shows it: "Work: 3% full, 1,986K free". */
export function diskSummary(volume: VolumeInfo): string {
  return `${volume.name}: ${percentFull(volume)} full, ${freeSize(volume.free)} free`;
}
