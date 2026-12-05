import { FsError, type FileSystem } from '../fs';

/**
 * The guide: what Browser OS can do, written once as short topics. People read them with
 * `help`, and the language model is given the overview and the topics that fit a question
 * (`guidePrompt`), within a budget of characters, because a small model has a small context
 * and gets lost in a long one. DOM-free, so it is unit tested; nothing here asks the model.
 */

export interface Topic {
  /** The word `help` takes. */
  name: string;
  title: string;
  /** Words a question about it would use, in lower case; a word of the question that begins with one counts. */
  keywords: string[];
  text: string;
}

const OVERVIEW =
  'Browser OS is an operating system in the style of the Amiga Workbench that runs in a web browser, nothing installed. ' +
  'Disks: System: (system files, S/Startup-Sequence runs in each new Shell), Work: (your files, kept in the browser) and RAM: (gone on reload). ' +
  'Paths look like Work:Projects/Notes.txt; a drawer is a directory. ' +
  'The Workbench screen has disk icons, a Shell icon and the Trashcan; menus are in the title bar. ' +
  'The Shell takes AmigaDOS-style commands with JSON values flowing through pipelines, and a JavaScript-like script language. ' +
  'Programs are JavaScript or WebAssembly and run in a sandbox. There is sound, a music tracker, a compiler, a small local language model, and a network between machines.';

export const TOPICS: Topic[] = [
  {
    name: 'workbench',
    title: 'The Workbench',
    keywords: ['workbench', 'icon', 'window', 'menu', 'desktop', 'mouse', 'click', 'drag', 'trash', 'drawer', 'open', 'shortcut', 'screen', 'reset', 'factory'],
    text:
      'Double-click a disk or drawer icon to open its window; double-click a file to edit it, a program to run it, a recording to play it. ' +
      'Drag icons to move them (onto another disk: copy; hold Alt or Ctrl to copy). Shift-click adds to the selection; drag on empty space to draw a box. ' +
      'Hold the right mouse button on the title bar for the menus, or press Alt plus a letter. ' +
      'Workbench menu: About, Machines, Connect, Sound Off/On, Reset to Factory Defaults. Window menu: New Drawer, Open Parent, Select Contents (Alt+A), Zoom (Alt+Z), To front or back (Alt+B), Close (Alt+K), Clean up. ' +
      'Icons menu: Open (Alt+O), Edit (Alt+T), Edit Bytes (Alt+H), Copy (Alt+C), Rename (Alt+R), To Trashcan (Alt+D), Delete, Empty Trashcan. Editor menu: New, Save (Alt+W), Save as. ' +
      'Tools menu: New Shell (Alt+S), AI Shell, Chat (Alt+J), AI Models, Process Monitor (Alt+P), System Log. Windows open where they were last time.',
  },
  {
    name: 'shell',
    title: 'The Shell',
    keywords: ['shell', 'command', 'cli', 'terminal', 'type', 'prompt', 'file', 'copy', 'move', 'rename', 'delete', 'directory', 'folder', 'dir', 'list', 'cd', 'alias', 'redirect', 'startup', 'history'],
    text:
      'Open one from the Shell icon or Tools > New Shell. Commands work like AmigaDOS: dir, list, cd, type, copy, rename, delete, makedir, info, echo, date, ed (editor), hex (hex editor). ' +
      'Unix names work too: ls, cat, cp, mv, rm, mkdir, pwd. "cd /" goes to the parent; "delete Old all" deletes a drawer with its contents. ' +
      'Quote names with blanks: copy "My Notes" RAM:. "> file" writes the output to a file, ">> file" adds to it; ";" starts a comment. ' +
      'Up and down arrows recall earlier lines. execute <file> runs a script file. newshell opens another Shell, endshell closes this one. help lists the commands, help <topic> explains a topic.',
  },
  {
    name: 'pipelines',
    title: 'Pipelines and filters',
    keywords: ['pipe', 'pipeline', '|', 'json', 'filter', 'where', 'each', 'select', 'sort', 'first', 'last', 'count', 'group', 'measure', 'tojson', 'fromjson', 'record', 'biggest', 'largest', 'smallest', 'size', 'find', 'search'],
    text:
      'Commands hand JSON values to the next one with |. dir, list and stat give file records (name, type, size, protection, modified, path); ps gives processes; info gives disks; syslog gives log entries. ' +
      'Filters: where { condition }, each { expression }, select name size, sort [-r] field, first n, last n, count, group field, measure size. tojson turns values into JSON text, fromjson back. ' +
      'Examples: list | where { type == "file" && size > 1000 } | sort -r size ; list | each { name } ; list | group type ; ps | where { kind == "js" } | count ; ' +
      'list | where { like(name, "*.txt") } | select name size > RAM:big.txt',
  },
  {
    name: 'scripts',
    title: 'Expressions and scripts',
    keywords: ['script', 'expression', 'variable', 'let', 'const', 'loop', 'for', 'while', 'if', 'function', 'javascript', 'code', 'program', 'execute', 'automate', 'repeat', 'math', 'calculate'],
    text:
      'In { } and in code, expressions are JavaScript: operators, a ? b : c, `templates ${x}`, arrow functions, text and array methods, Math, JSON, Object.keys, plus like(name, "*.txt"), now() and date(ms). ' +
      '$_ is the value at hand and a bare name is its field. == compares strictly and looks inside; a missing field is null. ' +
      'A line that starts with let, const, if, for, while, function or a variable is code; Shell commands are statements in it. ' +
      'Examples: let big = $(list | where { size > 1000 }) ; for (const f of big) { copy $f.path RAM: } ; for (const n of [1, 2, 3]) { run Tick.js $n } ; function kb(n) { return n / 1024 } ; print(kb(4096)). ' +
      '$(line) is the values of a command line, $name or $name.field a variable as an argument, ${expression} any value. A loop that runs a program waits for it. execute <file> runs a script file.',
  },
  {
    name: 'programs',
    title: 'Programs',
    keywords: ['program', 'run', 'javascript', 'js', 'wasm', 'webassembly', 'write', 'code', 'app', 'sandbox', 'gadget', 'api', 'syscall', 'pipe', 'start', 'make'],
    text:
      'run <file> [arguments] starts a .js or .wasm program; double-clicking its icon does the same. Ctrl+C stops it, ps lists it, kill <pid> ends it. ' +
      'A JavaScript program may use await at the top and has: args, cwd, print(...), await input(prompt), fs (readFile, writeFile, readBytes, writeBytes, readDir, stat, exists, makeDir, remove, rename, copy), sleep(ms), system(line), exit(), ' +
      'openWindow({ title, content }) with gadgets (text, button, input, textarea, checkbox, row), sound (play, start, stop, beep, sample), ai.ask(question), proc.list(), and pipe (read, readAll, write) to be a stage of a pipeline: list | run Big.js | sort size. ' +
      'It cannot reach the page, the network or browser storage. Example, Hello.js: const name = await input("Name? "); print(`Hello, ${name}!`)',
  },
  {
    name: 'compiler',
    title: 'Compiling WebAssembly',
    keywords: ['compile', 'compiler', 'assemblyscript', 'typescript', 'ts', 'wasm', 'wat', 'assemble', 'webassembly', 'build', 'sys', 'hex', 'binary'],
    text:
      'compile <file.ts> [to <program>] turns AssemblyScript (TypeScript-like) into a .wasm program beside it; assemble <file.wat> does the same for WebAssembly text. ' +
      'Programs import the system library: import { println, args, readLine, readFile } from "sys". Work:Projects holds Hello.ts and Count.ts to change and compile, and Greet.wat. ' +
      'Try: ed Projects/Hello.ts, then compile Projects/Hello.ts, then run Projects/Hello.wasm. The compiler is downloaded the first time (about 3 MB). hex <file> shows the bytes and, for a .wasm file, its instructions.',
  },
  {
    name: 'sound',
    title: 'Sound',
    keywords: ['sound', 'music', 'tune', 'play', 'note', 'beep', 'audio', 'volume', 'song', 'melody', 'wav', '8svx', 'sample', 'loud', 'quiet', 'mute'],
    text:
      'Four channels as on the Amiga. beep; play C4 E4 G4 C5:400 (notes by name or in Hertz, - is a rest, :ms is the length); ' +
      'square, triangle, sawtooth, sine and noise set the sound, len:150 and vol:50 the length and volume of the notes after them: play triangle len:120 C5 E5 G5 -:60. ' +
      'play Projects/Jingle.tune plays a tune file, play Projects/Chime.8svx a recording (8-bit 8SVX or WAV). sound off, sound on, sound stop, sound 50 (volume). Sound starts after the first click or key.',
  },
  {
    name: 'tracker',
    title: 'The tracker',
    keywords: ['tracker', 'compose', 'pattern', 'song', 'music', 'mod', 'sequencer'],
    text:
      'Projects/Tracker.wasm is a four-channel music tracker: double-click it, or cd Projects and run Tracker.wasm (it opens Tracker.song; run Tracker.wasm My.song for another). ' +
      'Shift+Enter plays the song, Enter the pattern, Escape stops. Space switches editing on; the keys Z S X D C V G B H N J M and Q 2 W 3 E R 5 T 6 Y 7 U are a piano. ' +
      'A cell is a note, a sample number and an effect: Cxx volume, Fxx speed, Dxx next position, Bxx jump. The SAVE button writes the song.',
  },
  {
    name: 'processes',
    title: 'Processes',
    keywords: ['process', 'ps', 'kill', 'stop', 'running', 'task', 'monitor', 'status', 'break', 'hang', 'log', 'syslog'],
    text:
      'ps (or status) lists what runs: the Workbench (process 1), each Shell, and programs, compilations, answers and network tools, with what each waits for. ps -l shows more. ' +
      'kill <pid> stops one as Ctrl+C would. Tools > Process Monitor (Alt+P) shows the table live; Stop... ends the selected line. syslog [lines] prints the system log; Tools > System Log shows it live.',
  },
  {
    name: 'network',
    title: 'Network',
    keywords: ['network', 'net', 'ping', 'talk', 'connect', 'machine', 'chat', 'message', 'webrtc', 'friend', 'other', 'internet', 'online'],
    text:
      'The machines of one browser are on a network: net shows this machine and its links, ping <machine> (or ping *) checks who answers, talk <machine> sends typed lines to another machine (run talk on both). ' +
      'Workbench > Connect... joins a machine in another browser over WebRTC: one side makes an invitation code, the other answers it. Only text crosses; programs have no network.',
  },
  {
    name: 'machines',
    title: 'Machines',
    keywords: ['machine', 'machines', 'hypervisor', 'tab', 'clone', 'export', 'import', 'backup', 'name', 'reset', 'several'],
    text:
      'One browser can hold several separate machines, chosen by the address: ?machine=lab. Each has its own disks and runs in one tab at a time. ' +
      'Workbench > Machines... opens the hypervisor: a list of machines with New, Clone, Rename, Export (one file), Import, Delete and Open. Reset to Factory Defaults in the Workbench menu starts this machine afresh.',
  },
  {
    name: 'ai',
    title: 'The language model',
    keywords: ['ai', 'model', 'llm', 'ask', 'chat', 'do', 'aishell', 'assistant', 'install', 'gpt', 'qwen', 'gemma', 'smollm'],
    text:
      'A small language model runs in the browser after you install one in Tools > AI Models (Qwen2.5 0.5B follows requests best). ' +
      'ask <question> answers in the Shell, Tools > Chat (Alt+J) is a conversation, do <request> turns plain words into commands and runs them (asking before deleting), ' +
      'and aishell (or Tools > AI Shell) makes every line a request; start a line with ! to run it as typed. ai lists the models. Programs can use ai.ask.',
  },
];

/** A topic by its name, case aside. */
export function findTopic(name: string): Topic | undefined {
  const lower = name.toLowerCase();
  return TOPICS.find((topic) => topic.name === lower);
}

/** The words of a question, in lower case, `|` kept as one. */
function wordsOf(question: string): string[] {
  return question.toLowerCase().match(/[a-z0-9_.+#]+|\|/g) ?? [];
}

/** How well a topic fits the words of a question: one point for each word a keyword begins. */
function score(topic: Topic, words: string[]): number {
  let points = 0;
  for (const word of words) {
    if (topic.keywords.some((key) => word === key || (key.length > 2 && word.startsWith(key)))) points++;
  }
  return points;
}

/** The topics that fit a question best, best first; none when nothing fits. */
export function pickTopics(question: string, budget: number): Topic[] {
  const words = wordsOf(question);
  const ranked = TOPICS.map((topic, order) => ({ topic, order, points: score(topic, words) }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points || a.order - b.order);
  const picked: Topic[] = [];
  let used = 0;
  for (const { topic } of ranked) {
    const size = topic.text.length + topic.title.length + 4;
    if (used + size > budget) continue;
    picked.push(topic);
    used += size;
  }
  return picked;
}

/** A command as the guide knows it. */
export interface GuideCommand {
  name: string;
  usage: string;
  summary: string;
}

export interface GuideOptions {
  /** What the model is to do, first in the prompt. */
  role: string;
  question: string;
  /** About how many characters the prompt may take. */
  budget: number;
  /** Facts of this machine just now: the current directory, the programs on its disks. */
  facts?: string[];
  /** The commands; those the question names are given with their usage, the rest by name. */
  commands?: GuideCommand[];
}

/**
 * The system prompt for a question: the role, the overview, the facts, the commands the
 * question names (with all names listed), and as many fitting topics as the budget allows
 * (the Shell when none fits). Longest parts last, so that what is cut is the least needed.
 */
export function guidePrompt({ role, question, budget, facts = [], commands = [] }: GuideOptions): string {
  const parts = [role, OVERVIEW, ...facts];
  if (commands.length > 0) {
    const words = new Set(wordsOf(question));
    const named = commands.filter((command) => words.has(command.name));
    parts.push(`Shell commands: ${commands.map((command) => command.name).join(', ')}.`);
    for (const command of named) parts.push(`${command.usage} - ${command.summary}`);
  }
  const used = parts.reduce((sum, part) => sum + part.length + 1, 0);
  let topics = pickTopics(question, budget - used);
  if (topics.length === 0) topics = pickTopics('shell', budget - used);
  for (const topic of topics) parts.push(`${topic.title}: ${topic.text}`);
  return parts.join('\n');
}

/** How many programs `programsOn` names at most. */
const MAX_PROGRAMS = 20;

/** The programs on the disks (.js and .wasm files, two drawers deep), as paths. */
export function programsOn(fs: FileSystem): string[] {
  const found: string[] = [];
  const visit = (path: string, depth: number) => {
    let entries;
    try {
      entries = fs.readDir(path);
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_PROGRAMS) return;
      const child = path.endsWith(':') ? `${path}${entry.name}` : `${path}/${entry.name}`;
      if (entry.type === 'dir') {
        if (depth < 2 && entry.name.toLowerCase() !== 'trashcan') visit(child, depth + 1);
      } else if (/\.(js|wasm)$/i.test(entry.name)) {
        found.push(child);
      }
    }
  };
  for (const volume of fs.volumes()) visit(`${volume.name}:`, 0);
  return found;
}

/** The facts of a machine for the model: where the Shell stands and what can be run. */
export function machineFacts(fs: FileSystem, cwd?: string): string[] {
  const facts: string[] = [];
  if (cwd) facts.push(`The current directory is ${cwd}.`);
  const programs = programsOn(fs);
  if (programs.length > 0) facts.push(`Programs on the disks: ${programs.join(', ')}.`);
  return facts;
}
