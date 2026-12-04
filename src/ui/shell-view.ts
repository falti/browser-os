import { History, type Shell } from '../shell';

const TEMPLATE = `<div class="shell-view__log" role="log" aria-label="Shell output"></div><div class="shell-view__line"><span class="shell__prompt"></span><input class="shell-view__input" aria-label="Command line" autocomplete="off" autocapitalize="off" spellcheck="false"></div>`;

export interface ShellViewOptions {
  /** Called after every command, e.g. to refresh a free-space display. */
  onCommand?: () => void;
}

export interface ShellView {
  /** The content for a window: a scrollback and a command line. */
  readonly element: HTMLElement;
  /** Puts the keyboard focus on the command line. */
  focus(): void;
  /** Runs a line as if typed, but without echoing it; only its output shows. */
  run(line: string): void;
}

/** The inside of a Shell window, driving one Shell. */
export function createShellView(shell: Shell, options: ShellViewOptions = {}): ShellView {
  const element = document.createElement('div');
  element.className = 'shell shell-view';
  element.innerHTML = TEMPLATE; // static markup only; everything typed or printed goes in as text

  const log = element.querySelector<HTMLElement>('.shell-view__log')!;
  const prompt = element.querySelector<HTMLElement>('.shell__prompt')!;
  const input = element.querySelector<HTMLInputElement>('.shell-view__input')!;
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
      if (!result.ok) row.className = 'shell-view__error';
    }
    prompt.textContent = shell.prompt;
    element.scrollTop = element.scrollHeight;
    options.onCommand?.();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const line = input.value;
      append(span('shell__prompt', shell.prompt), span('shell__in', line));
      history.add(line);
      input.value = '';
      run(line);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      input.value = event.key === 'ArrowUp' ? history.previous(input.value) : history.next(input.value);
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  // A click anywhere in the view types into the command line, unless text is being selected.
  element.addEventListener('click', () => {
    if (getSelection()?.isCollapsed) input.focus();
  });

  prompt.textContent = shell.prompt;
  return { element, focus: () => input.focus(), run };
}
