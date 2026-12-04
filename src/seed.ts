import { fromBase64, resolvePath, type FileSystem } from './fs';
import { encode8svx } from './sound/pcm';
import { PROGRAMS } from './seed-programs.generated';
import countSource from '../userland/programs/Count.ts?raw';
import greetSource from '../userland/programs/Greet.wat?raw';
import helloSource from '../userland/programs/Hello.ts?raw';
import jingleSource from '../userland/programs/Jingle.tune?raw';
import trackerSong from '../userland/programs/Tracker.song?raw';
import trackerSource from '../userland/programs/Tracker.wat?raw';
import tuneSource from '../userland/programs/Tune.js?raw';
import type { StorageBackend } from './storage/backend';

/** The script every new Shell runs when it opens. */
export const STARTUP_SEQUENCE = 'System:S/Startup-Sequence';

/**
 * A recording to try `play` on: a bell, made here rather than kept as bytes. Three tones
 * that die away at their own pace, 0.7 seconds at 8000 values a second.
 */
function chime(): Uint8Array {
  const rate = 8000;
  const data = new Int8Array(5600);
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    const tone = (hz: number, level: number, fall: number) => level * Math.exp(-t * fall) * Math.sin(2 * Math.PI * hz * t);
    data[i] = Math.round(120 * (tone(880, 0.5, 5) + tone(1760, 0.3, 8) + tone(2637, 0.2, 12)));
  }
  return encode8svx({ data, rate, loop: false });
}

/**
 * What a new disk holds. A string is a text file's contents, bytes a binary file's; null
 * makes a directory. The WebAssembly programs are compiled from userland/programs, and their
 * sources lie beside them, to be changed and compiled again with `compile`, or, for the
 * tracker, which is written in WebAssembly text, with `assemble`.
 */
const SEED: Record<string, Record<string, string | Uint8Array | null>> = {
  System: {
    Prefs: null,
    'S/Startup-Sequence': [
      '; Runs every time a Shell opens.',
      '; Add a line with:  echo "echo hello" >>System:S/Startup-Sequence',
      'echo "Browser OS 0.1"',
      'echo "Type *"help*" for a list of commands."',
      '',
    ].join('\n'),
  },
  Work: {
    Projects: null,
    'Projects/Hello.js': [
      '// A Browser OS program. Start it with a double click on its icon, or in a Shell',
      '// with:  run Projects/Hello.js   (Edit in the Icons menu opens this text.)',
      '//',
      '// Programs are JavaScript. Besides the language they have only the system calls:',
      '//   print(text)                 show a line',
      '//   await input(prompt)         ask for a line',
      '//   await sleep(ms)             wait',
      '//   await fs.readFile(path)     also writeFile, readDir, stat, exists, makeDir,',
      '//                               remove, rename, copy',
      '//   await system(line)          run a Shell command: { output, ok }',
      '//   args, cwd, exit()',
      '//   await openWindow(...)       a window of its own; see Counter.js',
      "//   await sound.play('C4 E4')   sound; see Tune.js",
      '',
      "const name = args[0] || (await input('What is your name? '));",
      'print(`Hello, ${name}!`);',
      '',
      'const entries = await fs.readDir(cwd);',
      'print(`${cwd} holds ${entries.length} things:`);',
      "for (const entry of entries) print(`  ${entry.name}${entry.type === 'dir' ? ' (dir)' : ''}`);",
      '',
    ].join('\n'),
    'Projects/Counter.js': [
      '// A program with a window. A program cannot draw; it describes what its window',
      '// shows as a list of gadgets, and waits for what happens in it.',
      '//',
      '// Gadgets: a string (a line of text), and objects of type',
      "//   'button'   { id, label }",
      "//   'input'    { id, label, value }      'textarea' { id, label, value, rows }",
      "//   'checkbox' { id, label, checked }    'row'      { children: [...] }",
      '// An event is { type: \'click\' or \'enter\', id, values } or { type: \'close\' };',
      '// values holds what the fields and checkboxes contain, by id.',
      '',
      'let count = 0;',
      'const view = () => [',
      '  `Count: ${count}`,',
      "  { type: 'input', id: 'step', label: 'Step' },",
      "  { type: 'row', children: [",
      "    { type: 'button', id: 'add', label: 'Add' },",
      "    { type: 'button', id: 'reset', label: 'Reset' },",
      '  ] },',
      '];',
      '',
      "const win = await openWindow({ title: 'Counter', width: 320, height: 240, content: view() });",
      'for (;;) {',
      '  const event = await win.event();',
      "  if (event.type === 'close') break;",
      "  if (event.id === 'reset') count = 0;",
      '  else count += Number(event.values.step) || 1;',
      '  await win.show(view());',
      '}',
      '',
    ].join('\n'),
    'Projects/Tune.js': tuneSource,
    'Projects/Jingle.tune': jingleSource,
    'Projects/Chime.8svx': chime(),
    'Projects/Hello.ts': helloSource,
    'Projects/Count.ts': countSource,
    'Projects/Greet.wat': greetSource,
    'Projects/Hello.wasm': fromBase64(PROGRAMS.Hello!),
    'Projects/Count.wasm': fromBase64(PROGRAMS.Count!),
    'Projects/Tracker.wat': trackerSource,
    'Projects/Tracker.wasm': fromBase64(PROGRAMS.Tracker!),
    'Projects/Tracker.song': trackerSong,
    Downloads: null,
    ReadMe: [
      'Welcome to Browser OS.',
      '',
      'Your files live in this browser, on this device only.',
      'System: and Work: are kept between visits. RAM: is emptied on reload.',
      '',
      'Things to try:',
      '  dir                        show what is here',
      '  cd Projects                go into a directory, "cd /" goes back up',
      '  makedir Demo               create a directory',
      '  echo "some text" >Notes    create a file',
      '  type Notes                 show a file',
      '  delete Notes               delete it again',
      '  info                       show the disks and their free space',
      '  run Projects/Hello.js      run a JavaScript program (ed opens it)',
      '  run Projects/Hello.wasm    run a WebAssembly program',
      '  compile Projects/Hello.ts  compile its source again (ed opens it)',
      '  assemble Projects/Greet.wat  make a program from WebAssembly text',
      '  hex Projects/Hello.wasm    look at the bytes of a program, and change them',
      '  run Projects/Count.wasm ReadMe   count the lines, words and bytes of a file',
      '  run Projects/Tune.js       hear a program play a tune',
      '  play C4 E4 G4 C5:400       play notes; "play Projects/Jingle.tune" plays a file',
      '  play Projects/Chime.8svx   play a recording (8SVX or WAV, 8 bit); so does a double click',
      '  cd Projects',
      '  run Tracker.wasm           a music tracker with four channels, or double-click it:',
      '                             Shift+Enter plays its song, Space switches editing on.',
      '                             "ed Tracker.wat" shows its text, which lists all keys,',
      '                             and "assemble Tracker.wat" makes the program anew',
      '',
    ].join('\n'),
  },
};

/**
 * Fills each standard volume once, the first time it is seen empty.
 * A marker in `backend` records that, so deleting the seeded files does not bring them back.
 */
export function seedVolumes(fs: FileSystem, backend: StorageBackend): void {
  for (const [volume, entries] of Object.entries(SEED)) {
    const marker = `bos:seeded:${volume.toLowerCase()}`;
    if (backend.get(marker) !== null) continue;
    if (fs.readDir(`${volume}:`).length === 0) {
      for (const [path, content] of Object.entries(entries)) {
        const full = `${volume}:${path}`;
        if (content === null) {
          fs.makeDir(full, { parents: true });
        } else {
          fs.makeDir(resolvePath('/', full), { parents: true }); // the file's directory
          if (typeof content === 'string') fs.writeFile(full, content);
          else fs.writeBytes(full, content);
        }
      }
    }
    backend.set(marker, '1');
  }
}
