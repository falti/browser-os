import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { Ai, AI_LIMITS, AiError, checkRequest, installedModels, MODELS, type AiEngine, type ChatMessage, type GenerateOptions } from '../src/ai';
import { FileSystem, Volume } from '../src/fs';
import { createSyscalls, startProcess, SYSCALL_NAMES, type ProcessEnv, type SandboxFactory } from '../src/process';
import { askSystemPrompt, Shell } from '../src/shell';
import { ASK_BUDGET } from '../src/shell/commands';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';

/** An engine that keeps files in a set and answers by echoing the question, word by word. */
class FakeEngine implements AiEngine {
  readonly files = new Set<string>();
  loaded: string | null = null;
  loads = 0;
  /** Downloads wait for this to be called; null finishes them at once. */
  release: (() => void) | null = null;
  holdDownloads = false;
  /** Answers wait between words while this is set. */
  slow = false;
  failChat: string | null = null;
  readonly calls: string[] = [];
  lastMessages: ChatMessage[] = [];

  async isCached(url: string) {
    return this.files.has(url);
  }
  async download(url: string, onProgress: (loaded: number, total: number) => void, signal: AbortSignal) {
    onProgress(50, 100);
    if (this.holdDownloads) {
      await new Promise<void>((resolve, reject) => {
        this.release = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    onProgress(100, 100);
    this.files.add(url);
  }
  async remove(url: string) {
    this.calls.push(`remove ${url}`);
    this.files.delete(url);
  }
  async load(url: string) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    this.loads++;
    this.loaded = url;
  }
  async unload() {
    this.calls.push('unload');
    this.loaded = null;
  }
  async chat(messages: ChatMessage[], options: { maxTokens: number }, onText: (text: string) => void, signal: AbortSignal) {
    this.lastMessages = messages;
    if (this.failChat) throw new Error(this.failChat);
    const words = `You said: ${messages[messages.length - 1]!.content}`.split(' ').slice(0, options.maxTokens);
    for (const [i, word] of words.entries()) {
      if (signal.aborted) throw new Error('aborted');
      if (this.slow) await new Promise((resolve) => setTimeout(resolve, 5));
      onText(i === 0 ? word : ` ${word}`);
    }
  }
}

let store: MemoryBackend;
let engine: FakeEngine;
let ai: Ai;
let log: SysLog;
const [small, , , big] = MODELS;
const question = (content: string) => ({ messages: [{ role: 'user' as const, content }] });

/** Asks and collects the whole answer and the notices. */
async function answer(content: string) {
  let text = '';
  const notices: string[] = [];
  await ai.ask(question(content), { onText: (piece) => (text += piece), onNotice: (n) => notices.push(n) }).done;
  return { text, notices };
}

beforeEach(() => {
  store = new MemoryBackend();
  engine = new FakeEngine();
  log = new SysLog();
  ai = new Ai(store, async () => engine, { log, patience: 0 });
});

describe('the language model service', () => {
  it('offers models with what they are and cost, and has none installed at first', () => {
    expect(MODELS.length).toBeGreaterThan(2);
    for (const model of MODELS) {
      expect(model.url).toMatch(/^https:\/\/huggingface\.co\/.+\.gguf$/);
      expect(model.bytes).toBeGreaterThan(1_000_000);
      expect(ai.state(model.id)).toEqual({ kind: 'absent' });
    }
    expect(ai.active()).toBeNull();
  });

  it('refuses a question at once when no model is installed', () => {
    expect(() => ai.ask(question('hi'), { onText: () => {} })).toThrow(/No language model is installed/);
  });

  it('installs a model with progress, makes the first one the one in use, and remembers it under bos:ai', async () => {
    engine.holdDownloads = true;
    const seen: string[] = [];
    ai.subscribe(() => seen.push(ai.state(small!.id).kind));
    const done = ai.install(small!.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ai.state(small!.id)).toEqual({ kind: 'downloading', loaded: 50, total: 100 });
    engine.holdDownloads = false;
    engine.release!();
    await done;
    expect(ai.state(small!.id)).toEqual({ kind: 'installed' });
    expect(ai.active()?.id).toBe(small!.id);
    expect(seen).toContain('downloading');
    expect(JSON.parse(store.get('bos:ai')!)).toEqual({ installed: [small!.id], active: small!.id });

    await ai.install(big!.id);
    expect(ai.active()?.id).toBe(small!.id);
    ai.use(big!.id);
    expect(ai.active()?.id).toBe(big!.id);
    // Another service on the same store (another tab) sees the same.
    expect(new Ai(store, async () => engine).active()?.id).toBe(big!.id);
  });

  it('cancels a download and removes what came so far', async () => {
    engine.holdDownloads = true;
    const done = ai.install(small!.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    ai.cancel(small!.id);
    await expect(done).rejects.toMatchObject({ code: 'stopped' });
    expect(ai.state(small!.id)).toEqual({ kind: 'absent' });
    expect(engine.calls).toContain(`remove ${small!.url}`);
  });

  it('answers as the text comes, loading the model once and saying so', async () => {
    await ai.install(small!.id);
    const first = await answer('hello there');
    expect(first.text).toBe('You said: hello there');
    expect(first.notices).toEqual([`Loading ${small!.name}...`]);
    const second = await answer('again');
    expect(second.notices).toEqual([]);
    expect(engine.loads).toBe(1);
    expect(log.entries().some((e) => e.source === 'ai' && /asked: hello there/.test(e.message))).toBe(true);
  });

  it('gives one answer at a time, and can be stopped', async () => {
    await ai.install(small!.id);
    engine.slow = true;
    let text = '';
    const running = ai.ask(question('one two three four five six'), { onText: (t) => (text += t) });
    expect(ai.answering).toBe(true);
    expect(() => ai.ask(question('x'), { onText: () => {} })).toThrow(AiError);
    await new Promise((resolve) => setTimeout(resolve, 12));
    running.stop('Enough');
    await expect(running.done).rejects.toMatchObject({ code: 'stopped', message: 'Enough' });
    expect(text.length).toBeLessThan('You said: one two three four five six'.length);
    expect(ai.answering).toBe(false);
  });

  it('hands a grammar on to the engine, and checks it', async () => {
    await ai.install(small!.id);
    let seen: string | undefined;
    engine.chat = async (_messages, options: GenerateOptions, onText) => {
      seen = options.grammar;
      onText('dir');
    };
    await ai.ask({ ...question('hi'), grammar: 'root ::= "dir"' }, { onText: () => {} }).done;
    expect(seen).toBe('root ::= "dir"');
    expect(() => checkRequest({ ...question('hi'), grammar: 5 })).toThrow(AiError);
    expect(() => checkRequest({ ...question('hi'), grammar: 'x'.repeat(AI_LIMITS.grammar + 1) })).toThrow(AiError);
    expect(checkRequest(question('hi'))).not.toHaveProperty('grammar');
  });

    it('reports an engine that fails', async () => {
    await ai.install(small!.id);
    engine.failChat = 'out of memory';
    await expect(answer('hi')).rejects.toMatchObject({ code: 'ai-failed', message: 'The language model failed: out of memory' });
  });

  it('forgets a model whose file is gone, on refresh and when asked', async () => {
    await ai.install(small!.id);
    await ai.install(big!.id);
    engine.files.delete(small!.url);
    await ai.refresh();
    expect(ai.state(small!.id)).toEqual({ kind: 'absent' });
    expect(ai.active()?.id).toBe(big!.id);
    engine.files.delete(big!.url);
    await expect(answer('hi')).rejects.toMatchObject({ code: 'no-model' });
    expect(ai.active()).toBeNull();
  });

  it('removes a model, unloading it first, and another installed one takes over', async () => {
    await ai.install(small!.id);
    await ai.install(big!.id);
    await answer('hi');
    await ai.remove(small!.id);
    expect(engine.calls).toEqual(['unload', `remove ${small!.url}`]);
    expect(ai.active()?.id).toBe(big!.id);
    await ai.removeAll();
    expect(engine.files.size).toBe(0);
  });

  it('keeps on a factory reset the models another machine has installed', async () => {
    await ai.install(small!.id);
    await ai.install(big!.id);
    await ai.removeAll(new Set([big!.id]));
    expect([...engine.files.keys()]).toEqual([big!.url]);
  });

  it('reads which models a machine has installed', () => {
    expect(installedModels(JSON.stringify({ installed: ['a', 3, 'b'], active: 'a' }))).toEqual(['a', 'b']);
    expect(installedModels('not json')).toEqual([]);
    expect(installedModels(null)).toEqual([]);
  });

  it('gives a program the whole answer, and stops it when the program ends', async () => {
    await ai.install(small!.id);
    const client = ai.client();
    expect(await client.ask(question('hi'))).toBe('You said: hi');
    engine.slow = true;
    const pending = client.ask(question('a b c d e f g h'));
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'stopped' });
    await expect(client.ask(question('more'))).rejects.toMatchObject({ code: 'stopped' });
  });
});

describe('a request', () => {
  it('is checked and copied, with defaults', () => {
    const request = { messages: [{ role: 'user', content: 'hi', extra: 1 }] };
    expect(checkRequest(request)).toEqual({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 256, temperature: 0.7 });
  });

  it('is refused when it is not a conversation that ends in a question', () => {
    for (const bad of [
      null,
      'hi',
      { messages: [] },
      { messages: [{ role: 'robot', content: 'hi' }] },
      { messages: [{ role: 'user', content: 5 }] },
      { messages: [{ role: 'assistant', content: 'hi' }] },
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: AI_LIMITS.maxTokens + 1 },
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 1.5 },
      { messages: [{ role: 'user', content: 'hi' }], temperature: 3 },
      { messages: Array.from({ length: AI_LIMITS.messages + 1 }, () => ({ role: 'user', content: 'hi' })) },
      { messages: [{ role: 'user', content: 'x'.repeat(AI_LIMITS.chars + 1) }] },
    ]) {
      expect(() => checkRequest(bad), JSON.stringify(bad)?.slice(0, 80)).toThrow(AiError);
    }
  });

  it('loses the oldest turns of a long conversation, never the system message or the question', () => {
    const long = 'x'.repeat(AI_LIMITS.chars / 4);
    const messages = [
      { role: 'system', content: 'Be brief.' },
      ...Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i}${long}` })),
      { role: 'user', content: 'last' },
    ];
    const kept = checkRequest({ messages }).messages;
    expect(kept[0]).toEqual({ role: 'system', content: 'Be brief.' });
    expect(kept[kept.length - 1]).toEqual({ role: 'user', content: 'last' });
    expect(kept.length).toBeLessThan(messages.length);
    expect(kept[1]!.content.startsWith('3') || kept[1]!.content.startsWith('4') || kept[1]!.content.startsWith('5')).toBe(true);
  });
});

describe('the Shell', () => {
  let fs: FileSystem;
  beforeEach(() => {
    fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  });

  it('asks through its host and waits for the answer like a program', () => {
    const asked: ChatMessage[][] = [];
    const shell: Shell = new Shell(fs, { cwd: 'RAM:', host: { ask: (messages) => asked.push(messages) } });
    expect(shell.run('ask how do I list files?')).toMatchObject({ ok: true });
    expect(asked[0]![0]!.role).toBe('system');
    expect(asked[0]![1]).toEqual({ role: 'user', content: 'how do I list files?' });
    expect(shell.run('ask more').output).toMatch(/already running/);
    expect(shell.resume()).toMatchObject({ ok: true });
  });

  it('tells the model the commands, where it is, and the guide topics that fit', () => {
    const prompt = askSystemPrompt(fs, 'Work:Projects', 'how do I sort files with where and sort?');
    expect(prompt).toContain('The current directory is Work:Projects.');
    expect(prompt).toContain('Shell commands: ');
    expect(prompt).toContain('sort [-r] [<field> | { expression }] [...] - ');
    expect(prompt).toContain('Pipelines and filters: ');
    expect(prompt).not.toContain('The tracker: ');
    expect(prompt.length).toBeLessThanOrEqual(ASK_BUDGET);
  });

  it('refuses ask and ai without a language model, and ask without a question', () => {
    const shell = new Shell(fs);
    expect(shell.run('ask hi').output).toBe('ask: No language model in this system');
    expect(shell.run('ai').output).toBe('ai: No language model in this system');
    expect(new Shell(fs, { host: { ask: () => {} } }).run('ask').output).toBe('Usage: ask <question>');
  });

  it('lists the models with their state', () => {
    const shell = new Shell(fs, {
      host: {
        ai: {
          list: () => [
            { id: 'tiny', name: 'Tiny', size: '10 MB', licence: 'MIT', state: 'installed', active: true },
            { id: 'big', name: 'Big', size: '900 MB', licence: 'MIT', state: 'not installed', active: false },
          ],
        },
      },
    });
    const lines = shell.run('ai').output.split('\n');
    expect(lines[0]).toMatch(/^\* tiny .*10 MB .*installed .*Tiny, MIT$/);
    expect(lines[1]).toMatch(/^ {2}big .*not installed/);
  });
});

/** Runs the worker code in a bare Node context, standing in for the worker. */
const nodeSandbox: SandboxFactory = (code, onMessage) => {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  let dead = false;
  const self = {
    postMessage: (m: unknown) => queueMicrotask(() => dead || onMessage(structuredClone(m))),
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => listeners.push(listener),
  };
  vm.runInNewContext(code, { self, performance, setTimeout, clearTimeout }, { filename: 'blob:test' });
  return {
    post: (m) => queueMicrotask(() => dead || listeners.forEach((l) => l({ data: structuredClone(m) }))),
    kill: () => (dead = true),
  };
};

describe('a program', () => {
  let env: ProcessEnv;
  let printed: string[];
  beforeEach(async () => {
    printed = [];
    const fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    env = { fs, cwd: 'RAM:', print: (t) => printed.push(t), input: async () => '', system: () => ({ output: '', ok: true }) };
  });
  const run = (source: string) =>
    new Promise<string | undefined>((resolve) => startProcess({ name: 'test', source, args: [], env, sandbox: nodeSandbox, onExit: resolve }));

  it('has the system call ai.ask, checked, and refused without a language model', async () => {
    expect(SYSCALL_NAMES).toContain('ai.ask');
    expect(() => createSyscalls(env)('ai.ask', [question('hi')])).toThrow(/No language model/);
    const call = createSyscalls({ ...env, ai: { ask: async (r) => `${r.messages.length} ${r.maxTokens}` } });
    await expect(call('ai.ask', [question('hi')])).resolves.toBe('1 256');
    expect(() => call('ai.ask', [{ messages: 'hi' }])).toThrow(AiError);
  });

  it('asks with ai.ask and gets text back, or an error with a code', async () => {
    await ai.install(small!.id);
    const client = ai.client();
    env.ai = client;
    const error = await run(
      `print(await ai.ask('hi there'));
       print(await ai.ask([{ role: 'user', content: 'a b c' }], { system: 'Be brief.', maxTokens: 3 }));
       try { await ai.ask('x', { maxTokens: 0 }); } catch (e) { print(e.code); }`,
    );
    expect(error).toBeUndefined();
    expect(printed).toEqual(['You said: hi there', 'You said: a', 'bad-request']);
    expect(engine.lastMessages[0]).toEqual({ role: 'system', content: 'Be brief.' });
  });
});
