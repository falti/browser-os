import type { Sandbox, SandboxFactory } from './process';

/**
 * The page inside the sandbox frame. Its policy allows no connection of any kind and no code
 * but its own inline script and workers made from text it is given. It runs none of the
 * user's code itself: it starts the worker and passes messages between it and the OS.
 *
 * 'wasm-unsafe-eval' lets the worker compile WebAssembly, which .wasm programs need. It does
 * not allow JavaScript's eval, and a module can reach nothing but the functions the worker
 * hands it, so it is held by the same wall as a JavaScript program.
 */
const RELAY_PAGE = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:">
<script>
let worker;
addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const message = event.data;
  if (message && message.t === 'start' && !worker) {
    worker = new Worker(URL.createObjectURL(new Blob([message.code], { type: 'text/javascript' })));
    worker.onmessage = (out) => parent.postMessage(out.data, '*');
    worker.onerror = (error) => {
      error.preventDefault();
      parent.postMessage({ t: 'exit', error: String(error.message || 'The program could not be started'), line: error.lineno }, '*');
    };
  } else if (worker) {
    worker.postMessage(message);
  }
});
parent.postMessage({ t: 'ready' }, '*');
</script>`;

/**
 * Runs worker code where it cannot reach this page or anything of the browser's that
 * matters, in two layers:
 *
 *   - A frame with `sandbox="allow-scripts"` only. That gives it an origin of its own, shared
 *     with nothing: no access to this page's DOM, to localStorage (so not to the disks), to
 *     IndexedDB, cookies or caches of this site. Its content security policy forbids every
 *     network connection and every script from elsewhere.
 *   - Inside the frame, a Web Worker, which inherits that origin and policy. A worker has no
 *     DOM at all and cannot navigate, and it runs on its own thread, so a program that never
 *     stops cannot freeze the desktop and can be ended from outside.
 *
 * The only way in or out is the message channel, which process.ts guards. `kill` removes
 * the frame, which ends the worker whatever it is doing.
 */
export const createSandbox: SandboxFactory = (code, onMessage): Sandbox => {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.hidden = true;
  frame.srcdoc = RELAY_PAGE;

  const listener = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return; // not from this sandbox
    const message: unknown = event.data;
    if (typeof message === 'object' && message !== null && (message as { t?: unknown }).t === 'ready') {
      frame.contentWindow?.postMessage({ t: 'start', code }, '*');
    } else {
      onMessage(message);
    }
  };
  window.addEventListener('message', listener);
  document.body.append(frame);

  return {
    // The frame's origin is opaque, so it cannot be named as the target; only this frame gets it.
    post: (message) => frame.contentWindow?.postMessage(message, '*'),
    kill: () => {
      window.removeEventListener('message', listener);
      frame.remove();
    },
  };
};
