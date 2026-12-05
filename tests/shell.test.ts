import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { Shell, ShellError } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';

let fs: FileSystem;
let shell: Shell;

/** Runs a line that must succeed and returns its output. */
function run(line: string): string {
  const result = shell.run(line);
  expect(result, line).toMatchObject({ ok: true });
  return result.output;
}

/** Runs a line that must fail and returns the error text. */
function fail(line: string): string {
  const result = shell.run(line);
  expect(result, line).toMatchObject({ ok: false });
  return result.output;
}

beforeEach(() => {
  const backend = new MemoryBackend();
  // 4 Dec 2026, 10:02:11 UTC; the tests run with TZ=UTC.
  const now = () => Date.UTC(2026, 11, 4, 10, 2, 11);
  fs = new FileSystem([
    new Volume('Work', backend, { capacity: 2048, now }),
    new Volume('RAM', backend, { capacity: 2 * 1024 * 1024, now }),
  ]);
  shell = new Shell(fs);
});

describe('prompt and cd', () => {
  it('starts at the root of the first volume', () => {
    expect(shell.prompt).toBe('1.Work:> ');
    expect(run('cd')).toBe('Work:');
  });

  it('walks down, up and across volumes, keeping the stored case', () => {
    run('makedir Projects Projects/Demo');
    run('cd projects/DEMO');
    expect(shell.prompt).toBe('1.Work:Projects/Demo> ');
    run('cd /');
    expect(shell.cwd).toBe('Work:Projects');
    run('cd ram:');
    expect(shell.cwd).toBe('RAM:');
    run('cd Work:Projects/Demo');
    run('cd :');
    expect(shell.cwd).toBe('Work:');
  });

  it('refuses a missing directory and a file', () => {
    run('echo hi >Notes.txt');
    expect(fail('cd Nowhere')).toBe('Nowhere: Object not found');
    expect(fail('cd Notes.txt')).toBe('Notes.txt: Object is not a directory');
    expect(fail('cd DF0:')).toBe('DF0: Volume not mounted');
    expect(shell.cwd).toBe('Work:');
  });
});

describe('creating and reading files', () => {
  it('writes with >, appends with >> and shows with type', () => {
    run('echo "first line" >Notes.txt');
    run('echo second >> Notes.txt');
    expect(run('type Notes.txt')).toBe('first line\nsecond');
    expect(fs.readFile('Work:Notes.txt')).toBe('first line\nsecond\n');
  });

  it('redirects any command and prints nothing then', () => {
    run('makedir A B');
    expect(run('dir >RAM:listing')).toBe('');
    expect(run('type RAM:listing')).toBe('     A (dir)\n     B (dir)');
  });

  it('echo joins its arguments and honours quotes', () => {
    expect(run('echo  hello   "big  world" ; comment')).toBe('hello big  world');
    expect(run('echo "a > b"')).toBe('a > b');
    expect(run('echo')).toBe('');
  });

  it('type shows several files and reports a missing one', () => {
    run('echo one >a');
    run('echo two >b');
    expect(run('type a b')).toBe('one\ntwo');
    expect(fail('type a missing')).toBe('one\nmissing: Object not found');
  });
});

describe('dir and list', () => {
  beforeEach(() => {
    run('makedir Projects Downloads');
    run('echo hello >Notes.txt');
    run('echo x >Startup-Sequence');
    run('echo x >zeta');
  });

  it('dir shows directories first, then files in two columns', () => {
    expect(run('dir')).toBe(
      [
        '     Downloads (dir)',
        '     Projects (dir)',
        '  Notes.txt                        Startup-Sequence',
        '  zeta',
      ].join('\n'),
    );
    expect(run('dir Projects')).toBe('');
    expect(run('ls Notes.txt')).toBe('  Notes.txt');
  });

  it('list shows size, protection and date, then a summary', () => {
    run('protect zeta r');
    expect(run('list')).toBe(
      [
        'Downloads                     Dir ----rwed 04-Dec-26 10:02:11',
        'Notes.txt                       6 ----rwed 04-Dec-26 10:02:11',
        'Projects                      Dir ----rwed 04-Dec-26 10:02:11',
        'Startup-Sequence                2 ----rwed 04-Dec-26 10:02:11',
        'zeta                            2 ----r--- 04-Dec-26 10:02:11',
        '3 files - 2 directories - 10 bytes',
      ].join('\n'),
    );
    expect(run('list Projects')).toBe('Directory "Work:Projects" is empty');
  });
});

describe('makedir and delete', () => {
  it('creates and deletes, reporting each deletion', () => {
    run('makedir A');
    run('echo x >A/f');
    expect(fail('makedir A')).toBe('A: Object already exists');
    expect(fail('delete A')).toBe('A: Directory not empty');
    expect(run('delete A all')).toBe('A  Deleted');
    expect(run('dir')).toBe('');
  });

  it('understands the Unix spellings', () => {
    run('mkdir -p a/b/c');
    run('rm -rf a');
    expect(fs.exists('Work:a')).toBe(false);
  });

  it('treats a quoted "all" as a name', () => {
    run('makedir "all" keep');
    run('delete "all"');
    expect(run('dir')).toBe('     keep (dir)');
  });

  it('will not delete the directory it is in', () => {
    run('makedir A A/B');
    run('cd A/B');
    expect(fail('delete Work:A all')).toBe('Work:A: Object is in use');
    expect(fail('delete "" all')).toBe('Object is in use');
    expect(fs.exists('Work:A/B')).toBe(true);
  });

  it('respects protection bits', () => {
    run('echo x >f');
    run('protect f rwe');
    expect(fail('delete f')).toBe('f: Object is protected');
    expect(fail('protect f xyz')).toBe('xyz: Invalid protection bits');
  });
});

describe('copy and rename', () => {
  beforeEach(() => {
    run('makedir Src Src/Sub Dest');
    run('echo data >Src/f');
  });

  it('copies files, and directories with "all"', () => {
    run('copy Src/f to Dest');
    run('cp Src/f g');
    expect(run('type Dest/f g')).toBe('data\ndata');
    expect(fail('copy Src RAM:Backup')).toBe('Work:Src: Object is not a file');
    run('copy Src RAM:Backup all');
    expect(run('dir RAM:Backup')).toBe('     Sub (dir)\n  f');
  });

  it('renames in place and moves into a directory', () => {
    run('rename Src/f as Src/g');
    run('mv Src/g Dest');
    expect(run('type Dest/g')).toBe('data');
    run('rename Dest dest');
    expect(run('dir')).toBe('     dest (dir)\n     Src (dir)');
    expect(fail('rename Src RAM:Src')).toBe('RAM:Src: Rename across devices');
  });

  it('will not rename the directory it is in', () => {
    run('cd Src/Sub');
    expect(fail('rename Work:Src Work:Other')).toBe('Work:Src: Object is in use');
  });
});

describe('info, help, cls and mistakes', () => {
  it('info lists the disks', () => {
    run('echo 0123456789 >f');
    expect(run('info')).toBe(
      [
        'Mounted disks:',
        'Unit         Size    Used    Free Full',
        'Work:          2K      1K      2K   1%',
        'RAM:         2.0M      0K    2.0M   0%',
      ].join('\n'),
    );
  });

  it('help names every command', () => {
    const help = run('help');
    for (const name of ['dir', 'list', 'cd', 'makedir', 'delete', 'type', 'echo', 'copy', 'rename', 'info']) {
      expect(help).toMatch(new RegExp(`^${name}\\b`, 'm'));
    }
    expect(help).toContain('ls=dir');
  });

  it('cls asks the window to clear', () => {
    expect(shell.run('cls')).toEqual({ output: '', ok: true, clear: true });
    expect(shell.run('dir').clear).toBe(false);
  });

  it('ignores empty lines and comments', () => {
    expect(shell.run('')).toEqual({ output: '', ok: true, clear: false });
    expect(shell.run('  ; nothing')).toEqual({ output: '', ok: true, clear: false });
  });

  it('reports unknown commands and wrong argument counts', () => {
    expect(fail('frobnicate now')).toBe('frobnicate: Unknown command');
    expect(fail('constructor')).toBe('constructor: Unknown command');
    expect(fail('makedir')).toBe('Required argument missing');
    expect(fail('copy a')).toBe('Required argument missing');
    expect(fail('cd a b')).toBe('Too many arguments');
    expect(fail('echo hi >')).toBe('Required argument missing');
  });

  it('accepts command names in any case', () => {
    run('MakeDir A');
    expect(run('DIR')).toBe('     A (dir)');
  });

  it('reports a full disk', () => {
    expect(fail(`echo ${'x'.repeat(3000)} >big`)).toBe('Work: Disk full');
    expect(fs.exists('Work:big')).toBe(false);
  });
});

describe('execute', () => {
  it('runs a script line by line, skipping comments and blank lines', () => {
    fs.writeFile('Work:setup', '; make a place to work\nmakedir Demo\n\ncd Demo\necho hi >Notes\necho done\n');
    expect(run('execute setup')).toBe('done');
    expect(shell.cwd).toBe('Work:Demo');
    expect(fs.readFile('Work:Demo/Notes')).toBe('hi\n');
  });

  it('stops at the first failing line and says which', () => {
    fs.writeFile('Work:broken', 'echo one\ntype Missing\necho never');
    expect(fail('execute broken')).toBe('one\nMissing: Object not found\nScript stopped at line 2');
  });

  it('can redirect the output of a whole script', () => {
    fs.writeFile('Work:hello', 'echo a\necho b');
    expect(run('execute hello >RAM:out')).toBe('');
    expect(fs.readFile('RAM:out')).toBe('a\nb\n');
  });

  it('passes cls on to the window and keeps what follows', () => {
    fs.writeFile('Work:fresh', 'echo before\ncls\necho after');
    expect(shell.run('execute fresh')).toEqual({ output: 'after', ok: true, clear: true });
  });

  it('runs nested scripts but not without end', () => {
    fs.writeFile('Work:outer', 'echo outer\nexecute inner');
    fs.writeFile('Work:inner', 'echo inner');
    expect(run('execute outer')).toBe('outer\ninner');

    fs.writeFile('Work:loop', 'execute loop');
    const output = fail('execute loop');
    expect(output).toContain('Too many nested scripts');
    expect(output.split('\n')).toHaveLength(9);
  });

  it('reports a missing script', () => {
    expect(fail('execute Nothing')).toBe('Nothing: Object not found');
    expect(fail('execute')).toBe('Required argument missing');
  });
});

describe('newshell and endshell', () => {
  it('ask the window around the Shell', () => {
    const calls: string[] = [];
    shell = new Shell(fs, {
      host: { newShell: () => calls.push('new'), exit: () => calls.push('exit') },
    });
    run('newshell');
    run('endshell');
    run('exit');
    expect(calls).toEqual(['new', 'exit', 'exit']);
  });

  it('fail politely without a window system, or when the host refuses', () => {
    expect(fail('newshell')).toBe('newshell: No window system');
    expect(fail('endshell')).toBe('endshell: No window system');
    shell = new Shell(fs, {
      host: {
        newShell: () => {
          throw new ShellError('Too many Shells');
        },
      },
    });
    expect(fail('newshell')).toBe('Too many Shells');
  });
});

describe('ed', () => {
  it('hands the window system an absolute path, also for a file that is not there yet', () => {
    const edited: string[] = [];
    shell = new Shell(fs, { cwd: 'Work:', host: { edit: (path) => edited.push(path) } });
    fs.writeFile('Work:Notes', 'x');
    run('ed Notes');
    run('edit RAM:New.txt');
    expect(edited).toEqual(['Work:Notes', 'RAM:New.txt']);
  });

  it('refuses a directory, a missing name and a missing window system', () => {
    expect(fail('ed Work:Notes')).toBe('ed: No window system');
    shell = new Shell(fs, { cwd: 'Work:', host: { edit: () => {} } });
    fs.makeDir('Work:Drawer');
    expect(fail('ed Drawer')).toBe('Drawer: Object is not a file');
    expect(fail('ed')).toBe('Required argument missing');
  });
});

describe('date', () => {
  it('prints the day, date and time of the system clock', () => {
    shell = new Shell(fs, { now: () => Date.UTC(2026, 11, 4, 10, 2, 11) });
    expect(run('date')).toBe('Friday 04-Dec-26 10:02:11');
    expect(fail('date tomorrow')).toBe('Too many arguments');
  });

  it('uses the real clock unless told otherwise', () => {
    expect(run('date')).toMatch(/^\w+day \d\d-\w{3}-\d\d \d\d:\d\d:\d\d$/);
  });
});

describe('run', () => {
  it('hands the program, its absolute path and its arguments to the window system', () => {
    const started: unknown[] = [];
    const hosted = new Shell(fs, { host: { runProgram: (...all) => started.push(all.slice(0, 3)) } });
    fs.makeDir('RAM:Box');
    fs.writeFile('RAM:Box/Hello.js', "print('hi')");
    expect(hosted.run('cd RAM:Box').ok).toBe(true);
    expect(hosted.run('run hello.js one "two words"')).toMatchObject({ ok: true, output: '' });
    expect(started).toEqual([['RAM:Box/hello.js', "print('hi')", ['one', 'two words']]]);
  });

  it('fails without a window system, without a name and for a missing file', () => {
    fs.writeFile('RAM:Hello.js', '');
    expect(fail('run RAM:Hello.js')).toContain('No window system');
    const hosted = new Shell(fs, { host: { runProgram: () => {} } });
    expect(hosted.run('run').ok).toBe(false);
    expect(hosted.run('run RAM:Nothing.js').ok).toBe(false);
  });
});

describe('a script that starts programs', () => {
  let started: string[];
  let hosted: Shell;

  beforeEach(() => {
    started = [];
    hosted = new Shell(fs, { host: { runProgram: (path, _source, args) => started.push([path, ...args].join(' ')) } });
    fs.writeFile('RAM:a.js', '');
    fs.writeFile('RAM:b.js', '');
  });

  it('waits at the run line and goes on when the program has ended', () => {
    fs.writeFile('RAM:script', 'echo one\nrun RAM:a.js x\necho two\necho three');
    expect(hosted.run('execute RAM:script')).toEqual({ output: 'one', ok: true, clear: false });
    expect(hosted.busy).toBe(true);
    expect(started).toEqual(['RAM:a.js x']);
    expect(hosted.resume()).toEqual({ output: 'two\nthree', ok: true, clear: false });
    expect(hosted.busy).toBe(false);
  });

  it('runs one program after the other', () => {
    fs.writeFile('RAM:script', 'run RAM:a.js\nrun RAM:b.js\necho end');
    expect(hosted.run('execute RAM:script').output).toBe('');
    expect(started).toEqual(['RAM:a.js']);
    expect(hosted.resume().output).toBe('');
    expect(started).toEqual(['RAM:a.js', 'RAM:b.js']);
    expect(hosted.busy).toBe(true);
    expect(hosted.resume().output).toBe('end');
    expect(hosted.busy).toBe(false);
  });

  it('stops where the program failed or was stopped', () => {
    fs.writeFile('RAM:script', 'echo one\nrun RAM:a.js\necho never');
    hosted.run('execute RAM:script');
    expect(hosted.resume(true)).toEqual({ output: 'Script stopped at line 2', ok: false, clear: false });
    expect(hosted.busy).toBe(false);
    expect(hosted.resume().output).toBe('');
  });

  it('keeps the scripts around a nested one waiting too', () => {
    fs.writeFile('RAM:inner', 'echo in\nrun RAM:a.js\necho in again');
    fs.writeFile('RAM:outer', 'echo out\nexecute RAM:inner\necho out again\nrun RAM:b.js\necho end');
    expect(hosted.run('execute RAM:outer').output).toBe('out\nin');
    expect(hosted.resume().output).toBe('in again\nout again');
    expect(started).toEqual(['RAM:a.js', 'RAM:b.js']);
    expect(hosted.resume().output).toBe('end');

    hosted.run('execute RAM:outer');
    expect(hosted.resume(true).output).toBe('Script stopped at line 2\nScript stopped at line 2');
    expect(hosted.busy).toBe(false);
  });

  it('goes on at once when the program is over before the host returns', () => {
    const quick: Shell = new Shell(fs, { host: { runProgram: () => void quick.resume() } });
    fs.writeFile('RAM:script', 'run RAM:a.js\necho after');
    expect(quick.run('execute RAM:script')).toMatchObject({ output: 'after', ok: true });
    expect(quick.busy).toBe(false);
  });

  it('refuses a second program while one runs, and leaves the waiting script alone', () => {
    fs.writeFile('RAM:script', 'run RAM:a.js\necho after');
    hosted.run('execute RAM:script');
    // What the running program may ask through its system call:
    expect(hosted.run('run RAM:b.js')).toMatchObject({ ok: false, output: expect.stringContaining('already running') });
    fs.writeFile('RAM:other', 'echo x\necho y');
    expect(hosted.run('execute RAM:other').output).toBe('x\ny');
    expect(started).toEqual(['RAM:a.js']);
    expect(hosted.resume().output).toBe('after');
  });

  it('is not left waiting when the program could not be started', () => {
    const broken = new Shell(fs, {
      host: {
        runProgram: () => {
          throw new ShellError('No room');
        },
      },
    });
    fs.writeFile('RAM:script', 'run RAM:a.js\necho never');
    expect(broken.run('execute RAM:script').output).toBe('No room\nScript stopped at line 1');
    expect(broken.busy).toBe(false);
  });
});
