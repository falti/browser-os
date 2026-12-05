import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { Shell } from '../src/shell';
import { SCRIPT_PATIENCE } from '../src/shell/script';
import { MemoryBackend } from '../src/storage/backend';

let fs: FileSystem;
let shell: Shell;
let started: string[];

function run(line: string): string {
  const result = shell.run(line);
  expect(result, line).toMatchObject({ ok: true });
  return result.output;
}

function fail(line: string): string {
  const result = shell.run(line);
  expect(result, line).toMatchObject({ ok: false });
  return result.output;
}

beforeEach(() => {
  const backend = new MemoryBackend();
  const now = () => Date.UTC(2026, 11, 4, 10, 2, 11);
  fs = new FileSystem([new Volume('Work', backend, { capacity: 4096, now }), new Volume('RAM', backend, { capacity: 1024 * 1024, now })]);
  started = [];
  shell = new Shell(fs, { now, host: { runProgram: (path, _source, args) => started.push([path, ...args].join(' ')) } });
  fs.writeFile('Work:a.txt', 'aaaa');
  fs.writeFile('Work:bb.txt', 'bb');
  fs.writeFile('RAM:p.js', '');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('variables', () => {
  it('keeps what a typed line declares for the next', () => {
    expect(run('let x = 3')).toBe('');
    expect(run('x * 2')).toBe('6');
    expect(run('x = x + 1')).toBe('');
    expect(run('x++')).toBe('');
    expect(run('x')).toBe('5');
    expect(run('let names = $(list | each { name })')).toBe('');
    expect(run('names')).toBe('a.txt\nbb.txt');
    expect(run('names.length')).toBe('2');
  });

  it('refuses to set a constant or what was never declared', () => {
    run('const c = 1');
    expect(fail('c = 2')).toBe('c is a constant');
    expect(fail('y = 1')).toBe('y is not declared; use let');
    expect(fail('const d')).toBe('The constant d needs a value (character 8)');
  });

  it('hands variables to commands as $name, $name.field and ${ }', () => {
    run('let f = $(stat a.txt)[0]');
    expect(run('echo $f.name has $f.size bytes')).toBe('a.txt has 4 bytes');
    expect(run('echo ${f.size * 10}')).toBe('40');
    expect(run('echo $(list | count) files')).toBe('2 files');
    run('let both = ["x y", "z"]');
    expect(run('echo $both')).toBe('x y z');
    expect(run('echo [$nothing.x]')).toBe('[$nothing.x]');
    expect(run('echo $nothing.x')).toBe('');
    expect(fail('echo ${1 +}')).toBe('${1 +}: Unexpected end (character 4)');
  });

  it('lets a block see them after the fields of its item', () => {
    run('let least = 3');
    expect(run('list | where { size > least } | each { name }')).toBe('a.txt');
    run('let name = "x"');
    expect(run('list | each { name }')).toBe('a.txt\nbb.txt');
  });

  it('never lets a key reach a prototype', () => {
    run('let o = {}');
    run('o["__proto__"] = 1');
    expect(run('Object.keys(o)')).toBe('__proto__');
    expect(run('o.__proto__')).toBe('1');
  });
});

describe('statements', () => {
  it('runs loops and conditions, with commands inside', () => {
    expect(run('for (const f of $(list)) echo $f.name')).toBe('a.txt\nbb.txt');
    expect(run('for (const f of $(list)) { if (f.size > 3) { echo big $f.name } else { echo small $f.name } }')).toBe('big a.txt\nsmall bb.txt');
    expect(run('let i = 0; while (i < 3) { echo $i; i++ }')).toBe('0\n1\n2');
    expect(run('for (const n of [1, 2, 3, 4]) { if (n == 2) continue; if (n == 4) break; print(n) }')).toBe('1\n3');
    expect(run('for (const c of "ab") print(c)')).toBe('a\nb');
  });

  it('declares functions, which may be called before their line', () => {
    expect(run('print(twice(21)); function twice(n) { return n * 2 }')).toBe('42');
    run('function greet(who) { echo hello $who }');
    expect(run('greet("you")')).toBe('hello you');
    expect(run('function fact(n) { if (n < 2) return 1; return n * fact(n - 1) } fact(5)')).toBe('120');
  });

  it('still takes command lines as they were', () => {
    expect(run('echo }')).toBe('}');
    expect(run('echo hi ; a comment')).toBe('hi');
    expect(fail('Hello.js')).toBe('Hello.js: Unknown command');
    expect(run('let list2 = 1')).toBe('');
  });

  it('says where a line cannot be read, and why a statement failed', () => {
    expect(fail('if (1 > 2')).toBe('Missing ")" (character 10)');
    expect(fail('for (x in y) echo')).toBe('Only for (... of ...) loops are known (character 8)');
    expect(fail('for (const f of 3) echo')).toBe('for (... of ...) needs an array or text');
    expect(fail('let n = $(type nothing)')).toBe('nothing: Object not found');
    expect(fail('for (const f of [1]) { type nothing }')).toBe('nothing: Object not found');
  });

  it('stops a script that runs too long without waiting', () => {
    let clock = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 100));
    expect(fail('while (true) { }')).toBe(`The script ran for ${SCRIPT_PATIENCE / 1000} seconds without waiting for anything and was stopped`);
  });
});

describe('scripts that wait', () => {
  it('waits in a loop for each program and goes on when it has ended', () => {
    expect(run('for (const n of [1, 2]) { run RAM:p.js $n }; echo end')).toBe('');
    expect(started).toEqual(['RAM:p.js 1']);
    expect(shell.busy).toBe(true);
    expect(shell.resume()).toEqual({ output: '', ok: true, clear: false });
    expect(started).toEqual(['RAM:p.js 1', 'RAM:p.js 2']);
    expect(shell.resume()).toEqual({ output: 'end', ok: true, clear: false });
    expect(shell.busy).toBe(false);
  });

  it('stops where the program failed', () => {
    fs.writeFile('RAM:script', 'echo one\nfor (const n of [1, 2]) {\n  run RAM:p.js $n\n}\necho never');
    expect(run('execute RAM:script')).toBe('one');
    expect(shell.resume(true)).toEqual({ output: 'Script stopped at line 3', ok: false, clear: false });
    expect(started).toEqual(['RAM:p.js 1']);
    expect(shell.busy).toBe(false);
  });

  it('runs a nested script in its place, waiting inside it too', () => {
    fs.writeFile('RAM:inner', 'let k = 2\nrun RAM:p.js $k\necho inner done');
    fs.writeFile('RAM:outer', 'for (const i of [1]) {\n  execute RAM:inner\n}\necho outer done');
    expect(run('execute RAM:outer')).toBe('');
    expect(started).toEqual(['RAM:p.js 2']);
    expect(shell.resume().output).toBe('inner done\nouter done');
  });

  it('refuses to wait inside $( ) and inside a function', () => {
    expect(fail('let x = $(run RAM:p.js)')).toBe('run: Cannot be used inside $( )');
    run('function go() { run RAM:p.js }');
    expect(fail('go()')).toBe('run: Cannot be used inside a function');
    expect(started).toEqual([]);
    expect(shell.busy).toBe(false);
  });

  it('reads a script file with AmigaDOS comments as before', () => {
    fs.writeFile('RAM:script', '; set up\nmakedir RAM:D ; make it\nlet n = 0\nfor (const f of $(list Work:)) {\n  copy $f.path RAM:D; n++\n}\necho $n copied');
    expect(run('execute RAM:script')).toBe('2 copied');
    expect(fs.readDir('RAM:D').map((e) => e.name)).toEqual(['a.txt', 'bb.txt']);
  });

  it('says at which line a script file cannot be read', () => {
    fs.writeFile('RAM:script', 'echo one\nif (x {\n}');
    expect(fail('execute RAM:script')).toBe('Expected ")" instead of "{"\nScript stopped at line 2');
  });
});

describe('words with $( ) and ${ } inside', () => {
  it('make one argument with the text around them', () => {
    expect(run('echo ${2 * 3}K and n$(list | count)x "q${1}"')).toBe('6K and n2x q${1}');
    expect(run('echo a${[1, 2]}b')).toBe('a1 2b');
    expect(fail('echo ${1')).toBe('${1: Missing "}"');
    expect(fail('echo $(list')).toBe('$(list: Missing ")"');
  });
});
