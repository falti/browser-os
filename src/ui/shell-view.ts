import { History, ShellError, type Shell, type ShellResult } from '../shell';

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
  /** Runs a line as if typed. Without `echo` the line itself is not shown, only its output. */
  run(line: string, echo?: boolean): void;
  /**
   * Gives the window to a program until it ends: what it prints shows as it comes, the
   * command line answers its questions, and Ctrl+C stops it. `start` gets the window's side
   * of that and returns the means to stop the program. Throws ShellError if one is running.
   */
  runProgram(start: (io: ProgramIO) => { kill(reason?: string): void }): void;
  /** Stops a running program; call when the window closes. */
  dispose(): void;
}

/** What a Shell window offers the program running in it. */
export interface ProgramIO {
  print(text: string): void;
  /** Adds text to the last line written this way, without ending it; a newline begins the next. */
  write(text: string): void;
  /** Shows a command line as if typed, after the Shell's prompt as it is now. */
  echo(line: string): void;
  /** Shows `prompt` on the command line and resolves with the line the user enters. */
  input(prompt: string): Promise<string>;
  /**
   * Tell the window the program is over; with a text, it is shown as the reason. `then` are
   * command lines the Shell runs next, shown as typed (see Shell.resume).
   */
  exit(error?: string, then?: string[]): void;
}

/** How many rows of output the window keeps while a program prints. */
const MAX_ROWS = 2000;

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

  /** The running program, if any, and the question it waits for an answer to. */
  let program: { kill(reason?: string): void } | null = null;
  let answer: ((line: string) => void) | null = null;

  const showPrompt = () => {
    // A program that asked at once (talk does) keeps its question.
    if (!program) prompt.textContent = shell.prompt;
    else if (!answer) prompt.textContent = '';
    input.setAttribute('aria-label', program ? 'Program input' : 'Command line');
    element.scrollTop = element.scrollHeight;
  };

  const show = (result: ShellResult) => {
    if (result.clear) log.replaceChildren();
    if (result.output) {
      const row = append(result.output);
      if (!result.ok) row.className = 'shell-view__error';
    }
    showPrompt();
    options.onCommand?.();
  };

  const run = (line: string, echo = false) => {
    if (echo) append(span('shell__prompt', shell.prompt), span('shell__in', line));
    show(shell.run(line));
  };

  const runProgram: ShellView['runProgram'] = (start) => {
    if (program) throw new ShellError('A program is already running in this Shell');
    let over = false;
    /** The row that write() goes on adding to. */
    let open: HTMLElement | null = null;
    const keepNewest = () => {
      // A program may print without end; the window keeps the newest part.
      while (log.childElementCount > MAX_ROWS) log.firstElementChild!.remove();
      element.scrollTop = element.scrollHeight;
    };
    const mine = start({
      print: (text) => {
        if (over) return;
        open = null;
        append(text);
        keepNewest();
      },
      echo: (line) => {
        if (over) return;
        open = null;
        append(span('shell__prompt', shell.prompt), span('shell__in', line));
        keepNewest();
      },
      write: (text) => {
        if (over) return;
        text.split('\n').forEach((part, i) => {
          if (i > 0 || !open) open = append();
          open.append(part);
        });
        keepNewest();
      },
      input: (question) =>
        new Promise((resolve) => {
          if (over) return;
          prompt.textContent = question;
          answer = resolve;
          element.scrollTop = element.scrollHeight;
        }),
      exit: (error, then) => {
        if (over) return;
        over = true;
        open = null;
        program = null;
        answer = null;
        if (error !== undefined) append(error).className = 'shell-view__error';
        // A script that waited for the program goes on now, or stops if the program failed.
        show(shell.resume(error !== undefined, then));
      },
    });
    if (!over) program = mine;
    showPrompt();
  };

  input.addEventListener('keydown', (event) => {
    if (program) {
      // The command line belongs to the program: Enter answers its question, Ctrl+C stops it.
      if (event.key === 'Enter' && answer) {
        event.preventDefault();
        const line = input.value;
        append(span('shell__prompt', prompt.textContent ?? ''), span('shell__in', line));
        input.value = '';
        prompt.textContent = '';
        const resolve = answer;
        answer = null;
        resolve(line);
      } else if (event.ctrlKey && (event.code === 'KeyC' || event.key.toLowerCase() === 'c')) {
        event.preventDefault();
        program.kill('*** Break');
      }
      return;
    }
    if (event.key === 'Enter') {
      // The command may open a window that takes the keyboard ("ed"); without this the key
      // would go on to it and add an empty line to its text.
      event.preventDefault();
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

  showPrompt();
  return { element, focus: () => input.focus(), run, runProgram, dispose: () => program?.kill('Shell closed') };
}
