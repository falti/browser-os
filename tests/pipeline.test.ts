import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { Shell, tokenize } from '../src/shell';
import { formatTable, formatValues } from '../src/shell/value';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';

let fs: FileSystem;
let shell: Shell;
const NOW = Date.UTC(2026, 11, 4, 10, 2, 11);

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

/** The values a line hands on, read back through tojson. */
function values(line: string): unknown {
  return JSON.parse(run(`${line} | tojson -c`));
}

beforeEach(() => {
  const backend = new MemoryBackend();
  const now = () => NOW;
  fs = new FileSystem([new Volume('Work', backend, { capacity: 2048, now }), new Volume('RAM', backend, { capacity: 2 * 1024 * 1024, now })]);
  shell = new Shell(fs, { now });
  run('makedir Projects');
  run('echo hello >Notes.txt');
});

describe('tokenize', () => {
  it('makes an unquoted | a token of its own', () => {
    expect(tokenize('list|tojson -c')).toEqual([
      { text: 'list', quoted: false },
      { text: '|', quoted: false, pipe: true },
      { text: 'tojson', quoted: false },
      { text: '-c', quoted: false },
    ]);
    expect(tokenize('echo "a|b"')).toEqual([
      { text: 'echo', quoted: false },
      { text: 'a|b', quoted: true },
    ]);
  });
});

describe('pipelines', () => {
  it('hands the records of list to the next command', () => {
    expect(values('list')).toEqual([
      { name: 'Notes.txt', type: 'file', size: 6, protection: '----rwed', modified: NOW, binary: false, path: 'Work:Notes.txt' },
      { name: 'Projects', type: 'dir', size: 0, protection: '----rwed', modified: NOW, binary: false, path: 'Work:Projects' },
    ]);
    expect(values('dir Projects')).toEqual([]);
  });

  it('gives a lone value as itself, and several as an array', () => {
    expect(values('stat Notes.txt')).toMatchObject({ name: 'Notes.txt', path: 'Work:Notes.txt' });
    expect(values('echo hi')).toBe('hi');
    expect(run('echo hi | tojson')).toBe('"hi"');
    expect(run('list Notes.txt | tojson')).toBe(JSON.stringify(JSON.parse(run('list Notes.txt | tojson -c')), null, 2));
  });

  it('reads JSON back, from the line or from a file, an array as its items', () => {
    expect(run('list | tojson | fromjson | tojson -c')).toBe(run('list | tojson -c'));
    run('list | tojson >Files.json');
    expect(JSON.parse(run('fromjson Files.json | tojson -c'))).toHaveLength(2);
    expect(run('echo 42 | fromjson')).toBe('42');
    expect(run('echo "" | fromjson')).toBe('');
    expect(fail('echo nope | fromjson')).toMatch(/^fromjson: /);
    expect(fail('list | fromjson')).toBe('fromjson: What is handed in must be text');
  });

  it('shows records without a view of their own as a table, or a lone one as fields', () => {
    fs.writeFile('Work:t.json', '[{"name":"a","size":1},{"name":"bb","size":200,"tags":["x"]}]');
    expect(run('fromjson t.json')).toBe(['name  size  tags', 'a        1', 'bb     200  ["x"]'].join('\n'));
    fs.writeFile('Work:r.json', '{"name":"a","size":1}');
    expect(run('fromjson r.json')).toBe('name : a\nsize : 1');
  });

  it('writes what the last command shows to a file with >', () => {
    const shown = run('list');
    run('list >RAM:Out.txt');
    expect(fs.readFile('RAM:Out.txt')).toBe(`${shown}\n`);
  });

  it('keeps a note out of the pipe and out of a file', () => {
    expect(run('list Projects')).toBe('Directory "Work:Projects" is empty');
    expect(run('list Projects | tojson')).toBe('Directory "Work:Projects" is empty\n[]');
    expect(run('list Projects >Empty.txt')).toBe('Directory "Work:Projects" is empty');
    expect(fs.readFile('Work:Empty.txt')).toBe('');
  });

  it('refuses a | with nothing beside it, and unknown commands anywhere', () => {
    expect(fail('list |')).toBe('Missing command beside |');
    expect(fail('| tojson')).toBe('Missing command beside |');
    expect(fail('list | nosuch')).toBe('nosuch: Unknown command');
  });

  it('refuses what runs on after the line and hands nothing on in a pipeline', () => {
    run('echo "print(1)" >p.js');
    expect(fail('execute Notes.txt | tojson')).toBe('execute: Cannot be part of a pipeline');
  });

  it('stat words the date and puts a blank line between records', () => {
    expect(run('stat Notes.txt Projects')).toBe(
      [
        'name       : Notes.txt',
        'type       : file',
        'size       : 6',
        'protection : ----rwed',
        'modified   : 04-Dec-26 10:02:11',
        'binary     : false',
        'path       : Work:Notes.txt',
        '',
        'name       : Projects',
        'type       : dir',
        'size       : 0',
        'protection : ----rwed',
        'modified   : 04-Dec-26 10:02:11',
        'binary     : false',
        'path       : Work:Projects',
      ].join('\n'),
    );
  });

  it('gives disks, log entries and processes as records', () => {
    expect(values('info')).toEqual([
      expect.objectContaining({ name: 'Work', capacity: 2048 }),
      expect.objectContaining({ name: 'RAM' }),
    ]);
    const log = new SysLog({ now: () => NOW });
    log.info('boot', 'Hello');
    shell = new Shell(fs, {
      now: () => NOW,
      log,
      host: {
        processes: {
          list: () => [{ pid: 1, shell: 0, kind: 'workbench', state: 'input', started: NOW - 5000, command: 'Workbench', calls: 0, lines: 0, windows: 0, channels: 0 }],
          kill: () => false,
        },
      },
    });
    expect((values('syslog 2') as unknown[])[0]).toEqual({ seq: 1, time: NOW, level: 'info', source: 'boot', message: 'Hello' });
    expect(values('ps')).toMatchObject({ pid: 1, kind: 'workbench', command: 'Workbench' });
  });
});

describe('formatValues', () => {
  it('shows strings as they are and other values as JSON', () => {
    expect(formatValues(['a', 1, true, null, [1, 2]])).toEqual(['a', '1', 'true', 'null', '[1,2]']);
  });

  it('makes one table of records that follow one another', () => {
    expect(formatValues(['x', { a: 1 }, { b: 'y' }, 'z'])).toEqual(['x', 'a  b', '1', '   y', 'z']);
  });

  it('cuts long cells except in the last column', () => {
    const long = 'x'.repeat(50);
    const [, row] = formatTable([{ a: long, b: long }, { a: '', b: '' }]);
    expect(row).toBe(`${'x'.repeat(39)}…  ${long}`);
  });
});

describe('blocks', () => {
  it('keeps a { } block whole, with what the Shell would otherwise take', () => {
    expect(tokenize('where { size > 10 || name == "a|b;c" } | count')).toEqual([
      { text: 'where', quoted: false },
      { text: '{ size > 10 || name == "a|b;c" }', quoted: false, block: true },
      { text: '|', quoted: false, pipe: true },
      { text: 'count', quoted: false },
    ]);
    expect(tokenize('each { {a: `}`} }x')).toEqual([
      { text: 'each', quoted: false },
      { text: '{ {a: `}`} }', quoted: false, block: true },
      { text: 'x', quoted: false },
    ]);
    expect(tokenize('a{b}')).toEqual([{ text: 'a{b}', quoted: false }]);
    expect(tokenize('where { open')).toEqual([
      { text: 'where', quoted: false },
      { text: '{ open', quoted: false, block: true },
    ]);
  });

  it('lets echo print JSON as typed', () => {
    run('echo {"a": 1} >r.json');
    expect(run('fromjson r.json | tojson -c')).toBe('{"a":1}');
  });
});

describe('filters', () => {
  beforeEach(() => {
    fs.writeFile('Work:Big.txt', 'x'.repeat(500));
    fs.writeFile('Work:Small.js', 'xx');
  });

  it('where keeps what holds, and list still shows it as list', () => {
    expect(values('list | where { size > 5 } | each { name }')).toEqual(['Big.txt', 'Notes.txt']);
    expect(run('list | where { type == "dir" }')).toBe('Projects                      Dir ----rwed 04-Dec-26 10:02:11\n0 files - 1 directory - 0 bytes');
    expect(run('type Notes.txt | where { $_.includes("ell") }')).toBe('hello');
    expect(run('list | where { like(name, "*.js") } >RAM:Out')).toBe('');
    expect(fs.readFile('RAM:Out')).toMatch(/^Small\.js/);
  });

  it('select, sort, first, last and count', () => {
    expect(values('list | sort -r size | select name, size | first 2')).toEqual([
      { name: 'Big.txt', size: 500 },
      { name: 'Notes.txt', size: 6 },
    ]);
    expect(values('list | sort type { -size } | each { name }')).toEqual(['Projects', 'Big.txt', 'Notes.txt', 'Small.js']);
    expect(values('list | sort type { -size } | last | select name')).toEqual({ name: 'Small.js' });
    expect(values('list | sort name | each { name }')).toEqual(['Big.txt', 'Notes.txt', 'Projects', 'Small.js']);
    expect(run('list | count')).toBe('4');
    expect(run('list | select name size')).toBe(['name       size', 'Big.txt     500', 'Notes.txt     6', 'Projects      0', 'Small.js      2'].join('\n'));
  });

  it('group and measure', () => {
    expect(run('list | group type')).toBe(['count  name', '    3  file', '    1  dir'].join('\n'));
    expect(values('list | group { size > 100 } | each { [name, count] }')).toEqual([
      [true, 1],
      [false, 3],
    ]);
    expect(values('list | measure size')).toEqual({ count: 4, sum: 508, average: 127, min: 0, max: 500 });
    expect(values('list | where { false } | measure')).toEqual({ count: 0, sum: 0, average: null, min: null, max: null });
  });

  it('words the errors of a block as the command', () => {
    expect(fail('list | where size > 5')).toBe('where: Put the expression in { }, as in where { size > 1000 }');
    expect(fail('list | where { size > }')).toBe('where: Unexpected end (character 9)');
    expect(fail('list | each { name - 1 }')).toBe('each: - needs a number, not Big.txt');
    expect(fail('list | first x')).toBe('x: Not a number');
  });
});
