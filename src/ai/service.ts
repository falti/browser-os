import type { StorageBackend } from '../storage/backend';
import type { SysLog } from '../syslog';
import type { AiEngine, ChatMessage } from './engine';
import { findModel, megabytes, MODELS, type AiModel } from './models';

export type AiErrorCode = 'no-model' | 'busy' | 'bad-request' | 'stopped' | 'ai-failed';

/** Why the language model did not answer, with a code a program can test. */
export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/** Where a model stands on this computer. */
export type ModelState =
  | { kind: 'absent' }
  | { kind: 'downloading'; loaded: number; total: number }
  | { kind: 'installed' };

export interface AiRequest {
  /** The conversation so far, the question last. A system message may come first. */
  messages: ChatMessage[];
  /** The most tokens of the answer; 256 when not given. */
  maxTokens?: number;
  /** 0 to 2; 0.7 when not given. */
  temperature?: number;
  /** A grammar in llama.cpp's GBNF that the answer must follow, as `do` uses to get command lines only. */
  grammar?: string;
}

export interface AiOutput {
  /** A piece of the answer, as it comes. */
  onText(text: string): void;
  /** Something to tell the user meanwhile, such as that the model is being loaded. */
  onNotice?(text: string): void;
}

export interface Answer {
  /** Fulfilled when the answer is complete; rejects with an AiError. */
  done: Promise<void>;
  /** Ends the answer early; `done` then rejects with the code "stopped". */
  stop(reason?: string): void;
}

/** The limits on what may be asked, so that a program cannot make the model work for ever. */
export const AI_LIMITS = Object.freeze({
  /** Characters of a grammar. */
  grammar: 8000,
  /** Messages in one request. */
  messages: 64,
  /** Characters of one request; older turns of a long conversation are left out first. */
  chars: 8000,
  maxTokens: 1024,
});

const NO_MODEL =
  'No language model is installed. Install one with AI Models... in the Workbench menu.';

/** What is kept under `bos:ai`: the models installed and the one in use. */
interface Settings {
  installed: string[];
  active: string | null;
}

const KEY = 'bos:ai';

/** The models a machine's `bos:ai` setting says are installed; nothing for anything unreadable. */
export function installedModels(setting: string | null | undefined): string[] {
  try {
    const data = JSON.parse(setting ?? 'null') as Partial<Settings> | null;
    return Array.isArray(data?.installed) ? data.installed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Checks a request from outside (the Shell, a window, a program in its sandbox) and returns
 * a fresh copy: known fields only, bounded. A conversation over the limit in characters
 * loses its oldest turns (never the system message or the question).
 */
export function checkRequest(value: unknown): CheckedRequest {
  if (typeof value !== 'object' || value === null) throw new AiError('bad-request', 'The request must be an object');
  const { messages, maxTokens = 256, temperature = 0.7, grammar } = value as Record<string, unknown>;
  if (grammar !== undefined && (typeof grammar !== 'string' || grammar.length > AI_LIMITS.grammar)) {
    throw new AiError('bad-request', `grammar must be a string of at most ${AI_LIMITS.grammar} characters`);
  }
  if (!Array.isArray(messages) || messages.length === 0) throw new AiError('bad-request', 'messages must be a list that is not empty');
  if (messages.length > AI_LIMITS.messages) throw new AiError('bad-request', `At most ${AI_LIMITS.messages} messages`);
  const checked = messages.map((m: unknown, i): ChatMessage => {
    const { role, content } = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') throw new AiError('bad-request', `Message ${i + 1}: role must be system, user or assistant`);
    if (typeof content !== 'string') throw new AiError('bad-request', `Message ${i + 1}: content must be a string`);
    return { role, content };
  });
  if (checked[checked.length - 1]!.role !== 'user') throw new AiError('bad-request', 'The last message must be the question (role user)');
  if (!Number.isInteger(maxTokens) || (maxTokens as number) < 1 || (maxTokens as number) > AI_LIMITS.maxTokens) {
    throw new AiError('bad-request', `maxTokens must be a whole number from 1 to ${AI_LIMITS.maxTokens}`);
  }
  if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2)) throw new AiError('bad-request', 'temperature must be a number from 0 to 2');

  const system = checked[0]!.role === 'system' ? [checked.shift()!] : [];
  const question = checked.pop()!;
  const size = (list: ChatMessage[]) => list.reduce((sum, m) => sum + m.content.length, 0);
  if (size([...system, question]) > AI_LIMITS.chars) throw new AiError('bad-request', `The question is too long (at most ${AI_LIMITS.chars} characters)`);
  while (checked.length > 0 && size([...system, ...checked, question]) > AI_LIMITS.chars) checked.shift();
  const request: CheckedRequest = { messages: [...system, ...checked, question], maxTokens: maxTokens as number, temperature };
  if (grammar !== undefined) request.grammar = grammar;
  return request;
}

/** A request as `checkRequest` hands it on: every field but the grammar filled in. */
export type CheckedRequest = Required<Omit<AiRequest, 'grammar'>> & { grammar?: string };

export interface AiOptions {
  log?: SysLog;
  /** After how long without a word a "Loading..." notice is given, in milliseconds. */
  patience?: number;
}

/**
 * The language model as a system service. Models are downloaded on request (never at
 * start), kept by the engine, and remembered under `bos:ai`; the engine itself is loaded the
 * first time it is needed. One answer is given at a time.
 *
 * DOM-free: the engine comes from `loadEngine`, so the tests give it a fake.
 */
export class Ai {
  private engine: Promise<AiEngine> | null = null;
  private readonly downloads = new Map<string, { loaded: number; total: number; abort: AbortController }>();
  private readonly listeners = new Set<() => void>();
  private loaded: string | null = null;
  private busy = false;
  private readonly log: SysLog | undefined;
  private readonly patience: number;

  constructor(
    private readonly store: StorageBackend,
    private readonly loadEngine: () => Promise<AiEngine>,
    options: AiOptions = {},
  ) {
    this.log = options.log;
    this.patience = options.patience ?? 500;
  }

  readonly models = MODELS;

  private settings(): Settings {
    try {
      const data = JSON.parse(this.store.get(KEY) ?? 'null') as Partial<Settings> | null;
      const installed = Array.isArray(data?.installed) ? data.installed.filter((id): id is string => typeof id === 'string' && !!findModel(id)) : [];
      const active = typeof data?.active === 'string' && installed.includes(data.active) ? data.active : null;
      return { installed, active };
    } catch {
      return { installed: [], active: null };
    }
  }

  private save(settings: Settings): void {
    this.store.set(KEY, JSON.stringify(settings));
    this.changed();
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Calls `listener` whenever a model's state or the model in use changes. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private getEngine(): Promise<AiEngine> {
    if (!this.engine) {
      this.engine = this.loadEngine();
      // A failed load may be tried again later.
      this.engine.catch(() => {
        this.engine = null;
      });
    }
    return this.engine;
  }

  state(id: string): ModelState {
    const download = this.downloads.get(id);
    if (download) return { kind: 'downloading', loaded: download.loaded, total: download.total };
    return this.settings().installed.includes(id) ? { kind: 'installed' } : { kind: 'absent' };
  }

  /** The model that answers, or null when none is installed. */
  active(): AiModel | null {
    const { installed, active } = this.settings();
    return findModel(active ?? installed[0] ?? '') ?? null;
  }

  /** True while an answer is being given. */
  get answering(): boolean {
    return this.busy;
  }

  /**
   * Asks the engine which models are really there, and forgets those that are not (a
   * download that was cut short, storage the browser cleared). Loads the engine.
   */
  async refresh(): Promise<void> {
    const engine = await this.getEngine();
    const present: string[] = [];
    for (const model of MODELS) if (!this.downloads.has(model.id) && (await engine.isCached(model.url))) present.push(model.id);
    const settings = this.settings();
    const installed = present;
    if (installed.join() !== settings.installed.join()) {
      const active = settings.active && installed.includes(settings.active) ? settings.active : null;
      this.save({ installed, active });
    }
  }

  /** Downloads a model; the first one installed is the one in use. Rejects when it fails or is cancelled. */
  async install(id: string): Promise<void> {
    const model = findModel(id);
    if (!model) throw new AiError('bad-request', `${id}: No such model`);
    if (this.downloads.has(model.id) || this.state(model.id).kind === 'installed') return;
    const abort = new AbortController();
    const download = { loaded: 0, total: model.bytes, abort };
    this.downloads.set(model.id, download);
    this.changed();
    this.log?.info('ai', `Downloading ${model.name} (${megabytes(model.bytes)}) from ${new URL(model.url).host}`);
    try {
      const engine = await this.getEngine();
      await engine.download(
        model.url,
        (loaded, total) => {
          download.loaded = loaded;
          if (total > 0) download.total = total;
          this.changed();
        },
        abort.signal,
      );
    } catch (e) {
      this.downloads.delete(model.id);
      this.changed();
      if (abort.signal.aborted) {
        this.log?.info('ai', `Download of ${model.name} cancelled`);
        // What came so far is not kept: it would take room and could not be used.
        await this.getEngine().then((engine) => engine.remove(model.url)).catch(() => {});
        throw new AiError('stopped', 'Cancelled');
      }
      const message = e instanceof Error ? e.message : String(e);
      this.log?.warn('ai', `Download of ${model.name} failed: ${message}`);
      throw new AiError('ai-failed', `The download failed: ${message}`);
    }
    this.downloads.delete(model.id);
    const settings = this.settings();
    this.save({ installed: [...settings.installed.filter((i) => i !== model.id), model.id], active: settings.active ?? model.id });
    this.log?.info('ai', `${model.name} installed`);
  }

  /** Stops a download under way. */
  cancel(id: string): void {
    this.downloads.get(id)?.abort.abort();
  }

  /** Makes an installed model the one that answers. */
  use(id: string): void {
    const settings = this.settings();
    if (!settings.installed.includes(id)) throw new AiError('no-model', `${id}: Not installed`);
    this.save({ ...settings, active: id });
    this.log?.info('ai', `${findModel(id)!.name} answers from now on`);
  }

  /** Removes a model's file. The engine is loaded for it, if it was not. */
  async remove(id: string): Promise<void> {
    const model = findModel(id);
    if (!model) return;
    this.cancel(model.id);
    const engine = await this.getEngine();
    if (this.loaded === model.id) {
      this.loaded = null;
      await engine.unload();
    }
    await engine.remove(model.url);
    const settings = this.settings();
    const installed = settings.installed.filter((i) => i !== model.id);
    this.save({ installed, active: settings.active === model.id ? (installed[0] ?? null) : settings.active });
    this.log?.info('ai', `${model.name} removed`);
  }

  /** True when a model is installed or being downloaded: then a factory reset has files to remove. */
  get hasFiles(): boolean {
    return this.downloads.size > 0 || this.settings().installed.length > 0;
  }

  /**
   * Removes the files of every model, for a factory reset, except those in `keep`: the files
   * are the browser's, shared by all its machines, and another machine may still use them
   * (`*` keeps them all).
   * Never rejects.
   */
  async removeAll(keep: ReadonlySet<string> = new Set()): Promise<void> {
    for (const { abort } of this.downloads.values()) abort.abort();
    try {
      const engine = await this.getEngine();
      await engine.unload();
      for (const model of MODELS) if (!keep.has(model.id) && !keep.has('*')) await engine.remove(model.url);
    } catch (e) {
      this.log?.warn('ai', `Could not remove the models: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * The language model for one program: an answer comes back whole, and `dispose()`, when
   * the program ends, stops the answer it was waiting for.
   */
  client(): { ask(request: AiRequest): Promise<string>; dispose(): void } {
    const answers = new Set<Answer>();
    let disposed = false;
    return {
      ask: (request) => {
        if (disposed) return Promise.reject(new AiError('stopped', 'The program has ended'));
        let text = '';
        let answer: Answer;
        try {
          answer = this.ask(request, { onText: (piece) => (text += piece) });
        } catch (e) {
          return Promise.reject(e);
        }
        answers.add(answer);
        return answer.done.then(() => text).finally(() => answers.delete(answer));
      },
      dispose: () => {
        disposed = true;
        for (const answer of answers) answer.stop('The program has ended');
      },
    };
  }

  /**
   * Starts an answer and returns at once. Throws an AiError at once when no model is
   * installed, another answer is under way or the request is not acceptable.
   */
  ask(request: AiRequest, out: AiOutput): Answer {
    const model = this.active();
    if (!model) throw new AiError('no-model', NO_MODEL);
    if (this.busy) throw new AiError('busy', 'The language model is busy with another answer');
    const { messages, maxTokens, temperature, grammar } = checkRequest(request);
    this.busy = true;
    const abort = new AbortController();
    let stopReason = 'Stopped';
    let spoken = false;
    const question = messages[messages.length - 1]!.content;
    this.log?.info('ai', `${model.name} asked: ${question.length > 60 ? `${question.slice(0, 60)}...` : question}`);
    const started = Date.now();
    let length = 0;

    const run = async () => {
      const notice = setTimeout(() => {
        if (!spoken && this.loaded !== model.id) out.onNotice?.(`Loading ${model.name}...`);
      }, this.patience);
      try {
        const engine = await this.getEngine();
        if (abort.signal.aborted) throw new AiError('stopped', stopReason);
        if (this.loaded !== model.id) {
          if (!(await engine.isCached(model.url))) {
            const settings = this.settings();
            this.save({ installed: settings.installed.filter((i) => i !== model.id), active: null });
            throw new AiError('no-model', `${model.name} is not on this computer any more. ${NO_MODEL}`);
          }
          this.loaded = null;
          await engine.load(model.url);
          this.loaded = model.id;
          this.log?.info('ai', `${model.name} loaded in ${Date.now() - started} ms`);
        }
        if (abort.signal.aborted) throw new AiError('stopped', stopReason);
        await engine.chat(
          messages,
          grammar === undefined ? { maxTokens, temperature } : { maxTokens, temperature, grammar },
          (text) => {
            if (abort.signal.aborted || text === '') return;
            spoken = true;
            length += text.length;
            out.onText(text);
          },
          abort.signal,
        );
        if (abort.signal.aborted) throw new AiError('stopped', stopReason);
        this.log?.debug('ai', `Answered with ${length} characters in ${Date.now() - started} ms`);
      } catch (e) {
        if (abort.signal.aborted) throw new AiError('stopped', stopReason);
        if (e instanceof AiError) throw e;
        const message = e instanceof Error ? e.message : String(e);
        this.log?.warn('ai', `${model.name} failed: ${message}`);
        throw new AiError('ai-failed', `The language model failed: ${message}`);
      } finally {
        clearTimeout(notice);
        this.busy = false;
      }
    };

    const done = run();
    done.catch(() => {}); // the caller has it; an unwatched failure is not an uncaught error
    return {
      done,
      stop: (reason = 'Stopped') => {
        if (abort.signal.aborted) return;
        stopReason = reason;
        abort.abort();
      },
    };
  }
}
