import { describe, expect, it, vi } from 'vitest';
import { createFileSystem } from '../src/boot';
import { checkPacket, createTabsLink, MemoryHub, NetError, Network, ping, talk, type Message, type Packet } from '../src/net';
import { Shell } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Machines on one memory hub. */
function machines(...names: string[]): Network[] {
  const hub = new MemoryHub();
  return names.map((name) => {
    const net = new Network(name);
    net.attach(hub.connect());
    return net;
  });
}

/** Collects what a port hears. */
function inbox(net: Network, port?: number): { socket: ReturnType<Network['open']>; got: Message[] } {
  const got: Message[] = [];
  const socket = port === undefined ? net.open((m) => got.push(m)) : net.listen(port, (m) => got.push(m));
  return { socket, got };
}

const packet: Packet = { v: 1, kind: 'data', from: 'a', fromPort: 50000, to: 'b', port: 7, data: 'hi' };

describe('checkPacket', () => {
  it('hands on a well-formed packet as a fresh object with the known fields only', () => {
    const checked = checkPacket({ ...packet, extra: 'no', __proto__: { evil: true } });
    expect(checked).toEqual(packet);
    expect(Object.keys(checked!)).toEqual(['v', 'kind', 'from', 'fromPort', 'to', 'port', 'data']);
    expect(checkPacket({ ...packet, to: '*' })?.to).toBe('*');
  });

  it('refuses anything else', () => {
    const bad: unknown[] = [
      null,
      'packet',
      [],
      { ...packet, v: 2 },
      { ...packet, kind: 'eval' },
      { ...packet, from: 'Not A Name' },
      { ...packet, from: '*' },
      { ...packet, to: '../x' },
      { ...packet, port: 0 },
      { ...packet, port: 65536 },
      { ...packet, fromPort: 1.5 },
      { ...packet, port: '7' },
      { ...packet, data: 42 },
      { ...packet, data: 'x'.repeat(16 * 1024 + 1) },
    ];
    for (const value of bad) expect(checkPacket(value)).toBeNull();
  });
});

describe('Network', () => {
  it('carries text from a port of one machine to a port of another', async () => {
    const [a, b] = machines('a', 'b');
    const { got } = inbox(b!, 100);
    const { socket } = inbox(a!);
    socket.send('b', 100, 'hello');
    await tick();
    expect(got).toEqual([{ kind: 'data', from: 'a', fromPort: socket.port, to: 'b', data: 'hello' }]);
  });

  it('reaches itself without a link', async () => {
    const net = new Network('alone');
    const { got } = inbox(net, 100);
    inbox(net).socket.send('alone', 100, 'me');
    await tick();
    expect(got.map((m) => m.data)).toEqual(['me']);
  });

  it('sends to every machine, itself included, with *', async () => {
    const [a, b, c] = machines('a', 'b', 'c');
    const heard = [a!, b!, c!].map((net) => inbox(net, 100).got);
    inbox(a!).socket.send('*', 100, 'all');
    await tick();
    expect(heard.map((got) => got.map((m) => `${m.to} ${m.data}`))).toEqual([['* all'], ['* all'], ['* all']]);
  });

  it('answers a packet for a closed port with unreachable, but not one sent to everyone', async () => {
    const [a] = machines('a', 'b');
    const { socket, got } = inbox(a!);
    socket.send('b', 999, 'anyone?');
    socket.send('*', 999, 'anyone at all?');
    await vi.waitFor(() => expect(got).toHaveLength(1));
    await tick(20);
    expect(got).toEqual([{ kind: 'unreachable', from: 'b', fromPort: 999, to: 'a', data: '' }]);
  });

  it('runs the echo service on port 7', async () => {
    const [a] = machines('a', 'b');
    const { socket, got } = inbox(a!);
    socket.send('b', 7, 'ping 1');
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(got).toEqual([{ kind: 'data', from: 'b', fromPort: 7, to: 'a', data: 'ping 1' }]);
  });

  it('ignores packets for others, from itself, and what is not a packet', async () => {
    const hub = new MemoryHub();
    const a = new Network('a');
    a.attach(hub.connect());
    const { got } = inbox(a, 100);
    const raw = hub.connect();
    const send = (value: unknown) => raw.send(value as Packet);
    send({ ...packet, to: 'c', port: 100 });
    send({ ...packet, from: 'a', to: 'a', port: 100 });
    send({ nonsense: true });
    send({ ...packet, from: 'b', to: 'a', port: 100, data: 'real' });
    await tick();
    expect(got.map((m) => m.data)).toEqual(['real']);
  });

  it('keeps a port to one listener and hands out free ports', () => {
    const net = new Network('a');
    net.listen(100, () => {});
    expect(() => net.listen(100, () => {})).toThrow(NetError);
    const one = net.open(() => {});
    const two = net.open(() => {});
    expect(one.port).toBeGreaterThanOrEqual(49152);
    expect(two.port).not.toBe(one.port);
    one.close();
    expect(net.openPorts()).toEqual([7, 100, two.port]);
    expect(() => one.send('a', 100, 'x')).toThrow(/closed/);
  });

  it('refuses bad addresses and text that does not fit in a packet', () => {
    const net = new Network('a');
    const socket = net.open(() => {});
    expect(() => socket.send('No Such', 7, 'x')).toThrow(/No machine can be called/);
    expect(() => socket.send('b', 0, 'x')).toThrow(/No port/);
    expect(() => socket.send('b', 7, 'x'.repeat(16 * 1024 + 1))).toThrow(/At most/);
    expect(() => new Network('Bad Name')).toThrow(NetError);
  });

  it('reports to the system log as net', async () => {
    const log = new SysLog();
    const net = new Network('a', { log });
    net.attach(new MemoryHub().connect());
    net.open(() => {}).send('a', 7, 'x');
    await tick();
    const lines = log.entries().map((e) => `${e.level} ${e.source} ${e.message}`);
    expect(lines[0]).toBe('info net a on the memory link');
    expect(lines.some((l) => l.startsWith('debug net data a:'))).toBe(true);
  });
});

describe('the tabs link', () => {
  it('carries packets between machines over a BroadcastChannel', async () => {
    const channel = `bos-net-test-${Math.random()}`;
    const a = new Network('a');
    const b = new Network('b');
    a.attach(createTabsLink(channel));
    b.attach(createTabsLink(channel));
    const { got } = inbox(b, 100);
    inbox(a).socket.send('b', 100, 'over the channel');
    await tick(20);
    expect(got.map((m) => m.data)).toEqual(['over the channel']);
    a.close();
    b.close();
  });
});

describe('ping', () => {
  it('times the answers of one machine', async () => {
    const [a] = machines('a', 'b');
    const lines: string[] = [];
    const run = ping(a!, 'b', { count: 3, interval: 5, timeout: 300, print: (t) => lines.push(t) });
    expect(await run.done).toBe(true);
    expect(lines.filter((l) => /^Reply from b: seq=\d time=\d+ ms$/.test(l))).toHaveLength(3);
    expect(lines[lines.length - 1]).toBe('b: 3 sent, 3 received, 0% lost');
    expect(a!.openPorts()).toEqual([7]);
  });

  it('fails when nobody answers', async () => {
    const [a] = machines('a');
    const lines: string[] = [];
    const run = ping(a!, 'nobody', { count: 2, interval: 5, timeout: 10, print: (t) => lines.push(t) });
    expect(await run.done).toBe(false);
    expect(lines).toEqual(['No reply from nobody: seq=1', 'No reply from nobody: seq=2', 'nobody: 2 sent, 0 received, 100% lost']);
  });

  it('hears every machine with *, itself included', async () => {
    const [a] = machines('a', 'b', 'c');
    const lines: string[] = [];
    await ping(a!, '*', { count: 2, interval: 5, timeout: 300, print: (t) => lines.push(t) }).done;
    expect(lines.filter((l) => l.startsWith('Reply'))).toHaveLength(6);
    expect(lines[lines.length - 1]).toBe('2 sent, 6 replies from 3 machines: a, b, c');
  });

  it('can be stopped, and then says what it has', async () => {
    const [a] = machines('a', 'b');
    const lines: string[] = [];
    const run = ping(a!, 'b', { count: 50, interval: 5, timeout: 20, print: (t) => lines.push(t) });
    await tick(12);
    run.stop();
    await run.done;
    expect(lines[lines.length - 1]).toMatch(/^b: \d sent, \d received/);
    expect(a!.openPorts()).toEqual([7]);
  });
});

describe('talk', () => {
  /** A talk whose typed lines are fed in by the test. */
  function talker(net: Network, target: string) {
    const printed: string[] = [];
    const typed: string[] = [];
    let waiting: ((line: string) => void) | null = null;
    const run = talk(
      net,
      target,
      {
        print: (t) => printed.push(t),
        input: () =>
          new Promise((resolve) => {
            const next = typed.shift();
            if (next !== undefined) resolve(next);
            else waiting = resolve;
          }),
      },
      { presence: 20 },
    );
    const type = (line: string) => {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve(line);
      } else typed.push(line);
    };
    return { run, printed, type };
  }

  it('carries lines both ways', async () => {
    const [a, b] = machines('a', 'b');
    const one = talker(a!, 'b');
    const two = talker(b!, 'a');
    one.type('hello b');
    await vi.waitFor(() => expect(two.printed).toContain('a: hello b'));
    two.type('hello a');
    await vi.waitFor(() => expect(one.printed).toContain('b: hello a'));
    one.run.stop();
    two.run.stop();
    expect(await one.run.done).toBe(true);
    expect(a!.openPorts()).toEqual([7]);
  });

  it('says when the other machine is not talking, or not there', async () => {
    const [a] = machines('a', 'b');
    const one = talker(a!, 'b');
    one.type('anyone?');
    await vi.waitFor(() => expect(one.printed).toContain('(b is not talking: run "talk a" there)'));
    one.run.stop();

    const lonely = talker(a!, 'ghost');
    await vi.waitFor(() => expect(lonely.printed).toContain('(No machine called ghost answers yet)'));
    lonely.run.stop();
  });

  it('runs once a machine', () => {
    const [a] = machines('a');
    const first = talker(a!, 'b');
    expect(() => talker(a!, 'c')).toThrow(/Already talking/);
    first.run.stop();
    talker(a!, 'c').run.stop();
  });
});

describe('the Shell commands', () => {
  const shellWith = (host = {}) => new Shell(createFileSystem(new MemoryBackend()), { host });

  it('refuse politely without a network', () => {
    const shell = shellWith();
    expect(shell.run('net').output).toBe('net: No network in this system');
    expect(shell.run('ping b').output).toBe('ping: No network in this system');
    expect(shell.run('talk b').output).toBe('talk: No network in this system');
  });

  it('net shows the machine, its links and its ports', () => {
    const net = new Network('lab');
    net.attach(new MemoryHub().connect());
    net.listen(517, () => {});
    const shell = shellWith({ net: { machine: net.machine, links: () => net.linkKinds(), ports: () => net.openPorts() } });
    expect(shell.run('net').output).toBe('Machine: lab\nLinks:   memory\nPorts:   7 (echo), 517 (talk)');
  });

  it('ping and talk hand their target over in lower case, and ping checks its count', () => {
    const calls: string[] = [];
    const shell = shellWith({ ping: (t: string, n: number) => calls.push(`ping ${t} ${n}`), talk: (t: string) => calls.push(`talk ${t}`) });
    expect(shell.run('ping Lab').ok).toBe(true);
    shell.resume();
    expect(shell.run('ping * 2').ok).toBe(true);
    shell.resume();
    expect(shell.run('talk Lab').ok).toBe(true);
    shell.resume();
    expect(shell.run('ping lab 0').output).toBe('ping: The count is a number from 1 to 100');
    expect(shell.run('ping lab x').ok).toBe(false);
    expect(calls).toEqual(['ping lab 4', 'ping * 2', 'talk lab']);
  });
});
