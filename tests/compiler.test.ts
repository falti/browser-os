import { beforeEach, describe, expect, it } from 'vitest';
import { compileProgram } from '../src/compiler/asc';
import { assembleProgram } from '../src/compiler/wat';
import { Compiler, compilerPath, type CompilerWorker } from '../src/compiler';
import type { FromCompiler, ToCompiler } from '../src/compiler/protocol';
import { FileSystem, fromBase64, Volume } from '../src/fs';
import { startProcess } from '../src/process';
import { PROGRAMS } from '../src/seed-programs.generated';
import { Shell } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';
import greetSource from '../userland/programs/Greet.wat?raw';
import helloSource from '../userland/programs/Hello.ts?raw';
import { nodeSandbox } from './helpers/node-sandbox';

// The real compiler runs here, in this thread, behind the same messages as in the browser.

let fs: FileSystem;
let workers: FakeWorker[];

/** The compiler worker without a thread: the same protocol around the same compiler. */
class FakeWorker implements CompilerWorker {
  onmessage: ((event: { data: FromCompiler }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  terminated = false;
  jobs = 0;
  /** Set to keep the worker from ever answering. */
  silent = false;
  private readonly waiting = new Map<number, (text: string | null) => void>();
  private nextId = 1;

  constructor() {
    workers.push(this);
  }

  private send(message: FromCompiler): void {
    queueMicrotask(() => this.terminated || this.onmessage?.({ data: structuredClone(message) }));
  }

  postMessage(message: ToCompiler): void {
    if (this.terminated || this.silent) return;
    if (message.t === 'file') {
      this.waiting.get(message.id)?.(message.text);
      this.waiting.delete(message.id);
      return;
    }
    this.jobs++;
    const read = (name: string) =>
      new Promise<string | null>((resolve) => {
        const id = this.nextId++;
        this.waiting.set(id, resolve);
        this.send({ t: 'read', id, name });
      });
    if (message.t === 'assemble') this.send({ t: 'done', ...assembleProgram(message.name, message.text) });
    else void compileProgram(message.entry, read).then((output) => this.send({ t: 'done', ...output }));
  }

  terminate(): void {
    this.terminated = true;
  }
}

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  fs.makeDir('RAM:Box');
  workers = [];
});

interface Outcome {
  error: string | undefined;
  printed: string[];
}

function compile(compiler: Compiler, source: string, output: string): Promise<Outcome> & { kill(reason?: string): void } {
  const printed: string[] = [];
  let job!: { kill(reason?: string): void };
  const promise = new Promise<Outcome>((resolve) => {
    job = compiler.start({ source, output, print: (text) => printed.push(text), onExit: (error) => resolve({ error, printed }) });
  });
  return Object.assign(promise, { kill: (reason?: string) => job.kill(reason) });
}

const newCompiler = (options = {}) => new Compiler(fs, () => new FakeWorker(), { patience: 60_000, ...options });

function runProgram(path: string, args: string[] = []): Promise<{ error: string | undefined; printed: string[] }> {
  const printed: string[] = [];
  return new Promise((resolve) => {
    startProcess({
      name: path,
      source: fs.readBytes(path),
      args,
      env: { fs, cwd: 'RAM:Box', print: (text) => printed.push(text), input: async () => '', system: () => ({ output: '', ok: true }) },
      sandbox: nodeSandbox(),
      onExit: (error) => resolve({ error, printed }),
    });
  });
}

describe('compilerPath', () => {
  it('turns the compiler\'s file names into paths beside the source', () => {
    expect(compilerPath('Hello.ts', 'RAM:Box')).toBe('RAM:Box/Hello.ts');
    expect(compilerPath('./lib/util.ts', 'RAM:Box')).toBe('RAM:Box/lib/util.ts');
    expect(compilerPath('../Other/up.ts', 'RAM:Box/In')).toBe('RAM:Box/Other/up.ts');
    expect(compilerPath('a/../b.ts', 'RAM:')).toBe('RAM:b.ts');
    expect(compilerPath('../../../x.ts', 'RAM:Box')).toBe('RAM:x.ts');
  });
});

describe('the compiler', () => {
  it('makes of the shipped source exactly the shipped program', async () => {
    const { binary, messages } = await compileProgram('Hello.ts', async (name) => (name === 'Hello.ts' ? helloSource : null));
    expect(messages).toBe('');
    expect(binary).toEqual(fromBase64(PROGRAMS.Hello!));
  });

  it('compiles a source on disk into a program that runs', async () => {
    fs.writeFile('RAM:Box/Twice.ts', 'import { args, println } from "sys";\nprintln((I32.parseInt(args()[1]) * 2).toString());\n');
    const log = new SysLog();
    const outcome = await compile(newCompiler({ log }), 'RAM:Box/Twice.ts', 'RAM:Box/Twice.wasm');
    expect(outcome.error).toBeUndefined();
    expect(outcome.printed).toEqual([`Twice.wasm: ${fs.stat('RAM:Box/Twice.wasm').size} bytes`]);
    expect(fs.stat('RAM:Box/Twice.wasm').binary).toBe(true);
    expect(await runProgram('RAM:Box/Twice.wasm', ['21'])).toEqual({ error: undefined, printed: ['42'] });
    expect(log.entries().filter((e) => e.source === 'compiler').map((e) => `${e.level} ${e.message}`)).toEqual([
      'info compile RAM:Box/Twice.ts',
      'info RAM:Box/Twice.ts compiled to RAM:Box/Twice.wasm',
    ]);
  });

  it('follows imports to files beside the source and above it', async () => {
    fs.makeDir('RAM:Box/App/lib', { parents: true });
    fs.writeFile('RAM:Box/shared.ts', 'export const GREETING: string = "hi";\n');
    fs.writeFile('RAM:Box/App/lib/shout.ts', 'export function shout(s: string): string { return s.toUpperCase() + "!"; }\n');
    fs.writeFile(
      'RAM:Box/App/Main.ts',
      'import { println } from "sys";\nimport { shout } from "./lib/shout";\nimport { GREETING } from "../shared";\nprintln(shout(GREETING));\n',
    );
    expect((await compile(newCompiler(), 'RAM:Box/App/Main.ts', 'RAM:Box/Main.wasm')).error).toBeUndefined();
    expect((await runProgram('RAM:Box/Main.wasm')).printed).toEqual(['HI!']);
  });

  it('reports mistakes with their place and writes nothing', async () => {
    fs.writeFile('RAM:Box/Bad.ts', 'import { println } from "sys";\nprintln(nothing);\n');
    const { error, printed } = await compile(newCompiler(), 'RAM:Box/Bad.ts', 'RAM:Box/Bad.wasm');
    expect(error).toBe('Bad.ts: 1 compile error(s)');
    expect(printed.join('\n')).toContain("ERROR TS2304: Cannot find name 'nothing'.");
    expect(printed.join('\n')).toContain('in Bad.ts(2,9)');
    expect(printed.join('\n')).not.toContain('FAILURE');
    expect(fs.exists('RAM:Box/Bad.wasm')).toBe(false);
  });

  it('does not find a missing import, nor take a binary file for a source', async () => {
    fs.writeBytes('RAM:Box/blob.ts', Uint8Array.of(0, 1, 2));
    fs.writeFile('RAM:Box/A.ts', 'import { x } from "./blob";\nimport { y } from "./gone";\n');
    const { error, printed } = await compile(newCompiler(), 'RAM:Box/A.ts', 'RAM:Box/A.wasm');
    expect(error).toBe('A.ts: 2 parse error(s)');
    expect(printed.join('\n')).toContain("File 'blob.ts' not found.");
    expect(printed.join('\n')).toContain("File 'gone.ts' not found.");
  });

  it('says so when the program does not fit on the disk', async () => {
    const small = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 200 })]);
    small.writeFile('RAM:P.ts', 'import { println } from "sys";\nprintln("x");\n');
    const compiler = new Compiler(small, () => new FakeWorker(), { patience: 60_000 });
    expect((await compile(compiler, 'RAM:P.ts', 'RAM:P.wasm')).error).toBe('RAM: Disk full');
  });

  it('keeps its worker for the next job, and gives two jobs at once a worker each', async () => {
    fs.writeFile('RAM:Box/P.ts', 'import { println } from "sys";\nprintln("x");\n');
    const compiler = newCompiler();
    await compile(compiler, 'RAM:Box/P.ts', 'RAM:Box/P.wasm');
    await compile(compiler, 'RAM:Box/P.ts', 'RAM:Box/P.wasm');
    expect(workers.map((w) => w.jobs)).toEqual([2]);
    await Promise.all([compile(compiler, 'RAM:Box/P.ts', 'RAM:Box/1.wasm'), compile(compiler, 'RAM:Box/P.ts', 'RAM:Box/2.wasm')]);
    expect(workers.map((w) => [w.jobs, w.terminated])).toEqual([
      [3, false],
      [1, true],
    ]);
  });

  it('can be stopped, and the worker goes with it', async () => {
    fs.writeFile('RAM:Box/P.ts', 'import { println } from "sys";\nprintln("x");\n');
    const job = compile(newCompiler(), 'RAM:Box/P.ts', 'RAM:Box/P.wasm');
    job.kill('*** Break');
    expect(await job).toEqual({ error: '*** Break', printed: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(workers[0]!.terminated).toBe(true);
    expect(fs.exists('RAM:Box/P.wasm')).toBe(false);
  });

  it('tells of a slow start and gives up on a compiler that never answers', async () => {
    fs.writeFile('RAM:Box/P.ts', '');
    const compiler = new Compiler(
      fs,
      () => {
        const worker = new FakeWorker();
        worker.silent = true;
        return worker;
      },
      { patience: 5, timeout: 40 },
    );
    expect(await compile(compiler, 'RAM:Box/P.ts', 'RAM:Box/P.wasm')).toEqual({
      error: 'The compiler took too long and was stopped',
      printed: ['Loading the compiler...'],
    });
    expect(workers[0]!.terminated).toBe(true);
  });
});

describe('the assembler', () => {
  const ADD = '(module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))';

  it('writes the bytes one would write by hand', () => {
    const { binary, messages } = assembleProgram('Add.wat', ADD);
    const hex = '0061736d01000000' + '0107016002' + '7f7f017f' + '03020100' + '070701036164640000' + '0a09010700200020016a0b';
    expect([...binary!].map((b) => b.toString(16).padStart(2, '0')).join('')).toBe(hex);
    expect(messages).toBe('Add.wat: no export "_start" and "memory", so "run" cannot start it');
  });

  it('assembles the shipped text into a program that runs', async () => {
    fs.writeFile('RAM:Box/Greet.wat', greetSource);
    const log = new SysLog();
    const compiler = newCompiler({ log });
    const outcome = await compile(compiler, 'RAM:Box/Greet.wat', 'RAM:Box/Greet.wasm');
    expect(outcome).toEqual({ error: undefined, printed: [`Greet.wasm: ${fs.stat('RAM:Box/Greet.wasm').size} bytes`] });
    expect(await runProgram('RAM:Box/Greet.wasm')).toEqual({ error: undefined, printed: ['Greetings from the assembler!'] });
    expect(log.entries().filter((e) => e.source === 'compiler').map((e) => `${e.level} ${e.message}`)).toEqual([
      'info assemble RAM:Box/Greet.wat',
      'info RAM:Box/Greet.wat assembled to RAM:Box/Greet.wasm',
    ]);
    // The same worker serves the compiler next.
    fs.writeFile('RAM:Box/One.ts', 'import { println } from "sys";\nprintln("1");\n');
    expect((await compile(compiler, 'RAM:Box/One.ts', 'RAM:Box/One.wasm')).error).toBeUndefined();
    expect(workers).toHaveLength(1);
  });

  it('names the place of a mistake and writes nothing', async () => {
    fs.writeFile('RAM:Box/Bad.wat', '(module\n  (func (result i32)\n    i32.frobnicate))\n');
    const outcome = await compile(newCompiler(), 'RAM:Box/Bad.wat', 'RAM:Box/Bad.wasm');
    expect(outcome.error).toBe('Bad.wat: Not assembled');
    expect(outcome.printed).toEqual(['Bad.wat:3:4: unrecognized instruction']);
    expect(fs.exists('RAM:Box/Bad.wasm')).toBe(false);
  });

  it('lets the engine refuse what the parser took', () => {
    const { binary, messages } = assembleProgram('Wrong.wat', '(module (func (result i32) (i64.const 1)))');
    expect(binary).toBeUndefined();
    expect(messages).toMatch(/^Wrong\.wat: .*i32/);
  });

  it('does not take a binary file for a text', async () => {
    fs.writeBytes('RAM:Box/Bin.wat', new Uint8Array([0, 1, 2, 255]));
    const outcome = await compile(newCompiler(), 'RAM:Box/Bin.wat', 'RAM:Box/Bin.wasm');
    expect(outcome).toEqual({ error: 'Bin.wat: Object is not a text file', printed: [] });
  });
});

describe('the assemble command', () => {
  it('takes .wat files, as compile takes .ts files', () => {
    const calls: [string, string][] = [];
    fs.writeFile('RAM:Box/Greet.wat', '');
    fs.writeFile('RAM:Box/Hello.ts', '');
    const shell = new Shell(fs, { cwd: 'RAM:', host: { compile: (source, output) => calls.push([source, output]) } });
    const run = (line: string) => {
      const result = shell.run(line);
      if (shell.busy) shell.resume(false);
      return result;
    };
    expect(run('assemble box/greet.wat').ok).toBe(true);
    expect(run('wat2wasm Box/Greet.wat to RAM:G.wasm').ok).toBe(true);
    expect(run('assemble Box/Hello.ts')).toMatchObject({ ok: false, output: 'assemble: The source must be a .wat file' });
    expect(run('compile Box/Greet.wat')).toMatchObject({ ok: false, output: 'compile: The source must be a .ts file' });
    expect(calls).toEqual([
      ['RAM:Box/Greet.wat', 'RAM:Box/Greet.wasm'],
      ['RAM:Box/Greet.wat', 'RAM:G.wasm'],
    ]);
  });
});

describe('the compile command', () => {
  const calls: [string, string][] = [];
  let shell: Shell;

  beforeEach(() => {
    calls.length = 0;
    fs.writeFile('RAM:Box/Hello.ts', '');
    fs.writeFile('RAM:Box/Notes', '');
    fs.makeDir('RAM:Bin');
    shell = new Shell(fs, { cwd: 'RAM:', host: { compile: (source, output) => calls.push([source, output]) } });
  });

  const run = (line: string) => {
    const result = shell.run(line);
    if (shell.busy) shell.resume(false);
    return result;
  };

  it('writes the program beside the source unless told where', () => {
    expect(run('compile box/hello.ts').ok).toBe(true);
    expect(run('compile Box/Hello.ts to Out.wasm').ok).toBe(true);
    expect(run('asc Box/Hello.ts Bin').ok).toBe(true);
    expect(calls).toEqual([
      ['RAM:Box/Hello.ts', 'RAM:Box/Hello.wasm'],
      ['RAM:Box/Hello.ts', 'RAM:Out.wasm'],
      ['RAM:Box/Hello.ts', 'RAM:Bin/Hello.wasm'],
    ]);
  });

  it('refuses what is not a source file', () => {
    expect(run('compile Box/Notes')).toMatchObject({ ok: false, output: 'compile: The source must be a .ts file' });
    expect(run('compile Box')).toMatchObject({ ok: false, output: 'Box: Object is not a file' });
    expect(run('compile Box/Gone.ts')).toMatchObject({ ok: false, output: 'Gone.ts: Object not found' });
    expect(run('compile')).toMatchObject({ ok: false, output: 'Required argument missing' });
    expect(calls).toEqual([]);
  });

  it('fails politely without a window system', () => {
    expect(new Shell(fs).run('compile RAM:Box/Hello.ts')).toMatchObject({ ok: false, output: 'compile: No window system' });
  });

  it('makes a script wait, and stops it when the compilation fails', () => {
    fs.writeFile('RAM:build', 'compile Box/Hello.ts\necho built\n');
    expect(shell.run('execute build')).toMatchObject({ ok: true, output: '' });
    expect(shell.busy).toBe(true);
    expect(shell.run('echo hi').ok).toBe(true);
    expect(shell.run('compile Box/Hello.ts')).toMatchObject({ ok: false, output: 'compile: A program is already running in this Shell' });
    expect(shell.resume(false)).toMatchObject({ ok: true, output: 'built' });

    shell.run('execute build');
    expect(shell.resume(true)).toMatchObject({ ok: false, output: 'Script stopped at line 1' });
  });
});
