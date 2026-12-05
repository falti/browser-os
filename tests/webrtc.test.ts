import { describe, expect, it, vi } from 'vitest';
import { answer, decodeSignal, encodeSignal, invite, Network, PUBLIC_STUN, SignalError, type PeerFactory } from '../src/net';

/**
 * A stand-in for RTCPeerConnection: an offer and an answer pair two of them through a
 * registry, and their data channels then carry messages to each other a moment later.
 */
class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';
  other: FakeChannel | null = null;
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
    const other = this.other;
    setTimeout(() => other?.dispatchEvent(Object.assign(new Event('message'), { data })), 0);
  }
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    this.other?.close();
  }
  /** As if the other side sent this. */
  receive(data: unknown) {
    this.dispatchEvent(Object.assign(new Event('message'), { data }));
  }
}

const offers = new Map<string, FakePeer>();
let nextId = 1;

class FakePeer extends EventTarget {
  static made: FakePeer[] = [];
  iceGatheringState: RTCIceGatheringState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  channel: FakeChannel | null = null;
  closed = false;
  constructor(readonly config: RTCConfiguration) {
    super();
    FakePeer.made.push(this);
  }
  createDataChannel() {
    this.channel = new FakeChannel();
    return this.channel;
  }
  async createOffer() {
    const id = nextId++;
    offers.set(`v=0 offer ${id}`, this);
    return { type: 'offer', sdp: `v=0 offer ${id}` };
  }
  async createAnswer() {
    return { type: 'answer', sdp: `v=0 answer ${nextId++}` };
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
    // Finding the addresses takes a moment.
    setTimeout(() => {
      this.iceGatheringState = 'complete';
      this.dispatchEvent(new Event('icegatheringstatechange'));
    }, 1);
  }
  inviter: FakePeer | null = null;
  async setRemoteDescription(description: { type: string; sdp: string }) {
    if (description.type === 'offer') {
      this.inviter = offers.get(description.sdp) ?? null;
      if (this.inviter) this.inviter.answerer = this;
    } else if (this.answerer) {
      // The answer is in: the channel opens on both sides.
      const mine = this.channel!;
      const theirs = new FakeChannel();
      mine.other = theirs;
      theirs.other = mine;
      const answerer = this.answerer;
      setTimeout(() => {
        answerer.dispatchEvent(Object.assign(new Event('datachannel'), { channel: theirs }));
        mine.open();
        theirs.open();
      }, 1);
    }
  }
  answerer: FakePeer | null = null;
  close() {
    this.closed = true;
    this.channel?.close();
  }
}

const fake: PeerFactory = (config) => new FakePeer(config) as unknown as RTCPeerConnection;

describe('connection codes', () => {
  it('carry a description there and back, ignoring the spaces of a mail', () => {
    const code = encodeSignal({ kind: 'offer', machine: 'lab', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nä' });
    expect(code.startsWith('BOS1-')).toBe(true);
    const broken = `${code.slice(0, 20)}\n  ${code.slice(20)}`;
    expect(decodeSignal(broken)).toEqual({ kind: 'offer', machine: 'lab', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nä' });
  });

  it('refuse what is not a code of ours', () => {
    const encode = (value: unknown) => `BOS1-${btoa(JSON.stringify(value)).replace(/=+$/, '')}`;
    const bad = [
      'hello',
      'BOS1-!!!',
      encode({ k: 'evil', m: 'lab', s: 'v=0' }),
      encode({ k: 'offer', m: 'Not A Name', s: 'v=0' }),
      encode({ k: 'offer', m: 'lab', s: 'not sdp' }),
      encode({ k: 'offer', m: 'lab', s: `v=0${'x'.repeat(40_000)}` }),
    ];
    for (const code of bad) expect(() => decodeSignal(code)).toThrow(SignalError);
  });
});

describe('WebRTC links', () => {
  /** Two machines, connected the way two people would do it. */
  async function connected() {
    FakePeer.made.length = 0;
    const invitation = await invite({ machine: 'home', peer: fake });
    const reply = await answer(invitation.code, { machine: 'away', peer: fake });
    expect(reply.remote).toBe('home');
    const [mine, theirs] = await Promise.all([invitation.accept(reply.code), reply.connected]);
    return { mine, theirs };
  }

  it('connect two machines with an invitation and an answer, and carry packets', async () => {
    const { mine, theirs } = await connected();
    expect(mine.remote).toBe('away');
    expect(theirs.remote).toBe('home');
    expect(mine.link.label).toBe('webrtc to away');

    const home = new Network('home');
    const away = new Network('away');
    home.attach(mine.link);
    away.attach(theirs.link);
    expect(home.linkKinds()).toEqual(['webrtc to away']);
    const heard: string[] = [];
    away.listen(100, (m) => heard.push(`${m.from}: ${m.data}`));
    home.open(() => {}).send('away', 100, 'over the internet');
    await vi.waitFor(() => expect(heard).toEqual(['home: over the internet']));
  });

  it('use no server unless asked, and the public STUN server when asked', async () => {
    FakePeer.made.length = 0;
    await invite({ machine: 'home', peer: fake });
    await invite({ machine: 'home', peer: fake, stun: true });
    expect(FakePeer.made.map((p) => p.config.iceServers)).toEqual([[], [{ urls: PUBLIC_STUN }]]);
  });

  it('refuse a code pasted on the wrong side, twice, or between machines of one name', async () => {
    const invitation = await invite({ machine: 'home', peer: fake });
    await expect(invitation.accept(invitation.code)).rejects.toThrow(/invitation, not an answer/);
    await expect(answer(invitation.code, { machine: 'home', peer: fake })).rejects.toThrow(/Both machines are called "home"/);
    const reply = await answer(invitation.code, { machine: 'away', peer: fake });
    await expect(answer(reply.code, { machine: 'other', peer: fake })).rejects.toThrow(/answer, not an invitation/);
    await invitation.accept(reply.code);
    await expect(invitation.accept(reply.code)).rejects.toThrow(/answered already/);
  });

  it('drop what is not a packet as text, too long, or too many', async () => {
    const { mine, theirs } = await connected();
    const got: unknown[] = [];
    theirs.link.onReceive = (value) => got.push(value);
    // The answering side's channel, as if the inviting side sent through it.
    const channel = FakePeer.made[0]!.channel!.other!;
    channel.receive(new ArrayBuffer(4));
    channel.receive('not json');
    channel.receive(JSON.stringify({ x: 'y'.repeat(40_000) }));
    channel.receive('{"fine":1}');
    expect(got).toEqual([{ fine: 1 }]);
    for (let i = 0; i < 1000; i++) channel.receive('1');
    expect(got.length).toBeLessThan(450);
    mine.close();
  });

  it('tell both sides when the connection ends', async () => {
    const { mine, theirs } = await connected();
    let ended = 0;
    mine.onClosed = () => ended++;
    theirs.onClosed = () => ended++;
    mine.close();
    expect(ended).toBe(2);
    mine.close();
    expect(ended).toBe(2);
  });
});

describe('Network.detach', () => {
  it('takes a link off, and nothing more arrives through it', async () => {
    const { mine } = await (async () => {
      const invitation = await invite({ machine: 'home', peer: fake });
      const reply = await answer(invitation.code, { machine: 'away', peer: fake });
      return { mine: await invitation.accept(reply.code) };
    })();
    const net = new Network('home');
    net.attach(mine.link);
    net.detach(mine.link);
    expect(net.linkKinds()).toEqual([]);
    expect(mine.link.onReceive).toBeNull();
  });
});
