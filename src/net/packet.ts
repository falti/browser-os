import { machineNameProblem } from '../storage/machine';

/**
 * What travels between machines: a packet of text from one machine's port to another's.
 * Everything that arrives from a link is untrusted (another tab, later a stranger over
 * WebRTC), so `checkPacket` takes it apart and hands on a fresh object with the known
 * fields only, or null for anything that is not a well-formed packet.
 */
export interface Packet {
  v: 1;
  /** `data` carries text to a port; `unreachable` says nobody listened on the port a packet was sent to. */
  kind: 'data' | 'unreachable';
  from: string;
  fromPort: number;
  /** A machine, or `*` for every machine on the network. */
  to: string;
  port: number;
  data: string;
}

/** Every machine. */
export const EVERYONE = '*';

/** The echo service every machine runs: a packet sent there comes back as it is. `ping` uses it. */
export const PORT_ECHO = 7;
/** Where `talk` listens. */
export const PORT_TALK = 517;
/** Ports handed out for answers are taken from here up. */
export const FIRST_EPHEMERAL = 49152;
export const MAX_PORT = 65535;

/** The most text a packet carries, in characters. */
export const MAX_DATA = 16 * 1024;

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_PORT;

const isMachine = (value: unknown): value is string => typeof value === 'string' && machineNameProblem(value) === null;

/** A well-formed packet as a fresh object, or null. */
export function checkPacket(value: unknown): Packet | null {
  if (typeof value !== 'object' || value === null) return null;
  const p = value as Record<string, unknown>;
  if (p.v !== 1) return null;
  if (p.kind !== 'data' && p.kind !== 'unreachable') return null;
  if (!isMachine(p.from) || !isPort(p.fromPort)) return null;
  if (!(p.to === EVERYONE || isMachine(p.to)) || !isPort(p.port)) return null;
  if (typeof p.data !== 'string' || p.data.length > MAX_DATA) return null;
  return { v: 1, kind: p.kind, from: p.from, fromPort: p.fromPort, to: p.to, port: p.port, data: p.data };
}
