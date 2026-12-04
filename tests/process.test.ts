import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import {
  buildWorkerCode,
  createSyscalls,
  LINE_OFFSET,
  startProcess,
  SYSCALL_NAMES,
  SyscallError,
  type ProcessEnv,
  type SandboxFactory,
} from '../src/process';
import { Shell } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';

let fs: FileSystem;
let printed: string[];
let env: ProcessEnv;

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  fs.makeDir('RAM:Box');
  fs.writeFile('RAM:Box/Notes', 'hello');
  printed = [];
  const shell = new Shell(fs);
  env = {
    fs,
    cwd: 'RAM:Box',
    print: (text) => printed.push(text),
    input: async (prompt) => `answer to ${prompt}`,
    system: (line) => shell.run(line),
  };
});

describe('system calls', () => {
  it('reach the filesystem, with paths relative to the current directory', () => {
    const call = createSyscalls(env);
    expect(call('fs.readFile', ['Notes'])).toBe('hello');
    call('fs.writeFile', ['Notes', ' there', true]);
    expect(fs.readFile('RAM:Box/Notes')).toBe('hello there');
    call('fs.makeDir', ['RAM:a/b', true]);
    call('fs.copy', ['Notes', 'RAM:a/b/Copy']);
    call('fs.rename', ['RAM:a/b/Copy', 'RAM:a/Moved']);
    expect(call('fs.exists', ['RAM:a/Moved'])).toBe(true);
    expect((call('fs.readDir', ['']) as { name: string }[]).map((e) => e.name)).toEqual(['Notes']);
    expect(call('fs.stat', ['Notes'])).toMatchObject({ name: 'Notes', type: 'file', size: 11 });
    call('fs.remove', ['RAM:a', true]);
    expect(fs.exists('RAM:a')).toBe(false);
  });

  it('print, and run Shell commands', () => {
    const call = createSyscalls(env);
    call('print', ['one']);
    expect(printed).toEqual(['one']);
    expect(call('system', ['echo hi'])).toEqual({ output: 'hi', ok: true });
  });

  it('refuse names that are not in the table, also inherited ones', () => {
    const call = createSyscalls(env);
    for (const name of ['eval', 'constructor', 'toString', '__proto__', 'hasOwnProperty', 'fs', 'fs.volumes', '']) {
      expect(() => call(name, []), name).toThrow(SyscallError);
    }
  });

  it('refuse arguments of the wrong kind', () => {
    const call = createSyscalls(env);
    expect(() => call('fs.readFile', [{ toString: () => 'Notes' }])).toThrow(SyscallError);
    expect(() => call('fs.readFile', [])).toThrow(SyscallError);
    expect(() => call('fs.writeFile', ['Notes', 42])).toThrow(SyscallError);
    expect(() => call('fs.remove', ['Notes', 'yes'])).toThrow(SyscallError);
    expect(() => call('print', [null])).toThrow(SyscallError);
    expect(fs.readFile('RAM:Box/Notes')).toBe('hello');
  });

  it('are exactly the documented ones', () => {
    const call = createSyscalls(env);
    for (const name of SYSCALL_NAMES) {
      // A known call fails, if at all, for its arguments, never as unknown.
      try {
        call(name, []);
      } catch (e) {
        expect(String((e as Error).message), name).not.toContain('Unknown system call');
      }
    }
  });
});

/** A sandbox stand-in: sends nothing by itself, records what the process posts. */
function fakeSandbox() {
  const posted: unknown[] = [];
  let emit: (message: unknown) => void = () => {};
  let killed = 0;
  const factory: SandboxFactory = (_code, onMessage) => {
    emit = onMessage;
    return { post: (m) => posted.push(m), kill: () => killed++ };
  };
  return { factory, posted, send: (m: unknown) => emit(m), killed: () => killed };
}

describe('startProcess with messages from the sandbox', () => {
  const start = (sandbox: ReturnType<typeof fakeSandbox>, exits: (string | undefined)[], log?: SysLog) =>
    startProcess({ name: 'RAM:p.js', source: '', args: [], env, sandbox: sandbox.factory, onExit: (e) => exits.push(e), log });

  it('answers a call with its result, or with the error as data', async () => {
    const sandbox = fakeSandbox();
    start(sandbox, []);
    sandbox.send({ t: 'call', id: 1, name: 'fs.readFile', args: ['Notes'] });
    sandbox.send({ t: 'call', id: 2, name: 'fs.readFile', args: ['Nothing'] });
    sandbox.send({ t: 'call', id: 3, name: 'window.open', args: [] });
    sandbox.send({ t: 'call', id: 4, name: 'input', args: ['Name? '] });
    sandbox.send({ t: 'call', id: 0, name: 'print', args: ['quiet'] });
    await Promise.resolve();
    expect(sandbox.posted).toEqual([
      { t: 'result', id: 1, ok: true, value: 'hello' },
      { t: 'result', id: 2, ok: false, error: { code: 'not-found', message: expect.any(String) } },
      { t: 'result', id: 3, ok: false, error: { code: 'bad-call', message: 'window.open: Unknown system call' } },
      { t: 'result', id: 4, ok: true, value: 'answer to Name? ' },
    ]);
    expect(printed).toEqual(['quiet']);
  });

  it('ignores anything that is not a well-formed message', () => {
    const sandbox = fakeSandbox();
    const exits: (string | undefined)[] = [];
    const process = start(sandbox, exits);
    for (const junk of [
      null,
      'call',
      42,
      [],
      { t: 'result', id: 1, ok: true },
      { t: 'call', id: '1', name: 'print', args: ['x'] },
      { t: 'call', id: 1.5, name: 'print', args: ['x'] },
      { t: 'call', id: 1, name: ['print'], args: ['x'] },
      { t: 'call', id: 1, name: 'print', args: 'x' },
      { t: 'start', code: 'evil()' },
    ]) {
      sandbox.send(junk);
    }
    expect(sandbox.posted).toEqual([]);
    expect(printed).toEqual([]);
    expect(exits).toEqual([]);
    expect(process.running).toBe(true);
  });

  it('ends once: on exit from the program or on kill, and serves nothing afterwards', () => {
    const sandbox = fakeSandbox();
    const exits: (string | undefined)[] = [];
    const log = new SysLog();
    const process = start(sandbox, exits, log);
    process.kill('*** Break');
    process.kill();
    sandbox.send({ t: 'exit' });
    sandbox.send({ t: 'call', id: 1, name: 'fs.remove', args: ['Notes'] });
    expect(exits).toEqual(['*** Break']);
    expect(process.running).toBe(false);
    expect(sandbox.killed()).toBe(1);
    expect(fs.exists('RAM:Box/Notes')).toBe(true);
    expect(log.entries().map((e) => `${e.level} ${e.source} ${e.message}`)).toEqual([
      'info proc start RAM:p.js',
      'warn proc RAM:p.js ended: *** Break',
    ]);
  });

  it('reports a syntax error with the line of the program', () => {
    const sandbox = fakeSandbox();
    const exits: (string | undefined)[] = [];
    start(sandbox, exits);
    sandbox.send({ t: 'exit', error: 'SyntaxError: Unexpected token', line: LINE_OFFSET + 3 });
    expect(exits).toEqual(['SyntaxError: Unexpected token (line 3)']);
  });
});

/** Runs the worker code in a bare Node context, standing in for the worker. */
const nodeSandbox: SandboxFactory = (code, onMessage) => {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  let dead = false;
  const self = {
    postMessage: (m: unknown) => queueMicrotask(() => dead || onMessage(structuredClone(m))),
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => listeners.push(listener),
  };
  vm.runInNewContext(code, { self, performance, setTimeout, clearTimeout }, { filename: 'blob:test' });
  return {
    post: (m) => queueMicrotask(() => dead || listeners.forEach((l) => l({ data: structuredClone(m) }))),
    kill: () => (dead = true),
  };
};

/** Runs a program to its end and returns why it ended. */
function runProgram(source: string, args: string[] = []): Promise<string | undefined> {
  return new Promise((resolve) => {
    startProcess({ name: 'test', source, args, env, sandbox: nodeSandbox, onExit: resolve });
  });
}

describe('a program', () => {
  it('gets its arguments and directory, prints, asks and uses the filesystem', async () => {
    const error = await runProgram(
      `const text = await fs.readFile('Notes');
       print(args.join('+'), cwd, text.toUpperCase());
       print({ n: 1 }, [1, 2], 3);
       await fs.writeFile('Out', await input('Name? '));
       await fs.writeFile('Out', '!', { append: true });
       const result = await system('echo done');
       print(result.output, result.ok);`,
      ['a', 'b'],
    );
    expect(error).toBeUndefined();
    expect(printed).toEqual(['a+b RAM:Box HELLO', '{"n":1} [1,2] 3', 'done true']);
    expect(fs.readFile('RAM:Box/Out')).toBe('answer to Name? !');
  });

  it('can catch a failed system call and test its code', async () => {
    const error = await runProgram(
      `try { await fs.readFile('Nothing'); } catch (e) { print(e.code); }
       try { await fs.readFile(42); } catch (e) { print(e.code); }`,
    );
    expect(error).toBeUndefined();
    expect(printed).toEqual(['not-found', 'bad-call']);
  });

  it('ends with the error and its line when it throws', async () => {
    expect(await runProgram('print(1);\nconst x = null;\nx.y = 2;')).toMatch(/^TypeError: .* \(line 3\)$/);
    expect(await runProgram("await fs.readFile('Nothing');")).toMatch(/Nothing/);
    expect(printed).toEqual(['1']);
  });

  it('opens a window, shows gadgets and reacts to what happens in it', async () => {
    const shown: unknown[] = [];
    const events = [{ type: 'click', id: 'add', values: { name: 'Frank' } }, { type: 'close' }];
    env.windows = {
      open: (spec) => (shown.push(spec), 7),
      setContent: (id, content) => (shown.push([id, content]), true),
      setTitle: (id, title) => (shown.push([id, title]), true),
      close: (id) => void shown.push(['close', id]),
      nextEvent: async () => events.shift() as never,
    };
    const error = await runProgram(
      `const win = await openWindow({ title: 'Counter', content: ['0'] });
       for (;;) {
         const event = await win.event();
         if (event.type === 'close') break;
         await win.show([event.values.name, { type: 'button', id: 'add', label: 'Add' }]);
         await win.setTitle('One');
       }
       try { await win.show([{ type: 'marquee' }]); } catch (e) { print(e.code, e.message); }
       await win.close();`,
    );
    expect(error).toBeUndefined();
    expect(shown).toEqual([
      { title: 'Counter', width: 360, height: 240, content: [{ type: 'text', text: '0' }] },
      [7, [{ type: 'text', text: 'Frank' }, { type: 'button', id: 'add', label: 'Add' }]],
      [7, 'One'],
      ['close', 7],
    ]);
    expect(printed).toEqual(['bad-call "marquee" is not a kind of gadget']);
  });

  it('stops at exit()', async () => {
    expect(await runProgram("print('a'); await exit(); print('b');")).toBeUndefined();
    expect(printed).toEqual(['a']);
  });

  it('keeps all output of a loop that prints without pause, in order', async () => {
    expect(await runProgram('for (let i = 0; i < 500; i++) print(i);')).toBeUndefined();
    expect(printed.join('\n').split('\n')).toEqual(Array.from({ length: 500 }, (_, i) => String(i)));
  });

  it('is strict code and does not see the names of the code around it', async () => {
    expect(await runProgram('undeclared = 1;')).toMatch(/^ReferenceError/);
    expect(await runProgram('print(typeof post, typeof call, typeof api, typeof self, typeof globalThis.self);')).toBeUndefined();
    expect(printed).toEqual(['undefined undefined undefined undefined undefined']);
  });

  it('keeps the language, and console prints into the window', async () => {
    expect(
      await runProgram(
        `console.log('to the window', [1]);
         print(typeof Map, typeof JSON, typeof Math.max, typeof Promise, typeof setTimeout, typeof structuredClone === typeof TextEncoder);`,
      ),
    ).toBeUndefined();
    expect(printed).toEqual(['to the window [1]', 'function object function function function true']);
  });
});

describe('buildWorkerCode', () => {
  it('puts the first line of the program at LINE_OFFSET + 1', () => {
    const lines = buildWorkerCode('FIRST\nSECOND', { args: [], cwd: 'RAM:' }).split('\n');
    expect(lines[LINE_OFFSET]).toBe('FIRST');
    expect(lines[LINE_OFFSET + 1]).toBe('SECOND');
  });

  it('hands arguments in as data, never as code', () => {
    const code = buildWorkerCode('', { args: ['"); evil(); ("', '</script>'], cwd: 'RAM:' });
    expect(code).toContain(JSON.stringify(['"); evil(); ("', '</script>']));
  });
});
