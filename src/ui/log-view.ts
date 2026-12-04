import { atLeast, formatTime, LEVELS, type LogEntry, type LogLevel, type SysLog } from '../syslog';

export interface LogView {
  readonly element: HTMLElement;
  focus(): void;
  /** Stops listening to the log; call when the window closes. */
  dispose(): void;
}

const LEVEL_LABELS: Record<LogLevel, string> = {
  debug: 'Everything',
  info: 'Info and up',
  warn: 'Warnings and up',
  error: 'Errors only',
};

const CYCLE_ICON =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6a4 4 0 1 1 4 4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 7v6l-3-3z" fill="currentColor"/></svg>';

/** A cycle gadget: each click shows the next of `choices`. */
function cycle<T>(label: string, choices: () => { value: T; text: string }[], onPick: (value: T) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gt-cycle';
  button.innerHTML = `<span class="gt-cycle__icon">${CYCLE_ICON}</span><span class="gt-cycle__value"></span>`;
  const value = button.querySelector('.gt-cycle__value')!;
  let at = 0;
  const show = () => {
    const choice = choices()[at]!;
    value.textContent = choice.text;
    button.setAttribute('aria-label', `${label}: ${choice.text}`);
  };
  button.addEventListener('click', (event) => {
    const all = choices();
    at = (at + (event.shiftKey ? all.length - 1 : 1)) % all.length;
    show();
    onPick(all[at]!.value);
  });
  return { button, show, set: (index: number) => ((at = index), show()) };
}

/**
 * The inside of the System Log window: the log's entries as lines, newest at the bottom,
 * each added the moment it is made. Gadgets pick the lowest level and the source to show,
 * whether the view follows new lines, and clear the log.
 */
export function createLogView(log: SysLog): LogView {
  const element = document.createElement('div');
  element.className = 'syslog';
  element.innerHTML = `<div class="syslog__bar gt-row"></div><div class="syslog__lines" role="log" aria-label="System log" tabindex="0"></div>`;
  const bar = element.querySelector<HTMLElement>('.syslog__bar')!;
  const lines = element.querySelector<HTMLElement>('.syslog__lines')!;

  let minimum: LogLevel = 'info';
  /** The one source shown, or null for all. */
  let source: string | null = null;
  let follow = true;
  /** Every source seen so far, for the source gadget. */
  const sources = new Set(log.entries().map((entry) => entry.source));

  const shows = (entry: LogEntry) => atLeast(entry.level, minimum) && (source === null || entry.source === source);

  const append = (entry: LogEntry) => {
    const line = document.createElement('div');
    line.className = `syslog__line syslog__line--${entry.level}`;
    for (const [name, text] of [
      ['time', formatTime(entry.time)],
      ['level', entry.level],
      ['source', entry.source],
      ['message', entry.message],
    ] as const) {
      const cell = document.createElement('span');
      cell.className = `syslog__${name}`;
      cell.textContent = text;
      line.append(cell);
    }
    lines.append(line);
  };

  const toEnd = () => {
    if (follow) lines.scrollTop = lines.scrollHeight;
  };

  const redraw = () => {
    lines.replaceChildren();
    for (const entry of log.entries()) {
      if (shows(entry)) append(entry);
    }
    toEnd();
  };

  const levelGadget = cycle(
    'Level',
    () => LEVELS.map((level) => ({ value: level, text: LEVEL_LABELS[level] })),
    (level) => {
      minimum = level;
      redraw();
    },
  );
  levelGadget.set(LEVELS.indexOf(minimum));

  const sourceGadget = cycle<string | null>(
    'Source',
    () => [{ value: null, text: 'All sources' }, ...[...sources].sort().map((s) => ({ value: s, text: s }))],
    (picked) => {
      source = picked;
      redraw();
    },
  );
  sourceGadget.show();

  const followLabel = document.createElement('label');
  followLabel.className = 'syslog__follow';
  const followBox = document.createElement('input');
  followBox.type = 'checkbox';
  followBox.className = 'gt-check';
  followBox.checked = follow;
  followBox.addEventListener('change', () => {
    follow = followBox.checked;
    toEnd();
  });
  followLabel.append(followBox, 'Follow');

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'syslog__clear gt-cycle';
  clear.textContent = 'Clear';
  clear.addEventListener('click', () => {
    log.clear();
    redraw();
  });

  bar.append(levelGadget.button, sourceGadget.button, followLabel, clear);

  const unsubscribe = log.subscribe((entry) => {
    sources.add(entry.source);
    if (!shows(entry)) return;
    append(entry);
    // The log keeps a limited number of entries; so does the window.
    while (lines.childElementCount > 1000) lines.firstElementChild!.remove();
    toEnd();
  });

  redraw();
  return { element, focus: () => lines.focus(), dispose: unsubscribe };
}
