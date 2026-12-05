/**
 * The code that runs inside the sandbox's worker, around the user's program. It is plain
 * JavaScript kept as text, because it is sent into the sandbox, not run here.
 *
 * It is NOT what keeps a program in: that is the frame's opaque origin and its content
 * security policy (see sandbox.ts). This part only gives the program its system calls, and
 * tidies away the worker's own globals so that a program does not use them by accident.
 */
const BOOTSTRAP = String.raw`'use strict';
const __bosMain = (() => {
  const post = self.postMessage.bind(self);
  const { setTimeout, clearTimeout, performance } = globalThis;
  const pending = new Map();
  let nextId = 1;

  self.addEventListener('message', (event) => {
    const m = event.data;
    const call = m && m.t === 'result' ? pending.get(m.id) : undefined;
    if (!call) return;
    pending.delete(m.id);
    if (m.ok) call.resolve(m.value);
    else call.reject(Object.assign(new Error(m.error.message), { code: m.error.code }));
  });

  const call = (name, ...args) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      post({ t: 'call', id, name, args });
    });

  // print needs no answer. A loop that prints without pause must not swamp the system, so
  // only so many messages go out at once; the rest wait and go out together, and beyond a
  // limit are dropped. Such a loop lets no timer run, so print itself sends what waits.
  const BURST = 20, WINDOW = 50, MAX_WAITING = 16 * 1024;
  let windowStart = 0, sent = 0, waiting = '', dropped = false, timer = 0;
  const send = (text) => post({ t: 'call', id: 0, name: 'print', args: [text] });
  const flush = () => {
    timer = 0;
    if (waiting) send(waiting.replace(/\n$/, ''));
    if (dropped) send('[some output was dropped]');
    waiting = '';
    dropped = false;
  };
  const print = (...values) => {
    const text = values.map((v) => (typeof v === 'string' ? v : describe(v))).join(' ');
    const now = performance.now();
    if (now - windowStart > WINDOW) {
      windowStart = now;
      sent = 0;
      if (waiting || dropped) { clearTimeout(timer); flush(); }
    }
    if (!waiting && sent < BURST) { sent++; send(text); return; }
    if (waiting.length + text.length > MAX_WAITING) dropped = true;
    else waiting += text + '\n';
    if (!timer) timer = setTimeout(flush, WINDOW);
  };
  const describe = (value) => {
    if (value instanceof Error) return value.name + ': ' + value.message;
    if (typeof value === 'object' && value !== null) {
      try { return JSON.stringify(value); } catch { /* cyclic: fall through */ }
    }
    return String(value);
  };

  const fs = Object.freeze({
    readFile: (path) => call('fs.readFile', path),
    writeFile: (path, content, options) => call('fs.writeFile', path, content, Boolean(options && options.append)),
    readBytes: (path) => call('fs.readBytes', path),
    writeBytes: (path, content, options) => call('fs.writeBytes', path, content, Boolean(options && options.append)),
    readDir: (path) => call('fs.readDir', path === undefined ? '' : path),
    stat: (path) => call('fs.stat', path),
    exists: (path) => call('fs.exists', path),
    makeDir: (path, options) => call('fs.makeDir', path, Boolean(options && options.parents)),
    remove: (path, options) => call('fs.remove', path, Boolean(options && options.recursive)),
    rename: (from, to) => call('fs.rename', from, to),
    copy: (from, to, options) => call('fs.copy', from, to, Boolean(options && options.recursive)),
  });
  // A window is a handle around its number; what it shows is described as data.
  const openWindow = async (options) => {
    flush();
    const id = await call('win.open', options === undefined ? {} : options);
    return Object.freeze({
      show: (content) => call('win.set', id, content),
      setTitle: (title) => call('win.title', id, title),
      event: () => call('win.event', id),
      close: () => call('win.close', id),
    });
  };
  // Sound is described as data too: a tune is text ("C4 E4:400 G4") or a list of notes.
  // play waits until the tune is over, start does not; a sample is bytes kept under a number.
  // start(tune, channel, { at }) sets the tune to begin at a time of day (as Date.now()
  // counts it), up to two seconds ahead: handed over early, it begins on time.
  const sound = Object.freeze({
    play: (tune, channel) => call('sound.play', tune, channel, true),
    start: (tune, channel, options) => call('sound.play', tune, channel, false, options && options.at),
    stop: (channel) => call('sound.stop', channel),
    beep: () => call('sound.play', 'A5:120', 3, true),
    sample: (slot, data, options) => call('sound.sample', slot, data === undefined ? null : data,
      options && options.rate !== undefined ? options.rate : 8000, Boolean(options && options.loop)),
  });
  // The language model, if one is installed: a question (text, or a conversation as a list
  // of { role, content }) in, the whole answer as text out.
  const ai = Object.freeze({
    ask: (question, options) => {
      const messages = typeof question === 'string' ? [{ role: 'user', content: question }] : question;
      const system = options && options.system;
      return call('ai.ask', {
        messages: system === undefined ? messages : [{ role: 'system', content: system }].concat(messages),
        maxTokens: options && options.maxTokens,
        temperature: options && options.temperature,
        grammar: options && options.grammar,
      });
    },
  });
  // The process table, to read: what runs in the system, the program itself marked as self.
  const proc = Object.freeze({
    list: () => call('proc.list'),
  });
  // A pipeline: the values the command before this program handed on, and to the next.
  // read gives one at a time and undefined at the end; write hands on any number.
  const held = [];
  let drained = false;
  const pipe = Object.freeze({
    read: async () => {
      if (held.length === 0 && !drained) {
        const more = await call('pipe.read', 100);
        if (more.length === 0) drained = true;
        else held.push(...more);
      }
      return held.length > 0 ? held.shift() : undefined;
    },
    readAll: async () => {
      const all = [];
      for (let value = await pipe.read(); value !== undefined; value = await pipe.read()) all.push(value);
      return all;
    },
    write: (...values) => call('pipe.write', values),
  });
  const api = {
    print,
    pipe,
    openWindow,
    sound,
    ai,
    proc,
    input: (prompt) => { flush(); return call('input', prompt === undefined ? '' : String(prompt)); },
    system: (line) => { flush(); return call('system', line); },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fs,
  };

  let over = false;
  const end = (error) => {
    if (over) return;
    over = true;
    if (timer) clearTimeout(timer);
    flush();
    post(error === undefined ? { t: 'exit' } : { t: 'exit', error });
  };
  const explain = (e, lineOffset) => {
    if (!(e instanceof Error)) return String(e);
    const at = /:(\d+):\d+\)?\s*$/m.exec(String(e.stack || '').split('\n').find((l) => l.includes('blob:')) || '');
    const line = at ? Number(at[1]) - lineOffset : 0;
    return e.name + ': ' + e.message + (line > 0 ? ' (line ' + line + ')' : '');
  };

  let lineOffset = 0;
  self.onunhandledrejection = (event) => end(explain(event.reason, lineOffset));

  // Tidy away everything the worker offers beyond the language: what is not on this list is
  // removed from the global object and from the prototypes behind it, where fetch and its
  // like really live. See the note at the top: this is housekeeping, not the wall.
  const KEEP = new Set(['Object', 'Function', 'Array', 'Number', 'parseFloat', 'parseInt', 'Infinity', 'NaN',
    'undefined', 'Boolean', 'String', 'Symbol', 'Date', 'Promise', 'RegExp', 'Error', 'AggregateError', 'EvalError',
    'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'SuppressedError', 'globalThis', 'JSON',
    'Math', 'Intl', 'ArrayBuffer', 'SharedArrayBuffer', 'Atomics', 'DataView', 'Uint8Array', 'Int8Array',
    'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'BigUint64Array', 'BigInt64Array', 'Uint8ClampedArray',
    'Float16Array', 'Float32Array', 'Float64Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef',
    'FinalizationRegistry', 'BigInt', 'Proxy', 'Reflect', 'Iterator', 'DisposableStack', 'AsyncDisposableStack',
    'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'eval', 'isFinite',
    'isNaN', 'WebAssembly',
    // Not the language proper, but what programs expect beside it, and harmless.
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
    'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'URL', 'URLSearchParams', 'performance', 'crypto', 'console']);
  for (let scope = globalThis; scope && Object.getPrototypeOf(scope) !== null; scope = Object.getPrototypeOf(scope)) {
    for (const name of Reflect.ownKeys(scope)) {
      if (typeof name === 'string' && KEEP.has(name)) continue;
      try {
        if (!Reflect.deleteProperty(scope, name)) Object.defineProperty(scope, name, { value: undefined, writable: false });
      } catch { /* cannot be removed; the wall is elsewhere */ }
    }
  }
  // console.log and its kin print into the Shell window.
  globalThis.console = Object.freeze({ log: print, info: print, warn: print, error: print, debug: print });

  return (main, config) => {
    lineOffset = config.lineOffset;
    api.exit = () => { end(); return new Promise(() => {}); };
    Promise.resolve()
      .then(() => main(config.args, config.cwd, api.print, api.input, api.fs, api.sleep, api.system, api.exit, api.openWindow, api.sound, api.ai, api.proc, api.pipe))
      .then(() => end(), (e) => end(explain(e, config.lineOffset)));
  };
})();
`;

export interface ProgramConfig {
  /** The words after the program's name on the command line. */
  args: string[];
  /** The Shell's current directory when the program started. */
  cwd: string;
}

/** What a program sees besides the language itself, in the order they are handed in. */
export const PROGRAM_GLOBALS = ['args', 'cwd', 'print', 'input', 'fs', 'sleep', 'system', 'exit', 'openWindow', 'sound', 'ai', 'proc', 'pipe'] as const;

const HEAD = `__bosMain(async function (${PROGRAM_GLOBALS.join(', ')}) {\n"use strict";\n`;

/** How many lines of the worker's code come before the first line of the program. */
export const LINE_OFFSET = (BOOTSTRAP + HEAD).split('\n').length - 1;

/**
 * The whole text of the worker for one run of a program: the bootstrap, then the program as
 * the body of an async function, so that it can use `await` at its top level.
 */
export function buildWorkerCode(source: string, config: ProgramConfig): string {
  const settings = JSON.stringify({ args: config.args, cwd: config.cwd, lineOffset: LINE_OFFSET });
  return `${BOOTSTRAP}${HEAD}${source}\n}, ${settings});\n`;
}
