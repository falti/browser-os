import type { Link } from './link';
import { MAX_DATA, type Packet } from './packet';
import { decodeSignal, encodeSignal, SignalError } from './signal';

/**
 * Machines in different browsers, over a WebRTC data channel. There is no server of ours:
 * the two sides copy codes (`signal.ts`) to each other by hand, an invitation one way and an
 * answer back. Without a STUN server only the addresses the computer knows itself are offered,
 * which reaches the same computer and the same local network; with one (Google's public STUN
 * server, which then learns the address) most home routers are passed too. A relay (TURN) for
 * networks that let nothing through is not offered.
 *
 * The other side is a stranger. What arrives is text only, at most `MAX_MESSAGE` characters a
 * message and `RATE` messages a second (the rest is dropped), and goes on to the `Network`,
 * which checks every packet as it does for any link. It reaches the machine at the other end
 * only; the other machines of that browser are not forwarded to.
 */

export const PUBLIC_STUN = 'stun:stun.l.google.com:19302';

/** A message is a packet as JSON: its text, escaped, and the fields around it. */
export const MAX_MESSAGE = MAX_DATA * 2 + 1024;
/** Messages a second a link takes from the other side, and how many may come at once. */
export const RATE = 200;
const BURST = 400;

export type PeerFactory = (config: RTCConfiguration) => RTCPeerConnection;

export interface ConnectOptions {
  /** This machine's name. */
  machine: string;
  /** Makes the peer connection; by default the browser's. */
  peer?: PeerFactory;
  /** Use the public STUN server, to get through routers. */
  stun?: boolean;
  /** How long to wait for the network addresses to be found, in ms; default 5000. */
  gatherTimeout?: number;
  /** How long to wait for the other side once its code is in, in ms; default 30000 (the answer side waits longer). */
  connectTimeout?: number;
  now?: () => number;
}

/** A connection to a machine in another browser. */
export interface Connection {
  /** The machine at the other end. */
  readonly remote: string;
  readonly link: Link;
  /** Called once when the connection ends, from either side. */
  onClosed: (() => void) | null;
  close(): void;
}

export interface Invitation {
  /** The code to hand to the other side. */
  readonly code: string;
  /** Takes the answer code that came back and connects. */
  accept(answer: string): Promise<Connection>;
  cancel(): void;
}

export interface Answer {
  /** The code to hand back to the side that invited. */
  readonly code: string;
  /** The machine that invited. */
  readonly remote: string;
  /** Fulfilled when the inviting side has taken the answer and the channel is open. */
  readonly connected: Promise<Connection>;
  cancel(): void;
}

const defaultPeer: PeerFactory = (config) => new RTCPeerConnection(config);

const configOf = (options: ConnectOptions): RTCConfiguration => ({ iceServers: options.stun ? [{ urls: PUBLIC_STUN }] : [] });

/** Resolves when every network address has been found (or after the timeout, with those found). */
function gathered(pc: RTCPeerConnection, timeout: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeout);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

/** Resolves when the channel is open; rejects when it closes first or the time is up. */
function opened(channel: RTCDataChannel, timeout: number, what: string): Promise<void> {
  if (channel.readyState === 'open') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new SignalError(`${what}: no connection came about`)), timeout);
    channel.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    channel.addEventListener('close', () => {
      clearTimeout(timer);
      reject(new SignalError(`${what}: the connection closed`));
    });
  });
}

function checkOther(machine: string, remote: string): void {
  if (remote === machine) {
    throw new SignalError(`Both machines are called "${machine}"; rename one of them in the hypervisor (Machines...) first`);
  }
}

/** The link over an open data channel. */
function connection(pc: RTCPeerConnection, channel: RTCDataChannel, remote: string, now: () => number): Connection {
  let tokens = BURST;
  let last = now();
  let closed = false;
  const link: Link = {
    kind: 'webrtc',
    label: `webrtc to ${remote}`,
    onReceive: null,
    send(packet: Packet) {
      if (channel.readyState === 'open') channel.send(JSON.stringify(packet));
    },
    close: () => conn.close(),
  };
  const conn: Connection = {
    remote,
    link,
    onClosed: null,
    close() {
      if (closed) return;
      closed = true;
      channel.close();
      pc.close();
      conn.onClosed?.();
    },
  };
  channel.addEventListener('message', (event: MessageEvent) => {
    const t = now();
    tokens = Math.min(BURST, tokens + ((t - last) * RATE) / 1000);
    last = t;
    if (tokens < 1) return;
    tokens--;
    if (typeof event.data !== 'string' || event.data.length > MAX_MESSAGE) return;
    let value: unknown;
    try {
      value = JSON.parse(event.data);
    } catch {
      return;
    }
    link.onReceive?.(value);
  });
  channel.addEventListener('close', () => conn.close());
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') conn.close();
  });
  return conn;
}

/** Makes an invitation: the code to send, and what to do with the answer that comes back. */
export async function invite(options: ConnectOptions): Promise<Invitation> {
  const pc = (options.peer ?? defaultPeer)(configOf(options));
  const now = options.now ?? Date.now;
  try {
    const channel = pc.createDataChannel('bos-net', { ordered: true });
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, options.gatherTimeout ?? 5000);
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new SignalError('The browser made no connection offer');
    let used = false;
    return {
      code: encodeSignal({ kind: 'offer', machine: options.machine, sdp }),
      async accept(answerCode) {
        const signal = decodeSignal(answerCode);
        if (signal.kind !== 'answer') throw new SignalError('That is an invitation, not an answer: paste it on the other machine');
        checkOther(options.machine, signal.machine);
        if (used) throw new SignalError('This invitation has been answered already; make a new one');
        used = true;
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        await opened(channel, options.connectTimeout ?? 30_000, `Connecting to ${signal.machine}`);
        return connection(pc, channel, signal.machine, now);
      },
      cancel: () => pc.close(),
    };
  } catch (e) {
    pc.close();
    throw e;
  }
}

/** Answers an invitation code: the code to send back, and the connection once it stands. */
export async function answer(invitationCode: string, options: ConnectOptions): Promise<Answer> {
  const signal = decodeSignal(invitationCode);
  if (signal.kind !== 'offer') throw new SignalError('That is an answer, not an invitation: paste it on the machine that invited');
  checkOther(options.machine, signal.machine);
  const pc = (options.peer ?? defaultPeer)(configOf(options));
  const now = options.now ?? Date.now;
  try {
    const channel = new Promise<RTCDataChannel>((resolve) => {
      pc.addEventListener('datachannel', (event: RTCDataChannelEvent) => resolve(event.channel));
    });
    await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc, options.gatherTimeout ?? 5000);
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new SignalError('The browser made no answer');
    const timeout = options.connectTimeout ?? 10 * 60_000;
    const connected = (async () => {
      const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new SignalError(`Waiting for ${signal.machine}: no connection came about`)), timeout));
      const open = await Promise.race([channel, timer]);
      await opened(open, timeout, `Connecting to ${signal.machine}`);
      return connection(pc, open, signal.machine, now);
    })();
    connected.catch(() => pc.close());
    return { code: encodeSignal({ kind: 'answer', machine: options.machine, sdp }), remote: signal.machine, connected, cancel: () => pc.close() };
  } catch (e) {
    pc.close();
    throw e;
  }
}
