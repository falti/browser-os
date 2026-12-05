import { machineNameProblem } from '../storage/machine';

/**
 * The codes two people copy between their machines to connect them over WebRTC, with no
 * server between: an invitation (the offer) one way, an answer the other. A code is `BOS1-`
 * and the base64url of a little JSON: the kind, the machine that made it, and its session
 * description. A pasted code is untrusted text and is checked here before it reaches WebRTC.
 */
export interface Signal {
  kind: 'offer' | 'answer';
  /** The machine that made the code. */
  machine: string;
  /** The SDP of its RTCSessionDescription, with every network candidate in it. */
  sdp: string;
}

const PREFIX = 'BOS1-';
/** Far more than a description with its candidates takes; a code that is longer is not ours. */
export const MAX_SDP = 32 * 1024;

export class SignalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignalError';
  }
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function encodeSignal(signal: Signal): string {
  return PREFIX + toBase64Url(JSON.stringify({ k: signal.kind, m: signal.machine, s: signal.sdp }));
}

/** Reads a pasted code; spaces and line breaks in it (from mail or chat) are ignored. */
export function decodeSignal(code: string): Signal {
  const text = code.replace(/\s+/g, '');
  if (!text.startsWith(PREFIX)) throw new SignalError('That is not a Browser OS connection code (it starts with BOS1-)');
  if (text.length > MAX_SDP * 2) throw new SignalError('The code is too long');
  let value: unknown;
  try {
    value = JSON.parse(fromBase64Url(text.slice(PREFIX.length)));
  } catch {
    throw new SignalError('The code is damaged; copy it again, whole');
  }
  const data = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (data.k !== 'offer' && data.k !== 'answer') throw new SignalError('The code is damaged; copy it again, whole');
  if (typeof data.m !== 'string' || machineNameProblem(data.m) !== null) throw new SignalError('The code names no machine');
  if (typeof data.s !== 'string' || data.s.length > MAX_SDP || !data.s.startsWith('v=0')) throw new SignalError('The code holds no connection');
  return { kind: data.k, machine: data.m, sdp: data.s };
}
