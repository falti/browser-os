import type { Gadget, WindowEvent } from '../process';

export interface ProgramView {
  readonly element: HTMLElement;
  focus(): void;
  /** Shows other content. A field that names no value keeps what the user typed into it. */
  set(content: Gadget[]): void;
}

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * The inside of a program's window: the gadgets the program described, drawn with the
 * system's own. Everything the program supplied goes in as text, never as markup. Buttons
 * and Enter in a field are reported with the values of all fields.
 */
export function createProgramView(content: Gadget[], onEvent: (event: WindowEvent) => void): ProgramView {
  const element = document.createElement('div');
  element.className = 'program-view';
  /** The fields and checkboxes by id. */
  let fields = new Map<string, Field>();

  const values = (): Record<string, string | boolean> => {
    const all: Record<string, string | boolean> = Object.create(null);
    for (const [id, field] of fields) all[id] = field.type === 'checkbox' ? (field as HTMLInputElement).checked : field.value;
    return { ...all };
  };

  const labelled = (label: string, field: HTMLElement): HTMLElement => {
    if (label === '') {
      field.setAttribute('aria-label', field.dataset.gadget ?? '');
      return field;
    }
    const wrap = document.createElement('label');
    wrap.className = 'program-view__field';
    const text = document.createElement('span');
    text.className = 'gt-label';
    text.textContent = label;
    wrap.append(text, field);
    return wrap;
  };

  const build = (gadget: Gadget, old: Map<string, Field>, next: Map<string, Field>): HTMLElement => {
    switch (gadget.type) {
      case 'text': {
        const p = document.createElement('p');
        p.textContent = gadget.text;
        return p;
      }
      case 'button': {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--secondary';
        button.textContent = gadget.label;
        button.dataset.gadget = gadget.id;
        button.addEventListener('click', () => onEvent({ type: 'click', id: gadget.id, values: values() }));
        return button;
      }
      case 'input': {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'gt-string';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.dataset.gadget = gadget.id;
        input.value = gadget.value ?? old.get(gadget.id)?.value ?? '';
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') onEvent({ type: 'enter', id: gadget.id, values: values() });
        });
        next.set(gadget.id, input);
        return labelled(gadget.label, input);
      }
      case 'textarea': {
        const area = document.createElement('textarea');
        area.className = 'gt-string program-view__area';
        area.rows = gadget.rows;
        area.spellcheck = false;
        area.dataset.gadget = gadget.id;
        area.value = gadget.value ?? old.get(gadget.id)?.value ?? '';
        next.set(gadget.id, area);
        return labelled(gadget.label, area);
      }
      case 'checkbox': {
        const wrap = document.createElement('label');
        wrap.className = 'program-view__check';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'gt-check';
        box.dataset.gadget = gadget.id;
        const before = old.get(gadget.id);
        box.checked = gadget.checked ?? (before instanceof HTMLInputElement && before.type === 'checkbox' ? before.checked : false);
        next.set(gadget.id, box);
        wrap.append(box, gadget.label);
        return wrap;
      }
      case 'row': {
        const row = document.createElement('div');
        row.className = 'program-view__row';
        row.append(...gadget.children.map((child) => build(child, old, next)));
        return row;
      }
    }
  };

  const set = (gadgets: Gadget[]) => {
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && element.contains(active) ? active.dataset.gadget : undefined;
    const old = fields;
    const next = new Map<string, Field>();
    element.replaceChildren(...gadgets.map((gadget) => build(gadget, old, next)));
    fields = next;
    // The keyboard stays where it was, if that gadget is still there.
    if (focused !== undefined) {
      [...element.querySelectorAll<HTMLElement>('[data-gadget]')].find((el) => el.dataset.gadget === focused)?.focus();
    }
  };

  set(content);
  return {
    element,
    focus() {
      if (!element.contains(document.activeElement)) element.querySelector<HTMLElement>('[data-gadget]')?.focus();
    },
    set,
  };
}
