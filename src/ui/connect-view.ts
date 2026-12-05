import { answer, invite, type Answer, type Connection, type ConnectOptions, type Invitation } from '../net';

export interface ConnectViewOptions {
  /** This machine's name. */
  machine: string;
  /** The connections that stand now. */
  connections(): Connection[];
  /** A connection came about: the caller puts it on the network. */
  onConnected(connection: Connection): void;
  /** Puts text on the clipboard. */
  copy(text: string): Promise<void>;
  /** Makes the peer connections; for tests. */
  peer?: ConnectOptions['peer'];
}

export interface ConnectView {
  readonly element: HTMLElement;
  focus(): void;
  /** Shows the connections again. */
  refresh(): void;
  /**
   * The window closes: an invitation waiting for its answer is given up (only the window could
   * take the answer), an answer sent already still connects when the other side takes it.
   */
  dispose(): void;
}

/**
 * The inside of the Connect window: connecting this machine with one in another browser over
 * WebRTC, by codes the two people copy to each other. Invite makes a code to send and takes
 * the answer that comes back; Join takes an invitation and makes the answer. Below, the
 * connections that stand, each with Disconnect. Every code and name goes in as text.
 */
export function createConnectView(options: ConnectViewOptions): ConnectView {
  const element = document.createElement('div');
  element.className = 'connect-view';
  element.innerHTML = `
    <p class="connect-view__intro"></p>
    <div class="connect-view__modes" role="group" aria-label="What to do">
      <button class="btn btn--secondary" type="button" data-mode="invite" aria-pressed="true">Invite</button>
      <button class="btn btn--secondary" type="button" data-mode="join" aria-pressed="false">Join</button>
    </div>
    <label class="program-view__check connect-view__stun"><input class="gt-check" type="checkbox"> Get through routers with Google's public STUN server (it learns your network address)</label>
    <section class="connect-view__part" data-part="invite">
      <div class="connect-view__step"><button class="btn btn--primary" type="button" data-act="make">Make Invitation</button></div>
      <label>Invitation, to send to the other machine:
        <textarea class="gt-string connect-view__code" rows="3" readonly spellcheck="false" data-field="offer"></textarea></label>
      <div class="connect-view__step"><button class="btn btn--secondary" type="button" data-act="copy-offer" disabled>Copy</button></div>
      <label>Answer that came back:
        <textarea class="gt-string connect-view__code" rows="3" spellcheck="false" data-field="reply"></textarea></label>
      <div class="connect-view__step"><button class="btn btn--primary" type="button" data-act="connect" disabled>Connect</button></div>
    </section>
    <section class="connect-view__part" data-part="join" hidden>
      <label>Invitation from the other machine:
        <textarea class="gt-string connect-view__code" rows="3" spellcheck="false" data-field="invitation"></textarea></label>
      <div class="connect-view__step"><button class="btn btn--primary" type="button" data-act="answer">Answer</button></div>
      <label>Answer, to send back:
        <textarea class="gt-string connect-view__code" rows="3" readonly spellcheck="false" data-field="answer"></textarea></label>
      <div class="connect-view__step"><button class="btn btn--secondary" type="button" data-act="copy-answer" disabled>Copy</button></div>
    </section>
    <p class="connect-view__status" role="status"></p>
    <div class="connect-view__list"></div>`;
  element.querySelector('.connect-view__intro')!.textContent =
    `Connect "${options.machine}" with a machine in another browser. Nothing goes through a server of ours: you send a code to the other side, and it sends one back.`;

  const $ = <T extends HTMLElement>(selector: string) => element.querySelector<T>(selector)!;
  const field = (name: string) => $<HTMLTextAreaElement>(`[data-field="${name}"]`);
  const act = (name: string) => $<HTMLButtonElement>(`[data-act="${name}"]`);
  const stun = $<HTMLInputElement>('.connect-view__stun input');
  const status = $('.connect-view__status');
  const list = $('.connect-view__list');

  let invitation: Invitation | null = null;
  let reply: Answer | null = null;
  let disposed = false;

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle('error', error);
  };
  const failed = (e: unknown) => say(e instanceof Error ? e.message : String(e), true);
  const settings = (): ConnectOptions => ({ machine: options.machine, stun: stun.checked, peer: options.peer });

  const showMode = (mode: string) => {
    for (const button of element.querySelectorAll<HTMLElement>('[data-mode]')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    for (const part of element.querySelectorAll<HTMLElement>('[data-part]')) part.hidden = part.dataset.part !== mode;
    say('');
  };
  for (const button of element.querySelectorAll<HTMLElement>('[data-mode]')) button.addEventListener('click', () => showMode(button.dataset.mode!));

  const connected = (connection: Connection) => {
    // An answer sent before the window closed still connects when the other side takes it.
    options.onConnected(connection);
    if (disposed) return;
    say(`Connected with "${connection.remote}". Try: ping ${connection.remote}`);
    refresh();
  };

  act('make').addEventListener('click', () => {
    invitation?.cancel();
    invitation = null;
    field('offer').value = '';
    field('reply').value = '';
    act('copy-offer').disabled = true;
    act('connect').disabled = true;
    say('Looking for the ways in to this computer...');
    invite(settings()).then(
      (made) => {
        if (disposed) return made.cancel();
        invitation = made;
        field('offer').value = made.code;
        act('copy-offer').disabled = false;
        act('connect').disabled = false;
        say('Send the invitation to the other machine (Join there), then paste its answer here.');
      },
      failed,
    );
  });
  act('copy-offer').addEventListener('click', () => {
    options.copy(field('offer').value).then(() => say('The invitation is on the clipboard.'), failed);
  });
  act('connect').addEventListener('click', () => {
    const made = invitation;
    if (!made) return;
    say('Connecting...');
    made.accept(field('reply').value).then((connection) => {
      invitation = null;
      act('connect').disabled = true;
      connected(connection);
    }, failed);
  });

  act('answer').addEventListener('click', () => {
    reply?.cancel();
    reply = null;
    field('answer').value = '';
    act('copy-answer').disabled = true;
    say('Answering...');
    answer(field('invitation').value, settings()).then((made) => {
      // Closed before the answer could be seen: nobody can send it.
      if (disposed) return made.cancel();
      reply = made;
      field('answer').value = made.code;
      act('copy-answer').disabled = false;
      say(`Send the answer back to "${made.remote}"; the connection stands once it is pasted there.`);
      made.connected.then(
        (connection) => {
          if (reply === made) reply = null;
          connected(connection);
        },
        (e: unknown) => {
          if (!disposed) failed(e);
        },
      );
    }, failed);
  });
  act('copy-answer').addEventListener('click', () => {
    options.copy(field('answer').value).then(() => say('The answer is on the clipboard.'), failed);
  });

  const refresh = () => {
    list.replaceChildren();
    const connections = options.connections();
    if (connections.length === 0) {
      list.append(Object.assign(document.createElement('p'), { textContent: 'No connections to other browsers.' }));
      return;
    }
    for (const connection of connections) {
      const row = document.createElement('div');
      row.className = 'connect-view__connection';
      const name = document.createElement('span');
      name.textContent = `Connected with "${connection.remote}"`;
      const close = document.createElement('button');
      close.className = 'btn btn--secondary';
      close.type = 'button';
      close.textContent = 'Disconnect';
      close.addEventListener('click', () => connection.close());
      row.append(name, close);
      list.append(row);
    }
  };
  refresh();

  return {
    element,
    focus: () => {
      if (!element.contains(document.activeElement)) act('make').focus();
    },
    refresh,
    dispose: () => {
      disposed = true;
      invitation?.cancel();
    },
  };
}
