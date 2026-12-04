import { History, type Shell } from '../shell';

// Gadget glyphs from the Workbench Retro design system.
const CLOSE = '<rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><rect x="5" y="5" width="2" height="2" fill="currentColor"/>';
const ZOOM = '<rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><rect x="1" y="1" width="5" height="5" fill="currentColor"/>';
const DEPTH = '<rect x="1" y="1" width="7" height="7" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="4" width="7" height="7" fill="currentColor"/>';

// The gadgets are disabled until there is a window manager to act on them.
const gadget = (label: string, glyph: string) =>
  `<button class="gadget" type="button" aria-label="${label}" disabled><svg viewBox="0 0 12 12" aria-hidden="true">${glyph}</svg></button>`;

const TEMPLATE = `
<div class="window__titlebar">
  ${gadget('Close window', CLOSE)}
  <span class="window__title">Shell</span>
  <span class="window__dragbar" aria-hidden="true"></span>
  ${gadget('Zoom window', ZOOM)}${gadget('Window to front or back', DEPTH)}
</div>
<div class="window__body">
  <div class="shell shell-window__screen">
    <div class="shell-window__log" role="log" aria-label="Shell output"></div>
    <div class="shell-window__line"><span class="shell__prompt"></span><input class="shell-window__input" aria-label="Command line" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
  </div>
</div>`;

export interface ShellWindowOptions {
  /** Called after every command, e.g. to refresh a free-space display. */
  onCommand?: () => void;
  /** A script to run when the window opens. Skipped if the file does not exist. */
  startup?: string;
}

/** A window with a scrollback and a command line, driving one Shell. */
export function createShellWindow(shell: Shell, options: ShellWindowOptions = {}): HTMLElement {
  const win = document.createElement('section');
  win.className = 'window window--active shell-window';
  win.setAttribute('aria-label', 'Shell');
  win.innerHTML = TEMPLATE; // static markup only; everything typed or printed goes in as text

  const screen = win.querySelector<HTMLElement>('.shell-window__screen')!;
  const log = win.querySelector<HTMLElement>('.shell-window__log')!;
  const prompt = win.querySelector<HTMLElement>('.shell__prompt')!;
  const input = win.querySelector<HTMLInputElement>('.shell-window__input')!;
  const history = new History();

  const append = (...parts: (string | HTMLElement)[]) => {
    const row = document.createElement('div');
    row.append(...parts);
    log.append(row);
    return row;
  };
  const span = (className: string, text: string) => {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  };

  const run = (line: string) => {
    const result = shell.run(line);
    if (result.clear) log.replaceChildren();
    if (result.output) {
      const row = append(result.output);
      if (!result.ok) row.className = 'shell-window__error';
    }
    prompt.textContent = shell.prompt;
  };

  const submit = () => {
    const line = input.value;
    append(span('shell__prompt', shell.prompt), span('shell__in', line));
    history.add(line);
    run(line);
    input.value = '';
    screen.scrollTop = screen.scrollHeight;
    options.onCommand?.();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      submit();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      input.value = event.key === 'ArrowUp' ? history.previous(input.value) : history.next(input.value);
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  // A click anywhere in the window types into the command line, unless text is being selected.
  screen.addEventListener('click', () => {
    if (getSelection()?.isCollapsed) input.focus();
  });

  prompt.textContent = shell.prompt;
  if (options.startup && shell.fs.exists(options.startup)) run(`execute "${options.startup}"`);
  return win;
}
