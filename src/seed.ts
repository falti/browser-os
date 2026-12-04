import { resolvePath, type FileSystem } from './fs';
import type { StorageBackend } from './storage/backend';

/** The script every new Shell runs when it opens. */
export const STARTUP_SEQUENCE = 'System:S/Startup-Sequence';

/** What a new disk holds. A string is a file's contents; null makes a directory. */
const SEED: Record<string, Record<string, string | null>> = {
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
          fs.writeFile(full, content);
        }
      }
    }
    backend.set(marker, '1');
  }
}
