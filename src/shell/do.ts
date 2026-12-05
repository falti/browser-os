import { FsError, resolvePath, type FileSystem } from '../fs';
import { ALIASES, COMMANDS, type ShellChatMessage } from './commands';
import type { Shell } from './shell';
import { findTopic, pickTopics } from './guide';
import { tokenize } from './tokenize';

/** Commands that start something the Shell waits for; they cannot run while `do` itself is waited for. */
const WAITS = new Set(['run', 'compile', 'assemble', 'ask', 'do']);

/** The command a line starts with, by its own name; '' when there is none. */
function commandOf(line: string): string {
  try {
    const name = tokenize(line)[0]?.text.toLowerCase() ?? '';
    return ALIASES.get(name) ?? name;
  } catch {
    return '';
  }
}

/**
 * `do`: a request in plain words becomes Shell command lines, which then run as if typed.
 * This file is the DOM-free part: what the language model is told, the grammar that holds
 * its answer to command lines, reading the answer, and running it. The model itself is the
 * host's (`ShellHost.do`).
 */

/** Commands the model is not offered: they would ask the model again, or end the Shell. */
const KEPT_FROM_THE_MODEL = new Set(['ask', 'do', 'aishell', 'endshell']);

/** At most this many command lines for one request. */
export const MAX_LINES = 4;

/** How many entries of the current directory the model is shown. */
const MAX_ENTRIES = 40;

/** The commands the model may use, by their own names. */
const offered = () => [...COMMANDS.keys()].filter((name) => !KEPT_FROM_THE_MODEL.has(name));

/**
 * A grammar in llama.cpp's GBNF for the answer: one to MAX_LINES lines, each a command the
 * model is offered with whatever follows it, or a comment (`; ...`) for a request that is
 * not for the Shell. A small model cannot then wander into prose, Markdown or commands of
 * another system; it can still choose the wrong arguments.
 */
export function doGrammar(): string {
  const more = Array.from({ length: MAX_LINES - 1 }, () => '("\\n" line)?').join(' ');
  return [
    `root ::= line ${more}`,
    'line ::= command rest | "; " [^\\n]+',
    `command ::= ${offered().map((name) => `"${name}"`).join(' | ')}`,
    // No brackets: a small model would copy the placeholders of a usage line (`run <program>`).
    'rest ::= (" " [^\\n<\\[\\]]+)?',
  ].join('\n');
}

/** How many names inside each drawer of the current directory the model is shown. */
const MAX_INSIDE = 6;

/** The names in a directory, drawers with a slash; nothing when it cannot be read. */
function names(fs: FileSystem, path: string): { name: string; dir: boolean }[] {
  try {
    return fs.readDir(path).map((stat) => ({ name: stat.name, dir: stat.type === 'dir' }));
  } catch (e) {
    if (!(e instanceof FsError)) throw e;
    return [];
  }
}

/**
 * What the model knows of where the Shell stands: the directory and what is in it, and for
 * each drawer there the first few names inside, so that "the notes" can be found one level down.
 */
function surroundings(fs: FileSystem, cwd: string): string {
  const entries = names(fs, cwd).map(({ name, dir }) => {
    if (!dir) return name;
    const inside = names(fs, resolvePath(name, cwd)).map((e) => (e.dir ? `${e.name}/` : e.name));
    if (inside.length === 0) return `${name}/`;
    return `${name}/ (${inside.slice(0, MAX_INSIDE).join(', ')}${inside.length > MAX_INSIDE ? ', ...' : ''})`;
  });
  const shown = entries.slice(0, MAX_ENTRIES).join(', ') + (entries.length > MAX_ENTRIES ? ', ...' : '');
  return `Directory ${cwd} contains: ${shown || 'nothing'}`;
}

/** Examples of requests and their answers, handed to the model as earlier turns. */
const EXAMPLES: [string, string][] = [
  ['Directory Work: contains: Notes.txt, Projects/ (Game.js, Song.mod)\nRequest: what is here?', 'dir'],
  ['Directory Work: contains: Notes.txt, Projects/ (Game.js, Song.mod)\nRequest: show me the notes', 'type Notes.txt'],
  ['Directory Work: contains: Mail/ (Letter.txt, List.txt), Projects/\nRequest: what does the letter say?', 'type Mail/Letter.txt'],
  [
    'Directory Work: contains: Notes.txt, Projects/ (Game.js)\nRequest: make a drawer Old and move the notes into it',
    'makedir Old\nrename Notes.txt Old/Notes.txt',
  ],
  ['Directory Work: contains: Old/ (Notes.txt, Plan.txt), Projects/\nRequest: delete the drawer Old with everything in it', 'delete Old all'],
  ['Directory RAM: contains: nothing\nRequest: write hello into a file Hi.txt', 'echo hello > Hi.txt'],
  ['Directory Work: contains: Projects/ (Game.js)\nRequest: go into projects and list it', 'cd Projects\ndir'],
  ['Directory Work: contains: Projects/ (Game.js, Song.mod)\nRequest: play a happy tune', 'play C4 E4 G4 C5:400'],
  ['Directory Work: contains: Projects/ (Game.js)\nRequest: start the game', 'run Projects/Game.js'],
  ['Directory Work: contains: Notes.txt\nRequest: how full are the disks?', 'info'],
  ['Directory Work: contains: Notes.txt, Projects/ (Game.js, Song.mod)\nRequest: which files here are bigger than 1000 bytes, largest first?', 'list | where { type == "file" && size > 1000 } | sort -r size'],
  ['Directory Work: contains: Notes.txt, Plan.txt, Projects/ (Game.js)\nRequest: list only the names of the text files', 'list | where { like(name, "*.txt") } | each { name }'],
  ['Directory Work: contains: Projects/ (Game.js, Tune.js)\nRequest: how many programs are running?', 'ps | where { kind == "js" || kind == "wasm" } | count'],
  ['Directory Work: contains: Notes.txt, Projects/ (Game.js, Song.mod)\nRequest: how much space do the files in projects take?', 'list Projects | measure size'],
  ['Directory Work: contains: Notes.txt, Projects/ (Hello.ts)\nRequest: compile hello and run it', 'compile Projects/Hello.ts\nrun Projects/Hello.wasm'],
  ['Directory RAM: contains: nothing\nRequest: write a short poem about the sea', 'echo "Grey waves roll in, and the gulls cry over the sand."'],
  ['Directory Work: contains: Notes.txt\nRequest: what is the capital of France?', '; That is not something the Shell can do.'],
];

/** The guide's text on pipelines, for a request that sounds like one (sorting, counting, finding...). */
function pipelineHelp(request: string): string[] {
  const pipelines = findTopic('pipelines')!;
  return pickTopics(request, Infinity).includes(pipelines) ? [`Pipelines: ${pipelines.text}`] : [];
}

/** The conversation and grammar for one request made in the directory `cwd`. */
export function buildDoRequest(fs: FileSystem, cwd: string, request: string): { messages: ShellChatMessage[]; grammar: string } {
  const commands = offered()
    .map((name) => COMMANDS.get(name)!)
    .map((command) => `${command.usage} - ${command.summary}`)
    .join('\n');
  const system = [
    'You turn requests into command lines for the Shell of Browser OS, a system in the style of the Amiga Workbench.',
    `Disks: ${fs.volumes().map((v) => `${v.name}:`).join(' ')}. Paths look like Work:Projects/Notes.txt; "/" alone is the parent directory. Names with blanks go in double quotes.`,
    'Answer with command lines only, one command on each line. Most requests need one line; never more than four.',
    'Use the files and drawers listed for the directory, with their path from there. In the usage of a command, [ ] marks what may be left out and < > what is to be filled in; never write the brackets.',
    'If the request is not something these commands can do, answer with one line starting with "; " that says so.',
    `The commands:\n${commands}`,
    ...pipelineHelp(request),
  ].join('\n');
  const messages: ShellChatMessage[] = [{ role: 'system', content: system }];
  for (const [question, answer] of EXAMPLES) messages.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
  messages.push({ role: 'user', content: `${surroundings(fs, cwd)}\nRequest: ${request}` });
  return { messages, grammar: doGrammar() };
}

/** The model's answer as command lines to run and notes (comments) to show. */
export function readAnswer(text: string): { lines: string[]; notes: string[] } {
  const lines: string[] = [];
  const notes: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('```')) continue;
    if (line.startsWith(';')) notes.push(line.replace(/^;\s*/, ''));
    // A small model may say the same thing twice; once is enough.
    else if (lines.length < MAX_LINES && !lines.includes(line)) lines.push(line);
  }
  return { lines, notes };
}

/**
 * Whether a line destroys something and should be agreed to first: deleting, renaming
 * (which moves and may replace), stopping a process, or writing over a file that is there
 * with ">".
 */
export function isDestructive(line: string, fs: FileSystem, cwd: string): boolean {
  let tokens;
  try {
    tokens = tokenize(line);
  } catch {
    return false; // the Shell will refuse it anyway
  }
  if (['delete', 'rename', 'kill'].includes(commandOf(line))) return true;
  return tokens.some((token, i) => {
    if (token.quoted || !token.text.startsWith('>') || token.text.startsWith('>>')) return false;
    const target = token.text.slice(1) || tokens[i + 1]?.text;
    try {
      return target !== undefined && fs.exists(resolvePath(target, cwd));
    } catch {
      return false;
    }
  });
}

/** What carrying out an answer needs of the window. */
export interface DoIO {
  /** Shows a line as typed, after the current prompt. */
  echo(line: string): void;
  print(text: string): void;
  /** Asks a yes-or-no question; true for yes. */
  confirm(question: string): Promise<boolean>;
}

/** How carrying out an answer ended: why it failed, or the lines still to run after the `do`. */
export interface Outcome {
  error?: string;
  /**
   * The lines from the first that starts a program (`run`, `compile`, ...) on. The Shell is
   * busy with the `do` itself until it ends, so they are for `shell.resume(false, rest)`.
   */
  rest: string[];
}

/**
 * Runs the command lines of the model's answer in `shell`, each shown as typed, and stops at
 * the first that fails. Lines that destroy something are shown first and run only when the
 * user agrees, unless `confirm` is false. A line that starts a program ends the run here and
 * is handed back with those after it, in `rest`.
 */
export async function carryOut(shell: Shell, text: string, io: DoIO, options: { confirm?: boolean } = {}): Promise<Outcome> {
  const { lines, notes } = readAnswer(text);
  for (const note of notes) io.print(note);
  if (lines.length === 0) return { error: notes.length > 0 ? 'Nothing was run' : 'do: The language model gave no command', rest: [] };
  if (options.confirm !== false && lines.some((line) => isDestructive(line, shell.fs, shell.cwd))) {
    io.print(lines.map((line) => `  ${line}`).join('\n'));
    if (!(await io.confirm('Run this? (y/n) '))) return { error: 'Not run', rest: [] };
  }
  for (const [i, line] of lines.entries()) {
    if (WAITS.has(commandOf(line))) return { rest: lines.slice(i) };
    io.echo(line);
    const result = shell.runCommand(line);
    if (result.output) io.print(result.output);
    if (!result.ok) return { error: `Stopped at: ${line}`, rest: [] };
  }
  return { rest: [] };
}
