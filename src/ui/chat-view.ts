import { AiError, type Ai, type Answer, type ChatMessage } from '../ai';

export interface ChatView {
  readonly element: HTMLElement;
  focus(): void;
  /** Stops an answer under way; call when the window closes. */
  dispose(): void;
}

const SYSTEM =
  'You are a friendly helper inside Browser OS, an operating system in the style of the Amiga Workbench that runs in a web browser. Answer briefly.';

/**
 * The inside of the Chat window: a conversation with the language model. The question goes
 * in at the bottom, the answer appears above as it comes; Stop (or Escape) ends it. The
 * conversation lives as long as the window.
 */
export function createChatView(ai: Ai, openModels: () => void): ChatView {
  const element = document.createElement('div');
  element.className = 'chat';
  element.innerHTML = `
    <div class="chat__log" role="log" aria-live="polite"></div>
    <form class="chat__form">
      <input class="gt-string chat__input" type="text" autocomplete="off" spellcheck="true" aria-label="Question" maxlength="4000">
      <button class="btn btn--primary" type="submit">Send</button>
      <button class="btn btn--secondary chat__stop" type="button" hidden>Stop</button>
    </form>`;
  const log = element.querySelector<HTMLElement>('.chat__log')!;
  const form = element.querySelector<HTMLFormElement>('form')!;
  const input = element.querySelector<HTMLInputElement>('input')!;
  const send = element.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const stop = element.querySelector<HTMLButtonElement>('.chat__stop')!;
  const conversation: ChatMessage[] = [];
  let answer: Answer | null = null;

  const say = (who: 'user' | 'assistant' | 'notice', text = '') => {
    const row = document.createElement('div');
    row.className = `chat__${who}`;
    row.textContent = text;
    log.append(row);
    log.scrollTop = log.scrollHeight;
    return row;
  };

  const intro = () => {
    const model = ai.active();
    if (model) {
      say('notice', `${model.name} answers. Ask anything.`);
      return;
    }
    const row = say('notice', 'No language model is installed yet. ');
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'btn btn--secondary';
    link.textContent = 'AI Models...';
    link.addEventListener('click', openModels);
    row.append(link);
  };
  intro();

  const busy = (on: boolean) => {
    send.hidden = on;
    stop.hidden = !on;
    input.disabled = on;
    // A disabled field loses the keyboard; Stop takes it, so that Escape still reaches the window.
    (on ? stop : input).focus();
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || answer) return;
    const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM }, ...conversation, { role: 'user', content: question }];
    let reply: HTMLElement | null = null;
    let text = '';
    try {
      answer = ai.ask(
        { messages, maxTokens: 512 },
        {
          onText: (piece) => {
            reply ??= say('assistant');
            text += piece;
            reply.textContent = text;
            log.scrollTop = log.scrollHeight;
          },
          onNotice: (notice) => say('notice', notice),
        },
      );
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      say('notice', e.message);
      if (e.code === 'no-model') openModels();
      return;
    }
    say('user', question);
    input.value = '';
    busy(true);
    answer.done
      .then(
        () => {
          conversation.push({ role: 'user', content: question }, { role: 'assistant', content: text });
        },
        (e: unknown) => {
          if (text) conversation.push({ role: 'user', content: question }, { role: 'assistant', content: text });
          say('notice', e instanceof Error ? e.message : String(e));
        },
      )
      .finally(() => {
        answer = null;
        busy(false);
      });
  });
  stop.addEventListener('click', () => answer?.stop());
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && answer) {
      event.preventDefault();
      answer.stop();
    }
  });

  return {
    element,
    focus: () => (answer ? stop : input).focus(),
    dispose: () => answer?.stop('The window was closed'),
  };
}
