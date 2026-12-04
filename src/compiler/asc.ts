import asc from 'assemblyscript/asc';
import sysSource from '../../userland/sdk/sys.ts?raw';
import wasiSource from '../../userland/sdk/wasi.ts?raw';

/**
 * The AssemblyScript compiler, wrapped for Browser OS. It runs wherever it is called: in the
 * compiler worker in the browser (compiler-worker.ts), and directly in the tests.
 *
 * It is large (the code generator alone is several megabytes), so nothing on the page may
 * import this module directly; the page reaches it through the worker.
 */

/** The system library, compiled into the system. A program imports it as "sys". */
const LIBRARY: Record<string, string> = { 'sys.ts': sysSource, 'wasi.ts': wasiSource };
/** A directory that exists only for the compiler; see `readFile` below. */
const LIBRARY_DIR = '~bos';

export interface CompileOutput {
  /** The module, when the program compiled. */
  binary?: Uint8Array;
  /** What the compiler had to say: errors and warnings with their places. May be empty. */
  messages: string;
}

/**
 * Compiles the program whose main file is `entry`. File names are relative to the directory
 * of that file, with "/" between the parts and ".." for the parent; `read` returns the text
 * of one, or null when there is no such file.
 *
 * The result is a WASI module for Browser OS: it exports `_start`, never frees memory (the
 * `stub` runtime, as a program is short-lived) and imports nothing but WASI.
 */
export async function compileProgram(entry: string, read: (name: string) => Promise<string | null>): Promise<CompileOutput> {
  const stderr = asc.createMemoryStream();
  let binary: Uint8Array | undefined;
  try {
    const { error } = await asc.main(
      [
        entry,
        '--lib', LIBRARY_DIR,
        '--outFile', 'out.wasm',
        '--runtime', 'stub',
        '--optimize',
        '--exportStart', '_start',
        '--use', 'abort=',
        '--noColors',
      ],
      {
        stdout: asc.createMemoryStream(),
        stderr,
        readFile: async (name, baseDir) => {
          if (baseDir === LIBRARY_DIR) return Object.hasOwn(LIBRARY, name) ? LIBRARY[name]! : null;
          // A project file the compiler looks for by itself; a program here has none.
          if (name === 'asconfig.json') return null;
          return read(name);
        },
        writeFile: (_name, contents) => {
          if (typeof contents !== 'string') binary = contents;
        },
        listFiles: () => [],
      },
    );
    const messages = stderr.toString().trim();
    return error || !binary ? { messages: messages || String(error?.message ?? 'Nothing was compiled') } : { binary, messages };
  } catch (e) {
    return { messages: `The compiler failed: ${e instanceof Error ? e.message : e}` };
  }
}
