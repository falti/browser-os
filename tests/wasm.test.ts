import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, fromBase64, Volume } from '../src/fs';
import { createSyscalls, ProcessTable, startProcess, type ProcessEnv } from '../src/process';
import { PROGRAMS as SEEDED } from '../src/seed-programs.generated';
import { Shell } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';
import { PROGRAMS as FIXTURES } from './fixtures/wasm.generated';
import { nodeSandbox } from './helpers/node-sandbox';

// These run the real compiled modules (see scripts/build-userland.mjs) through the same
// worker code as the browser does, in a Node context that stands in for the worker. Node
// needs --experimental-wasm-jspi for that, which vite.config.ts passes.

let fs: FileSystem;
let printed: string[];
let asked: string[];
let env: ProcessEnv;

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  fs.makeDir('RAM:Box');
  fs.writeFile('RAM:Box/Notes', 'one two\nthree äö\n');
  printed = [];
  asked = [];
  const shell = new Shell(fs);
  env = {
    fs,
    cwd: 'RAM:Box',
    print: (text) => printed.push(text),
    input: async (prompt) => {
      asked.push(prompt);
      return 'Ada';
    },
    system: (line) => shell.run(line),
  };
});

function run(image: Uint8Array, args: string[] = [], sandbox = nodeSandbox(), name = 'RAM:Box/Test.wasm') {
  return new Promise<string | undefined>((resolve) => {
    startProcess({ name, source: image, args, env, sandbox, onExit: resolve });
  });
}

const hello = fromBase64(SEEDED.Hello!);
const count = fromBase64(SEEDED.Count!);
const files = fromBase64(FIXTURES.Files!);
const procs = fromBase64(FIXTURES.Procs!);

describe('a WebAssembly program', () => {
  it('gets its arguments, prints line by line and lists the current directory', async () => {
    expect(await run(hello, ['Grace'])).toBeUndefined();
    expect(printed).toEqual(['Hello, Grace, from WebAssembly!', 'This drawer holds 1 things:', '  Notes']);
    expect(asked).toEqual([]);
  });

  it('asks on the command line, with what it printed last as the prompt', async () => {
    expect(await run(hello)).toBeUndefined();
    expect(asked).toEqual(['What is your name? ']);
    expect(printed[0]).toBe('Hello, Ada, from WebAssembly!');
  });

  it('reads files as bytes', async () => {
    fs.writeBytes('RAM:Box/blob', Uint8Array.of(0, 10, 255, 32, 65));
    expect(await run(count, ['Notes', 'RAM:Box/blob'])).toBeUndefined();
    expect(printed).toEqual(['      2       4      19  Notes', '      1       3       5  RAM:Box/blob']);
  });

  it('asks for a file when it is started without one, as by a double click', async () => {
    fs.writeFile('RAM:Box/Ada', 'x y\n');
    expect(await run(count)).toBeUndefined();
    expect(asked).toEqual(['Count which file? ']);
    expect(printed).toEqual(['      1       2       4  Ada']);
  });

  it('fails with its return code, after printing why', async () => {
    expect(await run(count, ['Nothing'], nodeSandbox(), 'RAM:Box/Count.wasm')).toBe('Count.wasm failed returncode 20');
    expect(printed).toEqual(["Count: can't open Nothing: object not found"]);
  });

  it('creates, writes, appends, reads back and removes, and keeps what it left open', async () => {
    expect(await run(files, [], nodeSandbox(), 'RAM:Box/Files.wasm')).toBeUndefined();
    expect(printed).toEqual([
      'argv0=Files.wasm',
      'again: object already exists',
      'bytes back: ok',
      'text size: 31',
      'dir: yes',
      'gone: object not found',
    ]);
    expect(fs.readBytes('RAM:Box/Out/bytes')).toEqual(Uint8Array.from({ length: 256 }, (_, i) => i));
    expect(fs.stat('RAM:Box/Out/bytes').binary).toBe(true);
    expect(fs.readFile('RAM:Box/Out/text')).toBe('first\nzweite Zeile: äöü €\n');
    expect(fs.readFile('RAM:Box/Out/unclosed')).toBe('kept');
    expect(fs.exists('RAM:Box/Out/gone')).toBe(false);
  });

  it('saves its files also when it ends with a failure', async () => {
    expect(await run(files, ['5'], nodeSandbox(), 'RAM:Box/Files.wasm')).toBe('Files.wasm failed returncode 5');
    expect(fs.readFile('RAM:Box/Out/unclosed')).toBe('kept');
  });

  it('is refused politely when the file is no module', async () => {
    const error = await run(Uint8Array.of(0, 1, 2, 3), [], nodeSandbox(), 'RAM:junk.wasm');
    expect(error).toMatch(/^junk\.wasm: Not a program this system can run \(/);
    expect(printed).toEqual([]);
  });

  it('is refused politely where the browser cannot suspend WebAssembly', async () => {
    const without = { WebAssembly: { instantiate: WebAssembly.instantiate } };
    const error = await run(hello, [], nodeSandbox(without), 'RAM:Box/Hello.wasm');
    expect(error).toMatch(/^Hello\.wasm: This browser cannot run WebAssembly programs yet/);
  });
});

describe('the Shell', () => {
  it('hands run the bytes of a binary file and the text of any other', () => {
    fs.writeBytes('RAM:Box/Hello.wasm', hello);
    const started: (string | Uint8Array)[] = [];
    const shell = new Shell(fs, { cwd: 'RAM:Box', host: { runProgram: (_path, source) => started.push(source) } });
    expect(shell.run('run Hello.wasm').ok).toBe(true);
    shell.resume(false);
    fs.writeFile('RAM:Box/p.js', 'print(1)');
    expect(shell.run('run p.js').ok).toBe(true);
    expect(started).toEqual([hello, 'print(1)']);
  });

  it('says how a program is started when it is named like a command or a script', () => {
    fs.writeBytes('RAM:Box/Hello.wasm', hello);
    fs.writeBytes('RAM:Box/blob', Uint8Array.of(0, 255));
    const shell = new Shell(fs, { cwd: 'RAM:Box' });
    expect(shell.run('Hello.wasm')).toMatchObject({ ok: false, output: 'Hello.wasm: Unknown command. To start a program: run Hello.wasm' });
    expect(shell.run('Missing.wasm')).toMatchObject({ ok: false, output: 'Missing.wasm: Unknown command' });
    expect(shell.run('Notes')).toMatchObject({ ok: false, output: 'Notes: Unknown command' });
    expect(shell.run('execute Hello.wasm')).toMatchObject({
      ok: false,
      output: 'execute: Hello.wasm is not a script. To start a program: run Hello.wasm',
    });
    expect(shell.run('execute blob')).toMatchObject({ ok: false, output: 'execute: blob is not a script' });
  });

  it('does not open a binary file in the editor', () => {
    fs.writeBytes('RAM:Box/Hello.wasm', hello);
    const edited: string[] = [];
    const bytes: string[] = [];
    const shell = new Shell(fs, { cwd: 'RAM:Box', host: { edit: (path) => edited.push(path), hex: (path) => bytes.push(path) } });
    expect(shell.run('ed Hello.wasm')).toMatchObject({ ok: false, output: 'Hello.wasm: Object is not a text file' });
    // The hex editor takes a file of any kind, and one that is yet to be.
    expect(shell.run('hex Hello.wasm').ok).toBe(true);
    expect(shell.run('hex Notes').ok).toBe(true);
    expect(shell.run('hex New.bin').ok).toBe(true);
    expect(shell.run('hex RAM:Box')).toMatchObject({ ok: false, output: 'RAM:Box: Object is not a file' });
    expect(new Shell(fs).run('hex RAM:Box/Notes')).toMatchObject({ ok: false, output: 'hex: No window system' });
    expect(bytes).toEqual(['RAM:Box/Hello.wasm', 'RAM:Box/Notes', 'RAM:Box/New.bin']);
    expect(shell.run('ed Notes').ok).toBe(true);
    expect(edited).toEqual(['RAM:Box/Notes']);
  });
});

describe('the byte system calls', () => {
  it('read and write bytes, and take nothing else for bytes', () => {
    const call = createSyscalls(env);
    call('fs.writeBytes', ['blob', Uint8Array.of(0, 255)]);
    call('fs.writeBytes', ['blob', Uint8Array.of(7), true]);
    expect(call('fs.readBytes', ['blob'])).toEqual(Uint8Array.of(0, 255, 7));
    for (const bad of ['text', [1, 2], new Uint16Array(2), new ArrayBuffer(2), { length: 2 }, null]) {
      expect(() => call('fs.writeBytes', ['blob', bad])).toThrow('content must be a Uint8Array');
    }
    expect(fs.readBytes('RAM:Box/blob')).toEqual(Uint8Array.of(0, 255, 7));
  });
});

describe('the process table from WebAssembly', () => {
  it('lists every process with the program itself marked, the command line whole', async () => {
    const table = new ProcessTable({ now: () => Date.now() - 65_000 });
    table.start({ kind: 'js', command: 'RAM:Box/Tune.js "two words"', shell: 2 }).call('input', []);
    const me = table.start({ kind: 'wasm', command: 'RAM:Box/Procs.wasm', shell: 1 });
    env = { ...env, processes: () => table.list(), pid: me.pid };
    expect(await run(procs, [], nodeSandbox(), 'RAM:Box/Procs.wasm')).toBeUndefined();
    expect(printed).toEqual(['1|2|input|65|other|js|RAM:Box/Tune.js "two words"', '2|1|running|65|self|wasm|RAM:Box/Procs.wasm', 'done']);
  });

  it('is refused politely without a table', async () => {
    expect(await run(procs, [], nodeSandbox(), 'RAM:Box/Procs.wasm')).toBeUndefined();
    expect(printed).toEqual(['no table: 28']);
  });
});
