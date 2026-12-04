import vm from 'node:vm';
import type { SandboxFactory } from '../../src/process';

/**
 * Runs worker code in a bare Node context, standing in for the sandbox's worker, with the
 * few things of a real worker that the WebAssembly runner uses. `extra` adds to the
 * context's globals or replaces them.
 */
export const nodeSandbox =
  (extra: object = {}): SandboxFactory =>
  (code, onMessage) => {
    const listeners: ((event: { data: unknown }) => void)[] = [];
    let dead = false;
    const self = {
      postMessage: (m: unknown) => queueMicrotask(() => dead || onMessage(structuredClone(m))),
      addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => listeners.push(listener),
    };
    const context = { self, performance, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, crypto, ...extra };
    vm.runInNewContext(code, context, { filename: 'blob:test' });
    return {
      post: (m) => queueMicrotask(() => dead || listeners.forEach((l) => l({ data: structuredClone(m) }))),
      kill: () => (dead = true),
    };
  };
