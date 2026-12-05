import type { Packet } from './packet';

/**
 * A way for packets to travel: to every other machine on the same link. What arrives is
 * handed on as it came, unchecked; the `Network` checks it. A link knows nothing of ports
 * or machines, so a new way to travel (WebRTC) is a new link and nothing else.
 */
export interface Link {
  /** What the link is, for `net` and the log: `memory`, `tabs`, `webrtc`, ... */
  readonly kind: string;
  /** How `net` shows it, when there is more to say than the kind (`webrtc to lab`). */
  readonly label?: string;
  send(packet: Packet): void;
  /** Set by the `Network`: called with whatever arrives. */
  onReceive: ((value: unknown) => void) | null;
  close(): void;
}

/**
 * Links in one page, for the tests: each `connect()` is a link that reaches the others of the
 * same hub. Delivery is a moment later, as a copy, the way a real link would deliver.
 */
export class MemoryHub {
  private readonly links = new Set<Link>();

  connect(): Link {
    const hub = this.links;
    const link: Link = {
      kind: 'memory',
      onReceive: null,
      send(packet) {
        const copy = structuredClone(packet);
        for (const other of hub) {
          if (other !== link) setTimeout(() => other.onReceive?.(structuredClone(copy)), 0);
        }
      },
      close() {
        hub.delete(link);
      },
    };
    hub.add(link);
    return link;
  }
}

/** The channel the machines of one browser meet on. */
export const TABS_CHANNEL = 'bos-net';

/**
 * The machines of one browser, each in its tab, over a BroadcastChannel: what one sends, every
 * other tab of this site receives. Never the tab that sent it, so a machine talks to itself
 * through the `Network`, not through here.
 */
export function createTabsLink(channel = TABS_CHANNEL): Link {
  const bc = new BroadcastChannel(channel);
  const link: Link = {
    kind: 'tabs',
    onReceive: null,
    send: (packet) => bc.postMessage(packet),
    close: () => bc.close(),
  };
  bc.onmessage = (event: MessageEvent) => link.onReceive?.(event.data);
  return link;
}
