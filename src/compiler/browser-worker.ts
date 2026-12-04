import type { CompilerWorker } from './service';

/** Starts the compiler worker in the browser. Its code is loaded only now, on first use. */
export const createCompilerWorker = (): CompilerWorker =>
  new Worker(new URL('./compiler-worker.ts', import.meta.url), { type: 'module', name: 'compiler' }) as unknown as CompilerWorker;
