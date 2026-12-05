import { machineNameProblem } from '../storage/machine';
import type { SysLog } from '../syslog';
import type { Link } from './link';
import { checkPacket, EVERYONE, FIRST_EPHEMERAL, MAX_DATA, MAX_PORT, PORT_ECHO, type Packet } from './packet';

export type NetErrorCode = 'bad-address' | 'port-busy' | 'too-long' | 'closed' | 'no-ports';

export class NetError extends Error {
  constructor(
    readonly code: NetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'NetError';
  }
}

/** What a port hears: text from a machine's port, or word that a packet found nobody listening. */
export interface Message {
  kind: 'data' | 'unreachable';
  from: string;
  fromPort: number;
  /** This machine, or `*` when the packet went to everyone. */
  to: string;
  data: string;
}

/** A port of this machine, open until `close()`. */
export interface Socket {
  readonly port: number;
  /** Sends text to `port` of `to` (a machine, or `*` for all of them, this one included). */
  send(to: string, port: number, data: string): void;
  close(): void;
}

/**
 * One machine's network: its ports and the links packets travel on. DOM-free. Packets to this
 * machine itself never touch a link. A packet that arrives for a port nobody listens on is
 * answered with `unreachable` (not one sent to everyone, and never an `unreachable` itself,
 * so two machines cannot answer each other for ever). Port 7 is the echo service, which sends
 * back whatever it gets; `ping` uses it. Reports to the system log as `net`.
 */
export class Network {
  private readonly links = new Set<Link>();
  private readonly ports = new Map<number, (message: Message) => void>();
  private nextEphemeral = FIRST_EPHEMERAL;
  private readonly log: SysLog | undefined;

  constructor(
    readonly machine: string,
    options: { log?: SysLog } = {},
  ) {
    const problem = machineNameProblem(machine);
    if (problem) throw new NetError('bad-address', problem);
    this.log = options.log;
    const echo = this.listen(PORT_ECHO, (message) => {
      if (message.kind === 'data') echo.send(message.from, message.fromPort, message.data);
    });
  }

  /** Lets packets travel on `link` from now on. */
  attach(link: Link): void {
    this.links.add(link);
    link.onReceive = (value) => this.receive(value);
    this.log?.info('net', `${this.machine} on the ${link.label ?? link.kind} link`);
  }

  /** Takes a link off this machine (one that closed). It is not closed here. */
  detach(link: Link): void {
    if (!this.links.delete(link)) return;
    link.onReceive = null;
    this.log?.info('net', `${this.machine} off the ${link.label ?? link.kind} link`);
  }

  /** The links this machine is on, as `net` shows them. */
  linkKinds(): string[] {
    return [...this.links].map((link) => link.label ?? link.kind);
  }

  /** The ports open now, in order. */
  openPorts(): number[] {
    return [...this.ports.keys()].sort((a, b) => a - b);
  }

  /** Opens `port` for `handler`. Throws NetError `port-busy` when it is taken. */
  listen(port: number, handler: (message: Message) => void): Socket {
    if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) throw new NetError('bad-address', `No port ${port}`);
    if (this.ports.has(port)) throw new NetError('port-busy', `Port ${port} is in use`);
    this.ports.set(port, handler);
    let open = true;
    return {
      port,
      send: (to, toPort, data) => {
        if (!open) throw new NetError('closed', `Port ${port} is closed`);
        this.send({ v: 1, kind: 'data', from: this.machine, fromPort: port, to, port: toPort, data });
      },
      close: () => {
        if (!open) return;
        open = false;
        this.ports.delete(port);
      },
    };
  }

  /** Opens a free port of the upper range for `handler`, for answers to come back to. */
  open(handler: (message: Message) => void): Socket {
    const count = MAX_PORT - FIRST_EPHEMERAL + 1;
    for (let i = 0; i < count; i++) {
      const port = this.nextEphemeral;
      this.nextEphemeral = port === MAX_PORT ? FIRST_EPHEMERAL : port + 1;
      if (!this.ports.has(port)) return this.listen(port, handler);
    }
    throw new NetError('no-ports', 'No free port');
  }

  /** Leaves every link. */
  close(): void {
    for (const link of this.links) link.close();
    this.links.clear();
  }

  private send(packet: Packet): void {
    if (packet.to !== EVERYONE && machineNameProblem(packet.to) !== null) {
      throw new NetError('bad-address', `No machine can be called "${packet.to}"`);
    }
    if (!Number.isInteger(packet.port) || packet.port < 1 || packet.port > MAX_PORT) {
      throw new NetError('bad-address', `No port ${packet.port}`);
    }
    if (packet.data.length > MAX_DATA) throw new NetError('too-long', `At most ${MAX_DATA} characters go in one packet`);
    this.log?.debug('net', `${packet.kind} ${packet.from}:${packet.fromPort} -> ${packet.to}:${packet.port} (${packet.data.length} chars)`);
    if (packet.to === this.machine || packet.to === EVERYONE) {
      const copy = { ...packet };
      setTimeout(() => this.deliver(copy), 0);
    }
    if (packet.to !== this.machine) for (const link of this.links) link.send(packet);
  }

  private receive(value: unknown): void {
    const packet = checkPacket(value);
    if (!packet) {
      this.log?.debug('net', 'Ignored something that is not a packet');
      return;
    }
    // Not for this machine; and one that claims to come from here is somebody's mistake.
    if ((packet.to !== this.machine && packet.to !== EVERYONE) || packet.from === this.machine) return;
    this.deliver(packet);
  }

  private deliver(packet: Packet): void {
    const handler = this.ports.get(packet.port);
    if (handler) {
      handler({ kind: packet.kind, from: packet.from, fromPort: packet.fromPort, to: packet.to, data: packet.data });
      return;
    }
    if (packet.kind === 'data' && packet.to !== EVERYONE) {
      this.send({ v: 1, kind: 'unreachable', from: this.machine, fromPort: packet.port, to: packet.from, port: packet.fromPort, data: '' });
    }
  }
}
