import { FsError, formatPath, parsePath, resolvePath, type FileSystem } from '../fs';
import type { SysLog } from '../syslog';
import type { FromCompiler, ToCompiler } from './protocol';

/** As much of a Worker as the compiler service uses, so that tests can stand in for it. */
export interface CompilerWorker {
  postMessage(message: ToCompiler): void;
  terminate(): void;
  onmessage: ((event: { data: FromCompiler }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

export interface CompileJob {
  /** The main source file, absolute: AssemblyScript, or WebAssembly text when it ends in ".wat". */
  source: string;
  /** Where the module is written, absolute. */
  output: string;
  print(text: string): void;
  /** Called once when the job is over: with nothing, or with why it failed or was stopped. */
  onExit(error?: string): void;
}

export interface CompilerOptions {
  /** How long one compilation may take, in milliseconds. */
  timeout?: number;
  /** After how long without a sign of life the user is told the compiler is being loaded. */
  patience?: number;
  log?: SysLog;
}

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf(':')) + 1);

/**
 * A file name as the compiler writes it ("../lib/util.ts"), as an absolute path. The names
 * are relative to `dir`, the directory of the main source file; ".." becomes the empty part
 * that means "parent" in an AmigaDOS path, and one more slash keeps it from being dropped
 * at the end.
 */
export function compilerPath(name: string, dir: string): string {
  const parts = name.split('/').filter((part) => part !== '.');
  const amiga = parts.map((part) => (part === '..' ? '' : part)).join('/');
  return resolvePath(amiga + (parts[parts.length - 1] === '..' ? '/' : ''), dir);
}

/**
 * The compiler as a system service: turns an AssemblyScript source file on a disk, or one in
 * WebAssembly's text format, into a WebAssembly program beside it. The compiler itself runs in a worker, started on first use
 * and kept for the next job, because loading it takes far longer than compiling.
 *
 * The worker is our own code, but it reads on behalf of whoever asked, so it is given text
 * files only, and only through here.
 */
export class Compiler {
  private idle: CompilerWorker | null = null;
  private readonly timeout: number;
  private readonly patience: number;
  private readonly log: SysLog | undefined;

  constructor(
    private readonly fs: FileSystem,
    private readonly createWorker: () => CompilerWorker,
    options: CompilerOptions = {},
  ) {
    this.timeout = options.timeout ?? 60_000;
    this.patience = options.patience ?? 500;
    this.log = options.log;
  }

  /** Starts a compilation and returns at once. `kill` stops it; `onExit` is told `reason`. */
  start(job: CompileJob): { kill(reason?: string): void } {
    const { fs, log } = this;
    const { volume, parts } = parsePath(job.source);
    const dir = formatPath({ volume, parts: parts.slice(0, -1) });
    const entry = parts[parts.length - 1] ?? '';
    const worker = this.idle ?? this.createWorker();
    this.idle = null;
    const assembling = /\.wat$/i.test(entry);
    const done = assembling ? 'assembled' : 'compiled';
    let running = true;
    let alive = false;

    const finish = (error: string | undefined, keep: boolean) => {
      if (!running) return;
      running = false;
      clearTimeout(deadline);
      clearTimeout(notice);
      worker.onmessage = worker.onerror = null;
      // A worker that did its job is kept for the next one; any other is not to be trusted.
      if (keep && !this.idle) this.idle = worker;
      else worker.terminate();
      if (error === undefined) log?.info('compiler', `${job.source} ${done} to ${job.output}`);
      else log?.warn('compiler', `${job.source}: ${error}`);
      job.onExit(error);
    };

    const deadline = setTimeout(() => finish('The compiler took too long and was stopped', false), this.timeout);
    const notice = setTimeout(() => {
      if (running && !alive) job.print('Loading the compiler...');
    }, this.patience);

    const readSource = (name: string): string | null => {
      try {
        const path = compilerPath(name, dir);
        return fs.stat(path).type === 'file' && !fs.stat(path).binary ? fs.readFile(path) : null;
      } catch (e) {
        if (e instanceof FsError) return null;
        throw e;
      }
    };

    worker.onerror = (event) => finish(`The compiler could not be started${event.message ? `: ${event.message}` : ''}`, false);
    worker.onmessage = ({ data }) => {
      if (!running) return;
      alive = true;
      if (data.t === 'read') {
        worker.postMessage({ t: 'file', id: data.id, text: readSource(data.name) });
        return;
      }
      // The last line of a failure is its summary ("FAILURE 2 compile error(s)").
      const lines = data.messages === '' ? [] : data.messages.split('\n');
      const summary = /^FAILURE /.test(lines[lines.length - 1] ?? '') ? lines.pop()!.replace(/^FAILURE /, '') : undefined;
      const messages = lines.join('\n').trim();
      if (messages) job.print(messages);
      if (!data.binary) {
        finish(`${entry}: ${summary ?? `Not ${done}`}`, true);
        return;
      }
      try {
        fs.writeBytes(job.output, data.binary);
      } catch (e) {
        if (!(e instanceof FsError)) throw e;
        finish(e.message, true);
        return;
      }
      job.print(`${baseName(job.output)}: ${data.binary.length} bytes`);
      finish(undefined, true);
    };

    log?.info('compiler', `${assembling ? 'assemble' : 'compile'} ${job.source}`);
    if (assembling) {
      // A text in this format stands alone, so it is sent along and the worker asks for nothing.
      let text: string;
      try {
        if (fs.stat(job.source).binary) throw new FsError('not-text', entry);
        text = fs.readFile(job.source);
      } catch (e) {
        if (!(e instanceof FsError)) throw e;
        // Not before start() has returned: the caller has no handle yet.
        const { message } = e;
        queueMicrotask(() => finish(message, true));
        return { kill: (reason = 'Stopped') => finish(reason, false) };
      }
      worker.postMessage({ t: 'assemble', name: entry, text });
    } else {
      worker.postMessage({ t: 'compile', entry });
    }
    return { kill: (reason = 'Stopped') => finish(reason, false) };
  }
}
