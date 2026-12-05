import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { createSyscalls, ProcessTable, startProcess, type ProcessEnv, type SandboxFactory } from '../src/process';
import { formatRunTime, isDestructive, Shell, type ShellProcess, type ShellProcesses } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';
import { moveSelection, processCells } from '../src/ui/process-model';
import { WindowMemory } from '../src/ui/window-memory';

let clock: number;
let log: SysLog;
let table: ProcessTable;

beforeEach(() => {
  clock = 1_000_000;
  log = new SysLog();
  table = new ProcessTable({ log, now: () => clock });
});

const messages = () => log.entries().map((e) => `${e.level} ${e.source} ${e.message}`);

describe('ProcessTable', () => {
  it('numbers processes from 1, never again, and lists copies oldest first', () => {
    const a = table.start({ kind: 'js', command: 'Work:A.js  one\ttwo', shell: 1 });
    const b = table.start({ kind: 'compile', command: 'compile Work:B.ts', shell: 2 });
    expect([a.pid, b.pid]).toEqual([1, 2]);
    a.end();
    const c = table.start({ kind: 'wasm', command: 'Work:C.wasm', shell: 1 });
    expect(c.pid).toBe(3);
    const list = table.list();
    expect(list.map((p) => [p.pid, p.kind, p.command, p.shell, p.started, p.state])).toEqual([
      [2, 'compile', 'compile Work:B.ts', 2, clock, 'running'],
      [3, 'wasm', 'Work:C.wasm', 1, clock, 'running'],
    ]);
    list[0]!.command = 'changed';
    expect(table.get(2)?.command).toBe('compile Work:B.ts');
    expect(table.get(1)).toBeUndefined();
    expect(table.size).toBe(2);
  });

  it('reports starts and ends to the system log as proc', () => {
    const a = table.start({ kind: 'js', command: 'Work:A.js', shell: 1 });
    const b = table.start({ kind: 'ask', command: 'ask hi', shell: 2 });
    a.end();
    b.end('*** Break');
    b.end();
    expect(messages()).toEqual([
      'info proc [1] start Work:A.js (Shell 1)',
      'info proc [2] start ask hi (Shell 2)',
      'info proc [1] Work:A.js ended',
      'warn proc [2] ask hi ended: *** Break',
    ]);
  });

  it('shows what a process waits for in its system calls, and running again after', () => {
    const p = table.start({ kind: 'js', command: 'p', shell: 1 });
    const state = () => table.get(p.pid)!.state;
    const read = p.call('fs.readFile', ['x']);
    expect(state()).toBe('running');
    read();
    const event = p.call('win.event', [1]);
    expect(state()).toBe('window');
    const input = p.call('input', ['? ']);
    expect(state()).toBe('input');
    input();
    input(); // once only
    expect(state()).toBe('window');
    event();
    expect(state()).toBe('running');
    const start = p.call('sound.play', ['C4', 0, false]);
    expect(state()).toBe('running');
    start();
    const play = p.call('sound.play', ['C4', 0, true]);
    expect(state()).toBe('sound');
    play();
    const thought = p.wait('ai');
    expect(state()).toBe('ai');
    thought();
    expect(table.get(p.pid)).toMatchObject({ state: 'running', calls: 5 });
  });

  it('counts lines, windows and the channels with tunes on them', () => {
    const p = table.start({ kind: 'js', command: 'p', shell: 1 });
    p.printed();
    p.printed(3);
    p.setWindows(2);
    const one = p.sounding(0);
    const two = p.sounding(0);
    const three = p.sounding(3);
    expect(table.get(p.pid)).toMatchObject({ lines: 4, windows: 2, channels: 2 });
    one();
    one();
    expect(table.get(p.pid)!.channels).toBe(2);
    two();
    three();
    expect(table.get(p.pid)!.channels).toBe(0);
  });

  it('kills through the stopper it was given; what comes after the end is ignored', () => {
    const stopped: string[] = [];
    const p = table.start({ kind: 'js', command: 'p', shell: 1 });
    expect(table.kill(p.pid)).toBe(true); // no stopper yet: nothing to do
    p.setStopper((reason) => {
      stopped.push(reason);
      p.end(reason);
    });
    expect(table.kill(p.pid)).toBe(true);
    expect(stopped).toEqual(['*** Break']);
    expect(table.kill(p.pid)).toBe(false);
    expect(table.kill(99)).toBe(false);
    p.printed();
    p.setWindows(4);
    p.call('input', [])();
    expect(table.list()).toEqual([]);
  });

  it('tells subscribers of each change', () => {
    let changes = 0;
    const stop = table.subscribe(() => changes++);
    const p = table.start({ kind: 'js', command: 'p', shell: 1 });
    p.call('input', [])();
    p.end();
    expect(changes).toBe(5);
    stop();
    table.start({ kind: 'js', command: 'q', shell: 1 });
    expect(changes).toBe(5);
  });

  it('holds the Workbench and Shells: a Shell waits for a line or for what runs in it, and changes its command', () => {
    table.start({ kind: 'workbench', command: 'Workbench', shell: 0 });
    const sh = table.start({ kind: 'shell', command: 'Shell Work:', shell: 1 });
    const idle = sh.wait('input');
    expect(table.get(2)?.state).toBe('input');
    idle();
    const child = sh.wait('child');
    expect(table.get(2)?.state).toBe('child');
    child();
    sh.setCommand('Shell  Work:Projects');
    expect(table.list().map((p) => [p.pid, p.kind, p.command])).toEqual([
      [1, 'workbench', 'Workbench'],
      [2, 'shell', 'Shell Work:Projects'],
    ]);
    sh.end();
    expect(messages()).toEqual(['info proc [1] start Workbench', 'info proc [2] start Shell Work:', 'info proc [2] Shell Work:Projects ended']);
  });

  it('keeps command lines to one line of bounded length', () => {
    const p = table.start({ kind: 'ask', command: `ask ${'x'.repeat(500)}\nmore`, shell: 1 });
    expect(table.get(p.pid)!.command).toHaveLength(200);
    expect(table.get(p.pid)!.command).not.toContain('\n');
  });
});

describe('startProcess with a monitor', () => {
  it('reports each system call and when its answer went, and leaves start and end to the table', async () => {
    const fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    fs.writeFile('RAM:Notes', 'hi');
    let emit: (m: unknown) => void = () => {};
    const sandbox: SandboxFactory = (_code, onMessage) => {
      emit = onMessage;
      return { post: () => {}, kill: () => {} };
    };
    let answer: (line: string) => void = () => {};
    const env: ProcessEnv = {
      fs,
      cwd: 'RAM:',
      print: () => {},
      input: () => new Promise((resolve) => (answer = resolve)),
      system: () => ({ output: '', ok: true }),
    };
    const entry = table.start({ kind: 'js', command: 'RAM:p.js', shell: 1 });
    const process = startProcess({ name: 'RAM:p.js', source: '', args: [], env, sandbox, onExit: (e) => entry.end(e), log, monitor: entry });
    emit({ t: 'call', id: 1, name: 'fs.readFile', args: ['Notes'] });
    emit({ t: 'call', id: 2, name: 'input', args: ['? '] });
    emit({ t: 'call', id: 3, name: 'no.such', args: [] });
    expect(table.get(entry.pid)).toMatchObject({ calls: 3, state: 'input' });
    answer('yes');
    await Promise.resolve();
    await Promise.resolve();
    expect(table.get(entry.pid)!.state).toBe('running');
    process.kill('*** Break');
    expect(table.list()).toEqual([]);
    expect(messages().filter((m) => !m.startsWith('debug'))).toEqual([
      'info proc [1] start RAM:p.js (Shell 1)',
      'warn proc [1] RAM:p.js ended: *** Break',
    ]);
  });
});

describe('proc.list', () => {
  const env = (): ProcessEnv => ({
    fs: new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]),
    cwd: 'RAM:',
    print: () => {},
    input: async () => '',
    system: () => ({ output: '', ok: true }),
  });

  it('lists the processes as plain data and marks the program itself', () => {
    table.start({ kind: 'js', command: 'RAM:a.js', shell: 1 });
    const me = table.start({ kind: 'wasm', command: 'RAM:b.wasm', shell: 2 });
    const call = createSyscalls({ ...env(), processes: () => table.list(), pid: me.pid });
    const list = call('proc.list', []) as { pid: number; self: boolean; command: string }[];
    expect(list.map((p) => [p.pid, p.self, p.command])).toEqual([
      [1, false, 'RAM:a.js'],
      [2, true, 'RAM:b.wasm'],
    ]);
  });

  it('fails politely without a process table', () => {
    expect(() => createSyscalls(env())('proc.list', [])).toThrow(/No process table/);
  });
});

describe('ps and kill in the Shell', () => {
  const start = Date.UTC(2026, 11, 4, 10, 0, 0);
  let list: ShellProcess[];
  let killed: number[];
  let shell: Shell;
  const run = (line: string) => shell.run(line);

  beforeEach(() => {
    list = [];
    killed = [];
    const processes: ShellProcesses = {
      list: () => list,
      kill: (pid) => {
        if (!list.some((p) => p.pid === pid)) return false;
        killed.push(pid);
        return true;
      },
    };
    const fs = new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    shell = new Shell(fs, { host: { processes }, now: () => start + 75_000 });
  });

  const proc = (pid: number, command: string, more: Partial<ShellProcess> = {}): ShellProcess => ({
    pid,
    shell: 1,
    state: 'running',
    started: start,
    command,
    calls: 0,
    lines: 0,
    windows: 0,
    channels: 0,
    ...more,
  });

  it('says so when nothing runs', () => {
    expect(run('ps')).toEqual({ output: 'No processes are running', ok: true, clear: false });
  });

  it('lists number, Shell, state, time and command; status is the same', () => {
    list = [proc(3, 'Work:Projects/Tracker.wasm', { shell: 2, state: 'window', calls: 1234, windows: 1, channels: 4 }), proc(12, 'compile Work:A.ts')];
    const output = run('ps').output;
    expect(output.split('\n')).toEqual([
      '  PID SHELL STATE        TIME COMMAND',
      '    3     2 window      1:15 Work:Projects/Tracker.wasm',
      '   12     1 running     1:15 compile Work:A.ts',
    ]);
    expect(run('status').output).toBe(output);
    expect(run('ps -l').output.split('\n')[1]).toBe('    3     2 window      1:15   1234      0   1   4 Work:Projects/Tracker.wasm');
  });

  it('shows the Workbench without a Shell and a Shell that waits for its program', () => {
    list = [proc(1, 'Workbench', { shell: 0 }), proc(2, 'Shell Work:', { state: 'waiting' })];
    expect(run('ps').output.split('\n').slice(1)).toEqual([
      '    1     - running     1:15 Workbench',
      '    2     1 waiting     1:15 Shell Work:',
    ]);
  });

  it('knows the line it carries out, so ps can show its own Shell running it', () => {
    let seen: string | null = 'never asked';
    shell = new Shell(new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 1024 * 1024 })]), {
      host: { processes: { list: () => ((seen = shell.current), []), kill: () => false } },
    });
    expect(shell.current).toBeNull();
    run('ps -l  ');
    expect(seen).toBe('ps -l');
    expect(shell.current).toBeNull();
    run('kill x');
    expect(shell.current).toBeNull();
  });

  it('kills by number, with break as the Amiga name', () => {
    list = [proc(3, 'a'), proc(4, 'b')];
    expect(run('kill 3').ok).toBe(true);
    expect(run('break 4').ok).toBe(true);
    expect(killed).toEqual([3, 4]);
    expect(run('kill 9')).toMatchObject({ ok: false, output: 'kill: 9: No such process' });
    expect(run('kill x')).toMatchObject({ ok: false, output: 'kill: x: Not a process number' });
    expect(run('kill').ok).toBe(false);
  });

  it('refuses without a process table', () => {
    shell = new Shell(new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 1024 * 1024 })]));
    expect(run('ps')).toMatchObject({ ok: false, output: 'ps: No process table' });
    expect(run('kill 1')).toMatchObject({ ok: false, output: 'kill: No process table' });
  });

  it('is asked about first when the language model proposes it', () => {
    const fs = new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    expect(isDestructive('kill 3', fs, 'Work:')).toBe(true);
    expect(isDestructive('break 3', fs, 'Work:')).toBe(true);
    expect(isDestructive('ps', fs, 'Work:')).toBe(false);
  });
});

describe('the Process Monitor model', () => {
  it('words a process as the cells of its line', () => {
    const p = table.start({ kind: 'wasm', command: 'Work:T.wasm', shell: 2 });
    p.call('win.event', [1]);
    p.printed(5);
    expect(processCells(table.get(p.pid)!, clock + 3_725_000)).toEqual(['1', '2', 'window', '1:02:05', '1', '5', '0', '0', 'Work:T.wasm']);
    const q = table.start({ kind: 'ask', command: 'ask hi', shell: 1 });
    q.wait('ai');
    expect(processCells(table.get(q.pid)!, clock).slice(2, 5)).toEqual(['thinking', '0:00', '-']);
    const wb = table.start({ kind: 'workbench', command: 'Workbench', shell: 0 });
    expect(processCells(table.get(wb.pid)!, clock).slice(1, 3)).toEqual(['-', 'running']);
    const sh = table.start({ kind: 'shell', command: 'Shell Work:', shell: 1 });
    sh.wait('child');
    expect(processCells(table.get(sh.pid)!, clock).slice(1, 3)).toEqual(['1', 'waiting']);
  });

  it('moves the selection with the arrow keys, inside the list', () => {
    for (let i = 0; i < 3; i++) table.start({ kind: 'js', command: `p${i}`, shell: 1 });
    const list = table.list();
    expect(moveSelection([], null, 1)).toBeNull();
    expect(moveSelection(list, null, 1)).toBe(1);
    expect(moveSelection(list, null, -1)).toBe(3);
    expect(moveSelection(list, 2, 1)).toBe(3);
    expect(moveSelection(list, 3, 1)).toBe(3);
    expect(moveSelection(list, 1, -1)).toBe(1);
    expect(moveSelection(list, 99, 1)).toBe(1);
  });

  it('formats running times', () => {
    expect(formatRunTime(-5)).toBe('0:00');
    expect(formatRunTime(7_999)).toBe('0:07');
    expect(formatRunTime(754_000)).toBe('12:34');
    expect(formatRunTime(3_723_000)).toBe('1:02:03');
  });

  it('is remembered as a window across sessions', () => {
    const memory = new WindowMemory(new MemoryBackend());
    memory.save([{ window: { kind: 'processes' }, rect: { x: 1, y: 2, width: 300, height: 200 } }]);
    expect(memory.session()).toEqual([{ kind: 'processes' }]);
  });
});
