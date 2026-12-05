import type { ProcessInfo, ProcessTable } from '../process/table';
import { moveSelection, PROCESS_COLUMNS, processCells } from './process-model';

export interface ProcessView {
  readonly element: HTMLElement;
  focus(): void;
  /** Stops listening to the table; call when the window closes. */
  dispose(): void;
}

/** How often the view redraws at most while the table changes, and how often the times move on. */
const REDRAW_MS = 250;
const TICK_MS = 1000;

/**
 * The inside of the Process Monitor window: every running process as a line of a table,
 * kept up to date as the table changes. A line is selected by a click or the arrow keys;
 * Stop (or Delete) hands the selected process to `onStop`, which asks before it stops it.
 */
export function createProcessView(table: ProcessTable, onStop: (process: ProcessInfo) => void, now: () => number = Date.now): ProcessView {
  const element = document.createElement('div');
  element.className = 'procmon';
  element.innerHTML = `<div class="procmon__bar gt-row"><span class="procmon__count"></span><button type="button" class="procmon__stop gt-cycle">Stop...</button></div><div class="procmon__list" tabindex="0" role="grid" aria-label="Processes"><table class="procmon__table"><thead><tr></tr></thead><tbody></tbody></table><p class="procmon__empty">No processes are running.</p></div>`;
  const count = element.querySelector<HTMLElement>('.procmon__count')!;
  const stop = element.querySelector<HTMLButtonElement>('.procmon__stop')!;
  const list = element.querySelector<HTMLElement>('.procmon__list')!;
  const head = element.querySelector<HTMLElement>('thead tr')!;
  const body = element.querySelector<HTMLElement>('tbody')!;
  const empty = element.querySelector<HTMLElement>('.procmon__empty')!;
  for (const name of PROCESS_COLUMNS) {
    const th = document.createElement('th');
    th.textContent = name;
    th.className = `procmon__col--${name.toLowerCase()}`;
    head.append(th);
  }

  let selected: number | null = null;
  let shown: ProcessInfo[] = [];

  const render = () => {
    shown = table.list();
    if (!shown.some((p) => p.pid === selected)) selected = null;
    const at = now();
    body.replaceChildren(
      ...shown.map((p) => {
        const row = document.createElement('tr');
        row.dataset.pid = String(p.pid);
        row.setAttribute('aria-selected', String(p.pid === selected));
        processCells(p, at).forEach((text, i) => {
          const cell = document.createElement('td');
          cell.className = `procmon__col--${PROCESS_COLUMNS[i]!.toLowerCase()}`;
          cell.textContent = text; // the command line is the user's text
          row.append(cell);
        });
        return row;
      }),
    );
    empty.hidden = shown.length > 0;
    count.textContent = shown.length === 1 ? '1 process' : `${shown.length} processes`;
    stop.disabled = selected === null;
  };

  let pending: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    pending ??= setTimeout(() => {
      pending = undefined;
      render();
    }, REDRAW_MS);
  };

  const select = (pid: number | null) => {
    selected = pid;
    render();
  };
  const stopSelected = () => {
    const process = shown.find((p) => p.pid === selected);
    if (process) onStop(process);
  };

  body.addEventListener('click', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('tr[data-pid]');
    if (row) select(Number(row.dataset.pid));
    list.focus();
  });
  list.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      select(moveSelection(shown, selected, event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      stopSelected();
    }
  });
  stop.addEventListener('click', stopSelected);

  const unsubscribe = table.subscribe(soon);
  const ticker = setInterval(render, TICK_MS);
  render();

  return {
    element,
    focus: () => list.focus(),
    dispose: () => {
      unsubscribe();
      clearInterval(ticker);
      clearTimeout(pending);
    },
  };
}
