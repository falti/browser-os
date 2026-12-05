import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { buildDoRequest, carryOut, doGrammar, isDestructive, readAnswer, Shell, type DoIO } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';

let fs: FileSystem;

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  fs.writeFile('RAM:Notes.txt', 'hello');
  fs.makeDir('RAM:Projects');
});

/** A window that records what it is shown and answers questions as told. */
function window(answer = 'y') {
  const shown: string[] = [];
  const io: DoIO = {
    echo: (line) => shown.push(`> ${line}`),
    print: (text) => shown.push(text),
    confirm: async (question) => {
      shown.push(`? ${question}`);
      return answer === 'y';
    },
  };
  return { shown, io };
}

describe('the request for the model', () => {
  it('holds the answer to command lines with a grammar of the commands it may use', () => {
    const grammar = doGrammar();
    expect(grammar).toMatch(/^root ::= line/);
    expect(grammar).toContain('"dir"');
    expect(grammar).toContain('"makedir"');
    expect(grammar).toContain('"; "');
    for (const kept of ['"ask"', '"do"', '"aishell"', '"endshell"']) expect(grammar).not.toContain(kept);
    // Placeholders of a usage line cannot be copied.
    expect(grammar).toContain('rest ::= (" " [^\\n<\\[\\]]+)?');
  });

  it('tells the model the commands, shows it examples and where the Shell stands', () => {
    const { messages, grammar } = buildDoRequest(fs, 'RAM:', 'tidy up');
    expect(grammar).toBe(doGrammar());
    expect(messages[0]!.role).toBe('system');
    expect(messages[0]!.content).toContain('makedir <name>');
    expect(messages[0]!.content).toContain('RAM:');
    expect(messages.filter((m) => m.role === 'assistant').length).toBeGreaterThan(3);
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: 'Directory RAM: contains: Notes.txt, Projects/\nRequest: tidy up',
    });
    fs.writeFile('RAM:Projects/Song.txt', '');
    expect(buildDoRequest(fs, 'RAM:', 'x').messages.at(-1)).toEqual({
      role: 'user',
      content: 'Directory RAM: contains: Notes.txt, Projects/ (Song.txt)\nRequest: x',
    });
  });
});

describe('the answer', () => {
  it('is read as command lines and notes, at most four lines', () => {
    expect(readAnswer('dir\n\n```\n; just looking\ncd Projects\ndir\na\nb\nc')).toEqual({
      lines: ['dir', 'cd Projects', 'a', 'b'],
      notes: ['just looking'],
    });
  });

  it('is agreed to first when it deletes, renames or writes over a file', () => {
    for (const line of ['delete Notes.txt', 'rm Notes.txt', 'rename Notes.txt Old.txt', 'mv a b', 'echo hi > Notes.txt', 'echo hi >Notes.txt']) {
      expect(isDestructive(line, fs, 'RAM:'), line).toBe(true);
    }
    for (const line of ['dir', 'echo hi >> Notes.txt', 'echo hi > New.txt', 'echo "> Notes.txt"', 'type "unclosed']) {
      expect(isDestructive(line, fs, 'RAM:'), line).toBe(false);
    }
  });
});

describe('carrying out an answer', () => {
  it('runs each line as typed in the Shell and shows its output', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window();
    expect(await carryOut(shell, 'makedir Old\ncd Old\necho hi > Hi.txt', io)).toEqual({ rest: [] });
    expect(shown).toEqual(['> makedir Old', '> cd Old', '> echo hi > Hi.txt']);
    expect(shell.cwd).toBe('RAM:Old');
    expect(fs.readFile('RAM:Old/Hi.txt')).toBe('hi\n');
  });

  it('stops at the first line that fails', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window();
    expect(await carryOut(shell, 'type Missing\nmakedir Never', io)).toEqual({ error: 'Stopped at: type Missing', rest: [] });
    expect(shown[0]).toBe('> type Missing');
    expect(fs.exists('RAM:Never')).toBe(false);
  });

  it('asks before it deletes, and runs nothing on no', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const refused = window('n');
    expect((await carryOut(shell, 'delete Notes.txt', refused.io)).error).toBe('Not run');
    expect(refused.shown).toEqual(['  delete Notes.txt', '? Run this? (y/n) ']);
    expect(fs.exists('RAM:Notes.txt')).toBe(true);

    const agreed = window('y');
    expect((await carryOut(shell, 'delete Notes.txt', agreed.io)).error).toBeUndefined();
    expect(fs.exists('RAM:Notes.txt')).toBe(false);
  });

  it('asks nothing in yolo mode', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window('n');
    expect((await carryOut(shell, 'delete Notes.txt', io, { confirm: false })).error).toBeUndefined();
    expect(shown).toEqual(['> delete Notes.txt', 'Notes.txt  Deleted']);
    expect(fs.exists('RAM:Notes.txt')).toBe(false);
  });

  it('hands back the lines from the first that starts a program, for after the do', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window();
    expect(await carryOut(shell, 'cd Projects\nrun Hello.js\ndir', io)).toEqual({ rest: ['run Hello.js', 'dir'] });
    expect(shown).toEqual(['> cd Projects']);
    expect(await carryOut(shell, 'asc Hello.ts', io)).toEqual({ rest: ['asc Hello.ts'] });
  });

  it('does not pour a binary file into the window', async () => {
    fs.writeBytes('RAM:Chime.8svx', new Uint8Array([0, 1, 2, 255]));
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window();
    expect((await carryOut(shell, 'type Chime.8svx', io)).error).toBe('Stopped at: type Chime.8svx');
    expect(shown).toEqual(['> type Chime.8svx', 'Chime.8svx: Object is not a text file; try hex "Chime.8svx"']);
  });

  it('shows a note and runs nothing when the model says it cannot', async () => {
    const shell = new Shell(fs, { cwd: 'RAM:' });
    const { shown, io } = window();
    expect((await carryOut(shell, '; That is not something the Shell can do.', io)).error).toBe('Nothing was run');
    expect(shown).toEqual(['That is not something the Shell can do.']);
    expect((await carryOut(shell, '', io)).error).toBe('do: The language model gave no command');
  });
});

describe('the AI Shell', () => {
  it('hands plain words to do, exactly as typed, and waits like for a program', () => {
    const requests: [string, boolean][] = [];
    const shell = new Shell(fs, { cwd: 'RAM:', host: { do: (request, { confirm }) => requests.push([request, confirm]) } });
    expect(shell.run('aishell').output).toMatch(/^AI Shell on/);
    expect(shell.prompt).toBe('AI 1.RAM:> ');
    shell.run('copy the notes; then say "hi" > somewhere *');
    expect(requests).toEqual([['copy the notes; then say "hi" > somewhere *', true]]);
    expect(shell.busy).toBe(true);
    shell.resume();
    shell.run('aishell yolo');
    shell.run('delete everything');
    expect(requests[1]).toEqual(['delete everything', false]);
    shell.resume();
  });

  it('runs a line with ! as it is, and aishell off goes back', () => {
    const shell = new Shell(fs, { cwd: 'RAM:', host: { do: () => {} } });
    shell.run('aishell on');
    expect(shell.run('!echo plain').output).toBe('plain');
    expect(shell.run('   ').ok).toBe(true);
    expect(shell.run('aishell off').output).toMatch(/off/);
    expect(shell.prompt).toBe('1.RAM:> ');
    expect(shell.run('echo again').output).toBe('again');
  });

  it('refuses without a language model, and do without words', () => {
    const shell = new Shell(fs);
    expect(shell.run('aishell on').output).toBe('aishell: No language model in this system');
    expect(shell.aiMode).toBe('off');
    expect(shell.run('do something').output).toBe('do: No language model in this system');
    expect(new Shell(fs, { host: { do: () => {} } }).run('do').output).toBe('Usage: do <request>');
    expect(shell.run('aishell maybe').output).toBe('Usage: aishell [on|off|yolo]');
  });

  it('runs the chosen lines as commands, not as plain words again', async () => {
    const requests: string[] = [];
    const shell = new Shell(fs, { cwd: 'RAM:', host: { do: (request) => requests.push(request) } });
    shell.run('aishell on');
    shell.run('what is here?');
    const { shown, io } = window();
    expect(await carryOut(shell, 'echo here', io)).toEqual({ rest: [] });
    expect(shown).toEqual(['> echo here', 'here']);
    expect(requests).toEqual(['what is here?']);
    shell.resume();
  });

  it('runs lines handed to resume first, shown as typed, before a waiting script goes on', () => {
    fs.writeFile('RAM:Script', 'do something\necho after\n');
    const started: string[] = [];
    const shell = new Shell(fs, {
      cwd: 'RAM:',
      host: { do: () => {}, runProgram: (path) => started.push(path) },
    });
    fs.writeFile('RAM:Prog.js', '');
    expect(shell.run('execute Script').output).toBe('');
    // The do hands over a program line and one more; the program waits again, then the rest.
    expect(shell.resume(false, ['echo first', 'run Prog.js', 'echo second']).output).toBe('1.RAM:> echo first\nfirst\n1.RAM:> run Prog.js');
    expect(started).toEqual(['RAM:Prog.js']);
    expect(shell.resume().output).toBe('1.RAM:> echo second\nsecond\nafter');
    // A failing handed-over line stops the script behind it.
    shell.run('execute Script');
    expect(shell.resume(false, ['type Missing']).output).toBe('1.RAM:> type Missing\nMissing: Object not found\nScript stopped at line 1');
  });

  it('leaves scripts alone: their lines stay commands', () => {
    fs.writeFile('RAM:Script', 'echo from the script\n');
    const shell = new Shell(fs, { cwd: 'RAM:', host: { do: () => {} } });
    shell.run('aishell on');
    expect(shell.run('!execute Script').output).toBe('from the script');
  });
});
