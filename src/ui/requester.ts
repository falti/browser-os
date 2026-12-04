export interface RequesterOptions {
  text: string;
  /** With a value, even an empty one, the requester asks for a line of text. */
  value?: string;
  ok?: string;
  /** Leave out for a requester that only tells something. */
  cancel?: string;
  /** Returns a message to show when the answer cannot be taken; the requester then stays. */
  onOk(value: string): string | void;
  onCancel(): void;
}

/** The inside of a requester window: a question, perhaps a text field, and its buttons. */
export function createRequester(options: RequesterOptions): { element: HTMLElement; focus(): void } {
  const element = document.createElement('form');
  element.className = 'requester-view';
  element.innerHTML = `<p></p><input class="gt-string" type="text" autocomplete="off" spellcheck="false" hidden><p class="error" role="alert" hidden></p><div class="requester__actions"><button class="btn btn--primary" type="submit"></button><button class="btn btn--secondary" type="button"></button></div>`;

  const [text, error] = element.querySelectorAll('p');
  const input = element.querySelector('input')!;
  const [ok, cancel] = element.querySelectorAll('button');
  text!.textContent = options.text;
  ok!.textContent = options.ok ?? 'Ok';
  cancel!.textContent = options.cancel ?? '';
  cancel!.hidden = options.cancel === undefined;
  if (options.value !== undefined) {
    input.hidden = false;
    input.value = options.value;
    input.setAttribute('aria-label', options.text);
  }

  element.addEventListener('submit', (event) => {
    event.preventDefault();
    const problem = options.onOk(input.value);
    error!.hidden = !problem;
    error!.textContent = problem || '';
  });
  cancel!.addEventListener('click', options.onCancel);
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') options.onCancel();
  });

  return {
    element,
    focus() {
      if (input.hidden) ok!.focus();
      else if (document.activeElement !== input) {
        input.focus();
        input.select();
      }
    },
  };
}
