import type { FromCompiler, ToCompiler } from './protocol';

// The compiler's own thread: a long compilation does not freeze the desktop and can be
// stopped from outside. It holds no files; it asks the page for each one it needs.

const scope = self as unknown as {
  postMessage(message: FromCompiler): void;
  onmessage: ((event: MessageEvent<ToCompiler>) => void) | null;
};

// The compiler finishes loading some time after this script has run (part of it is itself
// WebAssembly, awaited at the top of its module). The page sends its first message at once,
// and a message that arrives before `onmessage` is set is lost. So the compiler is loaded
// behind the handler, not imported above it.
const compiler = import('./asc');

const waiting = new Map<number, (text: string | null) => void>();
let nextId = 1;

const read = (name: string) =>
  new Promise<string | null>((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    scope.postMessage({ t: 'read', id, name });
  });

scope.onmessage = (event) => {
  const message = event.data;
  if (message.t === 'file') {
    waiting.get(message.id)?.(message.text);
    waiting.delete(message.id);
  } else {
    const work =
      message.t === 'compile'
        ? compiler.then(({ compileProgram }) => compileProgram(message.entry, read))
        : import('./wat').then(({ assembleProgram }) => assembleProgram(message.name, message.text));
    void work
      .catch((e: unknown) => ({ messages: `The compiler could not be loaded: ${e instanceof Error ? e.message : e}` }))
      .then((output) => scope.postMessage({ t: 'done', ...output }));
  }
};
