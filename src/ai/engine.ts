/** One turn of a conversation. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  /** The most tokens the answer may have. */
  maxTokens: number;
  temperature: number;
  /** A grammar in llama.cpp's GBNF that the answer must follow; any text when not given. */
  grammar?: string;
}

/**
 * What runs a language model, as the AI service sees it: model files kept by URL, one model
 * loaded at a time. The browser's is `wllama-engine.ts`; the tests use a fake. Every method
 * may reject; `signal` ends a download or an answer early (the promise then rejects).
 */
export interface AiEngine {
  /** True when the file of this URL is downloaded completely. */
  isCached(url: string): Promise<boolean>;
  download(url: string, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<void>;
  /** Forgets the downloaded file; nothing happens when there is none. */
  remove(url: string): Promise<void>;
  /** Loads a downloaded model, in place of the one loaded before. */
  load(url: string): Promise<void>;
  /** Unloads the model, if one is loaded, and frees its memory. */
  unload(): Promise<void>;
  /** Answers a conversation; each piece of text is handed to `onText` as it comes. */
  chat(messages: ChatMessage[], options: GenerateOptions, onText: (text: string) => void, signal: AbortSignal): Promise<void>;
}
