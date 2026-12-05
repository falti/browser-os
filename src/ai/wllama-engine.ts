import { Wllama, type WllamaLogger } from '@wllama/wllama';
import wasmUrl from '@wllama/wllama/esm/wasm/wllama.wasm?url';
import type { SysLog } from '../syslog';
import type { AiEngine } from './engine';

/** How many tokens the model keeps in view: the question, the conversation before it and the answer. */
const CONTEXT = 4096;

/**
 * The engine of the browser: llama.cpp compiled to WebAssembly (wllama), which runs the
 * model in a worker of its own, so the desktop never waits for it. This module is the one
 * place that knows wllama, and it is loaded only when the language model is first needed.
 *
 * Model files are downloaded from their URL and kept in the browser's origin private file
 * system (OPFS) by wllama's cache, which also resumes a download that was cut short.
 */
export function createWllamaEngine(log?: SysLog): AiEngine {
  const quiet = () => {};
  const logger: WllamaLogger = {
    debug: quiet,
    log: quiet,
    warn: (...args: unknown[]) => log?.debug('ai', `wllama: ${args.map(String).join(' ')}`),
    error: (...args: unknown[]) => log?.warn('ai', `wllama: ${args.map(String).join(' ')}`),
  };
  // The wasm goes through Vite, so it is found below the site's base path too.
  const wllama = new Wllama({ default: wasmUrl }, { logger, suppressNativeLog: true, allowOffline: true });
  // Its fallback for browsers without JSPI or relaxed SIMD would load code from a CDN; we
  // load no code from anywhere but our own site.
  wllama.setCompat(null);
  const cache = wllama.cacheManager;

  const isCached = async (url: string) => {
    const name = await cache.getNameFromURL(url);
    const metadata = await cache.getMetadata(name);
    const size = await cache.getSize(name);
    return metadata !== null && size > 0 && size === metadata.originalSize;
  };

  return {
    isCached,
    download: (url, onProgress, signal) =>
      cache.download(url, { progressCallback: ({ loaded, total }) => onProgress(loaded, total), signal }),
    remove: (url) => cache.delete(url),
    async load(url) {
      if (wllama.isModelLoaded()) await wllama.exit();
      const blob = await cache.open(url);
      if (!blob) throw new Error('The model file is missing');
      // Single-threaded unless the page is cross-origin isolated, which GitHub Pages cannot be.
      await wllama.loadModel([blob], { n_ctx: CONTEXT });
    },
    async unload() {
      if (wllama.isModelLoaded()) await wllama.exit();
    },
    async chat(messages, { maxTokens, temperature, grammar }, onText, signal) {
      await wllama.createChatCompletion({
        // Not in wllama's types, but handed on to llama.cpp, which takes a GBNF grammar.
        ...(grammar === undefined ? {} : ({ grammar } as object)),
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: true,
        abortSignal: signal,
        onData: (chunk) => {
          const text = chunk.choices[0]?.delta.content;
          if (text) onText(text);
        },
      });
    },
  };
}
