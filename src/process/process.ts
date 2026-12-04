import type { SysLog } from '../syslog';
import { createSyscalls, describeFailure, type ProcessEnv } from './syscalls';
import { buildWasmWorkerCode } from './wasm-source';
import { buildWorkerCode, LINE_OFFSET, type ProgramConfig } from './worker-source';

/** Where a program really runs. `post` sends a message in, `kill` ends it at once. */
export interface Sandbox {
  post(message: unknown): void;
  kill(): void;
}

/** Starts a sandbox on the given worker code and reports every message that comes out of it. */
export type SandboxFactory = (code: string, onMessage: (message: unknown) => void) => Sandbox;

export interface ProcessOptions {
  /** A name for the log, usually the program's path. */
  name: string;
  /** The program: the text of a JavaScript program, or the bytes of a WebAssembly module. */
  source: string | Uint8Array;
  args: string[];
  env: ProcessEnv;
  sandbox: SandboxFactory;
  /** Called once when the program is over: with nothing, or with why it failed or was stopped. */
  onExit(error?: string): void;
  log?: SysLog;
}

export interface Process {
  /** Stops the program at once. `onExit` is told `reason`. */
  kill(reason?: string): void;
  readonly running: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * Runs a program in a sandbox and serves its system calls. Everything that comes out of the
 * sandbox is untrusted: a message that is not a well-formed call or exit is ignored, and a
 * call can only reach what the system call table offers.
 */
export function startProcess(options: ProcessOptions): Process {
  const { name, env, log } = options;
  const syscall = createSyscalls(env);
  const config: ProgramConfig = { args: options.args, cwd: env.cwd };
  let running = true;

  const finish = (error?: string) => {
    if (!running) return;
    running = false;
    sandbox.kill();
    if (error === undefined) log?.info('proc', `${name} ended`);
    else log?.warn('proc', `${name} ended: ${error}`);
    options.onExit(error);
  };

  const answer = (id: number, result: { ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }) => {
    if (running && id !== 0) sandbox.post({ t: 'result', id, ...result });
  };

  const fail = (id: number, callName: string, e: unknown) => {
    const failure = describeFailure(e);
    if (failure) {
      log?.debug('proc', `${name}: ${callName} failed: ${failure.message}`);
      answer(id, { ok: false, error: failure });
    } else {
      // Not the program's doing: something broke on our side.
      log?.error('proc', `${name}: ${callName} broke: ${e instanceof Error ? e.message : e}`);
      answer(id, { ok: false, error: { code: 'internal', message: 'Internal error' } });
    }
  };

  const receive = (message: unknown) => {
    if (!running || !isRecord(message)) return;
    if (message.t === 'exit') {
      const { error, line } = message;
      const where = typeof line === 'number' && line > LINE_OFFSET ? ` (line ${line - LINE_OFFSET})` : '';
      finish(typeof error === 'string' ? error.slice(0, 2000) + where : undefined);
    } else if (message.t === 'call') {
      const { id, name: callName, args } = message;
      if (!Number.isSafeInteger(id) || typeof callName !== 'string' || !Array.isArray(args)) return;
      log?.debug('proc', `${name}: ${callName}`);
      try {
        const value = syscall(callName, args);
        if (value instanceof Promise) {
          value.then(
            (v) => answer(id as number, { ok: true, value: v }),
            (e) => fail(id as number, callName, e),
          );
        } else {
          answer(id as number, { ok: true, value });
        }
      } catch (e) {
        fail(id as number, callName, e);
      }
    }
  };

  log?.info('proc', `start ${name}${options.args.length ? ` with ${JSON.stringify(options.args)}` : ''}`);
  const { source } = options;
  // A module is told its own name, without the path, as its first argument.
  const shortName = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf(':')) + 1);
  const code = typeof source === 'string' ? buildWorkerCode(source, config) : buildWasmWorkerCode(source, shortName, config);
  const sandbox = options.sandbox(code, receive);

  return {
    kill: (reason = 'Stopped') => finish(reason),
    get running() {
      return running;
    },
  };
}
