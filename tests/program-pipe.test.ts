import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, fromBase64, Volume } from '../src/fs';
import { createSyscalls, pipeOf, startProcess, SyscallError, type ProcessEnv } from '../src/process';
import { Shell } from '../src/shell';
import type { ShellPipe } from '../src/shell/commands';
import { copyValue, ValueError, type Value } from '../src/shell/value';
import { MemoryBackend } from '../src/storage/backend';
import { PROGRAMS as FIXTURES } from './fixtures/wasm.generated';
import { nodeSandbox } from './helpers/node-sandbox';

let fs: FileSystem;
let printed: string[];
let written: Value[];
let env: ProcessEnv;

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  printed = [];
  written = [];
  env = {
    fs,
    cwd: 'RAM:',
    print: (text) => printed.push(text),
    input: async () => '',
    system: () => ({ output: '', ok: true, clear: false }),
    pipe: pipeOf([1, 'two', { three: 3 }], (values) => written.push(...values)),
  };
});

describe('copyValue', () => {
  const copy = (value: unknown, size = 1000) => copyValue(value, { size });

  it('copies JSON data and nothing else', () => {
    const value = { a: [1, 'x', null, true, { b: -2.5 }] };
    expect(copy(value)).toEqual(value);
    expect(copy(value)).not.toBe(value);
    expect(Object.getPrototypeOf(copy(JSON.parse('{"__proto__":{"x":1}}')))).toBe(Object.prototype);
    for (const bad of [undefined, NaN, Infinity, () => 1, Symbol('s'), 1n, new Date(0), new Map(), Object.create({ a: 1 })]) {
      expect(() => copy(bad), String(bad)).toThrow(ValueError);
    }
  });

  it('runs no getter and keeps within its budget and depth', () => {
    let ran = false;
    const getter = Object.defineProperty({}, 'x', { enumerable: true, get: () => ((ran = true), 1) });
    expect(() => copy(getter)).toThrow(ValueError);
    expect(ran).toBe(false);
    expect(() => copy('x'.repeat(2000))).toThrow(ValueError);
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(() => copy(deep, 1e6)).toThrow(ValueError);
  });
});

describe('pipe system calls', () => {
  it('read in batches and write checked copies', () => {
    const call = createSyscalls(env);
    expect(call('pipe.read', [2])).toEqual([1, 'two']);
    expect(call('pipe.read', [])).toEqual([{ three: 3 }]);
    expect(call('pipe.read', [])).toEqual([]);
    const record = { a: 1 };
    call('pipe.write', [[record, 'b']]);
    expect(written).toEqual([{ a: 1 }, 'b']);
    expect(written[0]).not.toBe(record);
  });

  it('refuse bad arguments, values that are not JSON, and writing with nowhere to go', () => {
    const call = createSyscalls(env);
    for (const max of [0, 1001, 1.5, '3']) expect(() => call('pipe.read', [max])).toThrow(SyscallError);
    expect(() => call('pipe.write', ['x'])).toThrow(SyscallError);
    expect(() => call('pipe.write', [[undefined]])).toThrow('pipe.write: ');
    expect(() => call('pipe.write', [new Array(1001).fill(1)])).toThrow(SyscallError);
    expect(() => call('pipe.write', [['x'.repeat(2 * 1024 * 1024)]])).toThrow(SyscallError);
    expect(written).toEqual([]);
    const alone = createSyscalls({ ...env, pipe: undefined });
    expect(alone('pipe.read', [])).toEqual([]);
    expect(() => alone('pipe.write', [[1]])).toThrow('Nothing takes values');
  });
});

function run(source: string | Uint8Array): Promise<string | undefined> {
  return new Promise((resolve) => startProcess({ name: 'RAM:p', source, args: [], env, sandbox: nodeSandbox(), onExit: resolve }));
}

describe('a program in a pipeline', () => {
  it('reads with pipe.read and readAll and writes with pipe.write (JavaScript)', async () => {
    const error = await run(`
      const first = await pipe.read();
      const rest = await pipe.readAll();
      await pipe.write({ first, rest: rest.length }, 'more');
      print(String(await pipe.read()));`);
    expect(error).toBeUndefined();
    expect(written).toEqual([{ first: 1, rest: 2 }, 'more']);
    expect(printed).toEqual(['undefined']);
  });

  it('fails politely on a value that is not JSON', async () => {
    const error = await run(`await pipe.write({ n: NaN })`);
    expect(error).toMatch(/pipe\.write: /);
    expect(written).toEqual([]);
  });

  it('reads and writes JSON text (WebAssembly)', async () => {
    env.pipe = pipeOf(['x'.repeat(5000), { n: [1, 2] }], (values) => written.push(...values));
    expect(await run(fromBase64(FIXTURES.Pipe!))).toBeUndefined();
    // A value larger than the first buffer is kept and read again into a larger one.
    expect(written).toEqual([{ got: 'x'.repeat(5000) }, { got: { n: [1, 2] } }]);
    expect(printed).toEqual(['bad json: 28', 'read 2']);
  });
});

describe('run as a stage of a Shell pipeline', () => {
  let shell: Shell;
  let pipes: { path: string; pipe: ShellPipe }[];

  beforeEach(() => {
    fs.writeFile('RAM:a.txt', 'aaaa');
    fs.writeFile('RAM:bb.txt', 'bb');
    fs.writeFile('RAM:p.js', '');
    pipes = [];
    shell = new Shell(fs, { cwd: 'RAM:', host: { runProgram: (path, _source, _args, pipe) => pipes.push({ path, pipe: pipe! }) } });
  });

  it('pauses the line at the program and runs the rest on what it wrote', () => {
    expect(shell.run('list | where { type == "file" } | run p.js | sort -r size | each { name }')).toEqual({ output: '', ok: true, clear: false });
    expect(shell.busy).toBe(true);
    expect(pipes[0]!.pipe.input.map((v) => (v as { name: string }).name)).toEqual(['a.txt', 'bb.txt', 'p.js']);
    pipes[0]!.pipe.write([{ name: 'small', size: 1 }, { name: 'big', size: 9 }]);
    expect(shell.resume()).toEqual({ output: 'big\nsmall', ok: true, clear: false });
    expect(shell.busy).toBe(false);
  });

  it('shows what a program at the end wrote, or writes it to the file of >', () => {
    shell.run('echo hi | run p.js');
    expect(pipes[0]!.pipe.input).toEqual(['hi']);
    pipes[0]!.pipe.write([{ a: 1 }]);
    expect(shell.resume().output).toBe('a : 1');
    shell.run('run p.js >RAM:out');
    pipes[1]!.pipe.write(['one', 'two']);
    expect(shell.resume()).toEqual({ output: '', ok: true, clear: false });
    expect(fs.readFile('RAM:out')).toBe('one\ntwo\n');
  });

  it('ends the line when the program failed, and a script with it', () => {
    fs.writeFile('RAM:s', 'echo before\nrun p.js | count\necho never');
    expect(shell.run('execute RAM:s').output).toBe('before');
    expect(shell.resume(true)).toEqual({ output: 'Script stopped at line 2', ok: false, clear: false });
  });

  it('lets a script loop over programs in pipelines', () => {
    expect(shell.run('for (const n of [1, 2]) { echo $n | run p.js | each { "got " + $_ } }; echo end').output).toBe('');
    pipes[0]!.pipe.write(pipes[0]!.pipe.input.slice());
    expect(shell.resume().output).toBe('got 1');
    pipes[1]!.pipe.write(pipes[1]!.pipe.input.slice());
    expect(shell.resume().output).toBe('got 2\nend');
  });

  it('runs the programs of one line one after another, and none inside $( )', () => {
    shell.run('echo x | run p.js | run p.js | count');
    expect(pipes.length).toBe(1);
    pipes[0]!.pipe.write([1, 2]);
    expect(shell.resume()).toEqual({ output: '', ok: true, clear: false });
    expect(pipes[1]!.pipe.input).toEqual([1, 2]);
    pipes[1]!.pipe.write([3, 4, 5]);
    expect(shell.resume().output).toBe('3');
    expect(shell.run('let x = $(run p.js)')).toMatchObject({ ok: false, output: 'run: Cannot be used inside $( )' });
  });
});
