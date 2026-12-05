import { STATE_NAMES, type ProcessInfo } from '../process/table';
import { formatRunTime } from '../shell/date';

/** The columns of the Process Monitor, left to right. */
export const PROCESS_COLUMNS = ['PID', 'Shell', 'State', 'Time', 'Calls', 'Lines', 'Win', 'Snd', 'Command'] as const;

/** One process as the texts of its cells, in the order of PROCESS_COLUMNS. */
export function processCells(p: ProcessInfo, now: number): string[] {
  return [
    String(p.pid),
    p.shell > 0 ? String(p.shell) : '-',
    STATE_NAMES[p.state],
    formatRunTime(now - p.started),
    p.kind === 'js' || p.kind === 'wasm' ? String(p.calls) : '-',
    String(p.lines),
    String(p.windows),
    String(p.channels),
    p.command,
  ];
}

/**
 * Which process is selected after an arrow key: `step` rows on from `selected`, kept inside
 * the list. With nothing (or a process that has gone) selected, the first or the last.
 */
export function moveSelection(list: readonly ProcessInfo[], selected: number | null, step: number): number | null {
  if (list.length === 0) return null;
  const at = list.findIndex((p) => p.pid === selected);
  if (at < 0) return list[step < 0 ? list.length - 1 : 0]!.pid;
  return list[Math.min(list.length - 1, Math.max(0, at + step))]!.pid;
}
