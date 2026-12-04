import binaryen from 'binaryen';
import type { CompileOutput } from './asc';

/**
 * The assembler: WebAssembly's text format (WAT) to a module. It is Binaryen's parser, the
 * same Binaryen the AssemblyScript compiler is built on, so it costs no second download; like
 * asc.ts it is large and must only be reached through the compiler worker.
 *
 * `name` is the file's name, for the messages. A text may use anything the browser's engine
 * understands; whether it does is asked of the engine itself, which is also what will run it.
 */
export function assembleProgram(name: string, text: string): CompileOutput {
  let binary: Uint8Array;
  try {
    const module = binaryen.parseText(text);
    try {
      // Otherwise the writer may refuse what the parser took (bulk memory, sign extension...).
      module.setFeatures(binaryen.Features.All);
      // The writer tidies the instructions by these levels, and the AssemblyScript compiler
      // leaves its own behind: a text is to become the same program whatever ran before, with
      // its instructions as they were written.
      binaryen.setOptimizeLevel(0);
      binaryen.setShrinkLevel(0);
      binary = module.emitBinary();
    } finally {
      module.dispose();
    }
  } catch (e) {
    // The parser names the place itself: "3:12: error: unrecognized instruction".
    const message = said(e).trim();
    return { messages: `${name}:${message.replace(/^(\d+:\d+): error: /, '$1: ')}` };
  }

  let exports: string[];
  try {
    exports = WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource)).map((e) => e.name);
  } catch (e) {
    const message = said(e).replace(/^WebAssembly\.Module\(\): /, '');
    return { messages: `${name}: ${message}` };
  }
  // Not a mistake: a module may be meant for something else than `run`.
  const missing = ['_start', 'memory'].filter((needed) => !exports.includes(needed));
  const messages = missing.length ? `${name}: no export ${missing.map((m) => `"${m}"`).join(' and ')}, so "run" cannot start it` : '';
  return { binary, messages };
}

/** What was thrown, as text. Binaryen's errors are not always instances of our Error. */
function said(e: unknown): string {
  const message = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(e);
}
