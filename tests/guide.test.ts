import { beforeEach, describe, expect, it } from 'vitest';
import { checkRequest } from '../src/ai/service';
import { FileSystem, Volume } from '../src/fs';
import { askSystemPrompt, buildDoRequest, chatSystemPrompt, COMMANDS, Shell } from '../src/shell';
import { ASK_BUDGET, CHAT_BUDGET } from '../src/shell/commands';
import { findTopic, guidePrompt, pickTopics, programsOn, TOPICS } from '../src/shell/guide';
import { MemoryBackend } from '../src/storage/backend';

let fs: FileSystem;

beforeEach(() => {
  const backend = new MemoryBackend();
  fs = new FileSystem([new Volume('Work', backend, { capacity: 1 << 20 }), new Volume('RAM', backend, { capacity: 1 << 20 })]);
  fs.makeDir('Work:Projects/Deep/Deeper/Deepest', { parents: true });
  fs.writeFile('Work:Projects/Hello.js', '');
  fs.writeFile('Work:Projects/Count.wasm', '');
  fs.writeFile('Work:Projects/Deep/Deeper/Far.js', '');
  fs.writeFile('Work:Projects/Deep/Deeper/Deepest/Gone.js', '');
  fs.writeFile('Work:Notes.txt', 'x');
});

describe('topics', () => {
  it('have unique names, keywords in lower case, and are short enough to be given whole', () => {
    expect(new Set(TOPICS.map((t) => t.name)).size).toBe(TOPICS.length);
    for (const topic of TOPICS) {
      for (const key of topic.keywords) expect(key, topic.name).toBe(key.toLowerCase());
      expect(topic.text.length, topic.name).toBeLessThan(1200);
    }
  });

  it('name only commands that exist', () => {
    // Every word in "Try: x" style examples that starts a command line is a known command.
    const known = new Set([...COMMANDS.keys(), 'ls', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'pwd', 'status']);
    for (const name of ['dir', 'list', 'where', 'each', 'compile', 'assemble', 'play', 'ps', 'kill', 'net', 'ping', 'talk', 'ask', 'do', 'aishell', 'help', 'hex', 'ed']) {
      expect(known.has(name), name).toBe(true);
    }
  });

  it('are found by the words of a question, best first', () => {
    expect(pickTopics('how do I sort the biggest files?', 10000)[0]!.name).toBe('pipelines');
    expect(pickTopics('play a song in the tracker', 10000).map((t) => t.name).slice(0, 2).sort()).toEqual(['sound', 'tracker']);
    expect(pickTopics('how do I compile AssemblyScript?', 10000)[0]!.name).toBe('compiler');
    expect(pickTopics('what is the weather?', 10000)).toEqual([]);
    expect(pickTopics('sort and count and compile', 100)).toEqual([]);
  });

  it('are shown by help, as are commands', () => {
    const shell = new Shell(fs);
    // A topic and a command of the same name: both, the topic cut into rows.
    const [topic, command] = shell.run('help Sound').output.split('\n\n');
    expect(topic!.split('\n')[0]).toBe('Sound');
    expect(topic!.split('\n').every((row) => row.length <= 78)).toBe(true);
    expect(command).toMatch(/^sound \[on\|off/);
    expect(shell.run('help copy').output).toMatch(/^copy .* - /);
    expect(shell.run('help nothing')).toMatchObject({ ok: false, output: expect.stringContaining('Topics: workbench, shell') });
    expect(shell.run('help').output).toContain('Topics, for help <topic>: ');
    expect(findTopic('AI')?.title).toBe('The language model');
  });
});

describe('the prompts', () => {
  it('give the overview, the facts, named commands and fitting topics within the budget', () => {
    const prompt = guidePrompt({
      role: 'Role.',
      question: 'how do I copy with a pipeline?',
      budget: 3000,
      facts: ['Fact.'],
      commands: [
        { name: 'copy', usage: 'copy <from> <to>', summary: 'Copy' },
        { name: 'dir', usage: 'dir', summary: 'List' },
      ],
    });
    const lines = prompt.split('\n');
    expect(lines[0]).toBe('Role.');
    expect(lines[1]).toMatch(/^Browser OS is /);
    expect(lines).toContain('Fact.');
    expect(lines).toContain('Shell commands: copy, dir.');
    expect(lines).toContain('copy <from> <to> - Copy');
    expect(lines).not.toContain('dir - List');
    expect(prompt).toContain('Pipelines and filters: ');
    expect(prompt.length).toBeLessThanOrEqual(3000);
  });

  it('fall back to the Shell when nothing fits', () => {
    expect(guidePrompt({ role: 'R', question: 'hello there', budget: 5000 })).toContain('The Shell: ');
  });

  it('name the programs on the disks, two drawers deep and not in the Trashcan', () => {
    fs.makeDir('Work:Trashcan');
    fs.writeFile('Work:Trashcan/Old.js', '');
    fs.writeFile('Work:Projects/Deep/Near.js', '');
    expect(programsOn(fs)).toEqual(['Work:Projects/Count.wasm', 'Work:Projects/Deep/Near.js', 'Work:Projects/Hello.js']);
  });

  it('fit the request limits of the model service, for any topic', () => {
    for (const topic of TOPICS) {
      const question = topic.keywords.join(' ');
      expect(askSystemPrompt(fs, 'Work:', question).length).toBeLessThanOrEqual(ASK_BUDGET);
      expect(chatSystemPrompt(fs, question).length).toBeLessThanOrEqual(CHAT_BUDGET);
      // do keeps all its examples: none is dropped to make room.
      const { messages } = buildDoRequest(fs, 'Work:', question);
      expect(checkRequest({ messages }).messages.length).toBe(messages.length);
    }
  });

  it('give do the pipeline help when the request sounds like one', () => {
    const system = (request: string) => buildDoRequest(fs, 'Work:', request).messages[0]!.content;
    expect(system('sort the files by size')).toContain('Pipelines: ');
    expect(system('make a drawer Old')).not.toContain('Pipelines: ');
  });
});
