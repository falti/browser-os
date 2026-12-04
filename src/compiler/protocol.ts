/** The messages between the page and the compiler worker. */

/** To the worker: compile this file; assemble this text; and the answer to a `read`. */
export type ToCompiler =
  | { t: 'compile'; entry: string }
  | { t: 'assemble'; name: string; text: string }
  | { t: 'file'; id: number; text: string | null };

/** From the worker: it wants a file; and the result, which ends the job. */
export type FromCompiler =
  | { t: 'read'; id: number; name: string }
  | { t: 'done'; binary?: Uint8Array; messages: string };
