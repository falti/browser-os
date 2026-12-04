import { describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { Shell } from '../src/shell';
import { MemoryBackend, StorageFullError } from '../src/storage/backend';
import { atLeast, formatEntry, LoggingBackend, SysLog } from '../src/syslog';

const at = Date.UTC(2026, 11, 4, 10, 2, 11, 42);
const messages = (log: SysLog, source?: string) =>
  log
    .entries()
    .filter((e) => source === undefined || e.source === source)
    .map((e) => `${e.level} ${e.message}`);

describe('SysLog', () => {
  it('keeps entries in order, numbered and timed', () => {
    const log = new SysLog({ now: () => at });
    log.info('boot', 'one');
    log.warn('fs', 'two');
    expect(log.entries()).toEqual([
      { seq: 1, time: at, level: 'info', source: 'boot', message: 'one' },
      { seq: 2, time: at, level: 'warn', source: 'fs', message: 'two' },
    ]);
  });

  it('drops the oldest entries beyond its capacity, and numbers on after a clear', () => {
    const log = new SysLog({ capacity: 3 });
    for (let i = 1; i <= 5; i++) log.debug('t', `m${i}`);
    expect(log.entries().map((e) => e.message)).toEqual(['m3', 'm4', 'm5']);
    log.clear();
    expect(log.entries()).toEqual([]);
    expect(log.add('info', 't', 'next').seq).toBe(6);
  });

  it('tells listeners at once, until they unsubscribe, and survives one that throws', () => {
    const log = new SysLog();
    const seen: string[] = [];
    log.subscribe(() => {
      throw new Error('broken viewer');
    });
    const stop = log.subscribe((entry) => seen.push(entry.message));
    log.info('t', 'a');
    stop();
    log.info('t', 'b');
    expect(seen).toEqual(['a']);
    expect(log.entries()).toHaveLength(2);
  });

  it('formats an entry as one line, and compares levels', () => {
    const log = new SysLog({ now: () => at });
    expect(formatEntry(log.add('info', 'fs', 'write Work:Notes (12 chars)'))).toBe(
      '10:02:11.042 info  fs       write Work:Notes (12 chars)',
    );
    expect(atLeast('warn', 'info')).toBe(true);
    expect(atLeast('debug', 'info')).toBe(false);
    expect(atLeast('error', 'error')).toBe(true);
  });
});

describe('LoggingBackend', () => {
  it('reports writes and removals, not reads', () => {
    const log = new SysLog();
    const backend = new LoggingBackend(new MemoryBackend(), log);
    backend.set('k', 'hello');
    expect(backend.get('k')).toBe('hello');
    expect(backend.keys('')).toEqual(['k']);
    backend.remove('k');
    expect(messages(log)).toEqual(['debug set k (5 chars)', 'debug remove k']);
  });

  it('reports a write that fails as an error and passes the failure on', () => {
    const log = new SysLog();
    const full = new MemoryBackend();
    full.set = () => {
      throw new StorageFullError();
    };
    expect(() => new LoggingBackend(full, log).set('k', 'v')).toThrow(StorageFullError);
    expect(messages(log)).toEqual(['error set k (1 chars) failed: Storage is full']);
  });
});

describe('what the layers report', () => {
  const setup = () => {
    const log = new SysLog();
    const fs = new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 4096 })], log);
    return { log, fs };
  };

  it('the filesystem reports mounts, changes and reads, but not looking around', () => {
    const { log, fs } = setup();
    fs.makeDir('Work:Box');
    fs.writeFile('Work:Box/Notes', 'hello');
    fs.writeFile('Work:Box/Notes', '!', { append: true });
    fs.readFile('Work:Box/Notes');
    fs.stat('Work:Box');
    fs.exists('Work:Nothing');
    fs.readDir('Work:');
    fs.rename('Work:Box/Notes', 'Work:Notes');
    fs.setProtection('Work:Notes', '----r-e-');
    fs.remove('Work:Box');
    expect(messages(log)).toEqual([
      'info mount Work: (0 of 4096 bytes used)',
      'info makedir Work:Box',
      'info write Work:Box/Notes (5 chars)',
      'info append Work:Box/Notes (1 chars)',
      'debug read Work:Box/Notes',
      'info rename Work:Box/Notes to Work:Notes',
      'info protect Work:Notes ----r-e-',
      'info delete Work:Box',
    ]);
  });

  it('the filesystem reports a failed call as a warning, and a copy with its parts', () => {
    const { log, fs } = setup();
    log.clear();
    expect(() => fs.readFile('Work:Nothing')).toThrow();
    fs.writeFile('Work:a', 'x');
    fs.copy('Work:a', 'Work:b');
    expect(messages(log)).toEqual([
      'warn read Work:Nothing failed: Nothing: Object not found',
      'info write Work:a (1 chars)',
      'info copy Work:a to Work:b',
      'debug read Work:a',
      'info write Work:b (1 chars)',
    ]);
  });

  it('the Shell reports each command line, script lines and failures', () => {
    const { log, fs } = setup();
    const shell = new Shell(fs, { process: 2, log });
    fs.writeFile('Work:script', 'echo hi\n');
    log.clear();
    shell.run('execute script');
    shell.run('nonsense');
    shell.run('   ');
    expect(messages(log, 'shell')).toEqual([
      'info 2> execute script',
      'info 2 script> echo hi',
      'info 2> nonsense',
      'warn 2> failed: nonsense: Unknown command',
    ]);
    log.clear();
    fs.writeFile('Work:bad', 'nonsense\n');
    shell.run('execute bad');
    expect(messages(log, 'shell')).toEqual([
      'info 2> execute bad',
      'info 2 script> nonsense',
      'warn 2> failed: nonsense: Unknown command',
      'warn 2> failed: execute bad',
    ]);
  });

  it('the syslog command prints the newest lines', () => {
    const { log, fs } = setup();
    const shell = new Shell(fs, { log });
    log.clear();
    for (let i = 1; i <= 30; i++) log.info('t', `m${i}`);
    const twenty = shell.run('syslog').output.split('\n');
    expect(twenty).toHaveLength(20);
    expect(twenty[19]).toMatch(/info  shell    1> syslog$/);
    expect(shell.run('syslog 2').output.split('\n')[0]).toMatch(/1> syslog$/);
    expect(shell.run('syslog many')).toMatchObject({ ok: false, output: 'many: Not a number' });
    expect(new Shell(fs).run('syslog')).toMatchObject({ ok: false, output: 'syslog: No system log' });
  });
});
