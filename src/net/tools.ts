import { EVERYONE, MAX_DATA, PORT_ECHO, PORT_TALK } from './packet';
import { NetError, type Network, type Socket } from './network';

/** Something that runs on until it is over or stopped: `ping` and `talk`. */
export interface Running {
  /** Fulfilled when it is over: true when it went well (`ping` heard an answer). */
  readonly done: Promise<boolean>;
  stop(): void;
}

export interface PingOptions {
  /** Packets to send; default 4. */
  count?: number;
  /** Milliseconds between them; default 1000. */
  interval?: number;
  /** How long to wait for the answers after the last one; default 2000. */
  timeout?: number;
  now?: () => number;
  print(text: string): void;
}

/**
 * Sends packets to the echo service of `target` (or of every machine, `*`) and tells how long
 * each took to come back. Fails when nothing came back.
 */
export function ping(net: Network, target: string, options: PingOptions): Running {
  const { count = 4, interval = 1000, timeout = 2000, print } = options;
  const now = options.now ?? Date.now;
  const everyone = target === EVERYONE;
  const sentAt = new Map<number, number>();
  const answered = new Map<number, Set<string>>();
  const machines = new Set<string>();
  let replies = 0;
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (ok: boolean) => void;
  const done = new Promise<boolean>((resolve) => (finish = resolve));
  let over = false;

  const socket: Socket = net.open((message) => {
    if (message.kind !== 'data') return;
    const match = /^ping (\d+)$/.exec(message.data);
    const seq = match ? Number(match[1]) : NaN;
    const at = sentAt.get(seq);
    if (at === undefined || (!everyone && message.from !== target)) return;
    const seen = answered.get(seq) ?? new Set<string>();
    if (seen.has(message.from)) return;
    seen.add(message.from);
    answered.set(seq, seen);
    replies++;
    machines.add(message.from);
    print(`Reply from ${message.from}: seq=${seq} time=${Math.max(0, Math.round(now() - at))} ms`);
  });

  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    socket.close();
    if (everyone) {
      const names = [...machines].sort();
      print(`${sent} sent, ${replies} ${replies === 1 ? 'reply' : 'replies'} from ${names.length} ${names.length === 1 ? 'machine' : 'machines'}${names.length ? `: ${names.join(', ')}` : ''}`);
    } else {
      const lost = sent === 0 ? 0 : Math.round((100 * (sent - replies)) / sent);
      print(`${target}: ${sent} sent, ${replies} received, ${lost}% lost`);
    }
    finish(replies > 0);
  };

  const next = (seq: number) => {
    if (over) return;
    // Before the next one leaves, the one before it is either answered or given up.
    if (!everyone && seq > 1 && !answered.has(seq - 1)) print(`No reply from ${target}: seq=${seq - 1}`);
    if (seq > count) {
      end();
      return;
    }
    sentAt.set(seq, now());
    sent++;
    socket.send(target, PORT_ECHO, `ping ${seq}`);
    timer = setTimeout(() => next(seq + 1), seq === count ? timeout : interval);
  };
  next(1);
  return { done, stop: end };
}

export interface TalkIO {
  print(text: string): void;
  /** Resolves with the next line typed; never resolves once the talk is over. */
  input(prompt: string): Promise<string>;
}

/**
 * Talks with `target`: each line typed goes there, and what anyone sends to this machine's
 * talk port shows with the sender's name. Only one talk runs on a machine at a time (it holds
 * the port). Never fails on its own; it is over when stopped.
 */
export function talk(net: Network, target: string, io: TalkIO, options: { presence?: number } = {}): Running {
  let over = false;
  let finish!: (ok: boolean) => void;
  const done = new Promise<boolean>((resolve) => (finish = resolve));
  let socket: Socket;
  try {
    socket = net.listen(PORT_TALK, (message) => {
      if (over) return;
      if (message.kind === 'unreachable') io.print(`(${message.from} is not talking: run "talk ${net.machine}" there)`);
      else io.print(`${message.from}: ${message.data}`);
    });
  } catch (e) {
    if (e instanceof NetError && e.code === 'port-busy') throw new NetError('port-busy', 'Already talking in another Shell');
    throw e;
  }

  // Does anybody answer to that name? Ask its echo service once.
  let heard = false;
  const probe = net.open(() => {
    heard = true;
    probe.close();
  });
  const presence = setTimeout(() => {
    probe.close();
    if (!heard && !over) io.print(`(No machine called ${target} answers yet)`);
  }, options.presence ?? 1500);

  io.print(`Talking to ${target}. Type a line to send it; Ctrl+C ends.`);
  try {
    probe.send(target, PORT_ECHO, 'talk');
  } catch (e) {
    clearTimeout(presence);
    probe.close();
    socket.close();
    throw e;
  }

  const loop = async () => {
    while (!over) {
      const line = await io.input('talk> ');
      if (over) return;
      if (line.trim() === '') continue;
      if (line.length > MAX_DATA) {
        io.print(`(Too long: at most ${MAX_DATA} characters go in one line)`);
        continue;
      }
      socket.send(target, PORT_TALK, line);
    }
  };
  void loop();

  return {
    done,
    stop: () => {
      if (over) return;
      over = true;
      clearTimeout(presence);
      probe.close();
      socket.close();
      finish(true);
    },
  };
}
