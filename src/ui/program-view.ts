import type { Gadget, TrackerButton, TrackerGadget, WindowEvent } from '../process';
import { rowNumber, scopeBoxes, trackerCells } from './tracker-model';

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

  /**
   * A tracker: the design system's tracker look around the program's rows and figures. It
   * takes the keyboard as a whole and reports each key; Tab and the keys of the menus pass.
   */
  const buildTracker = (gadget: TrackerGadget): HTMLElement => {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
      const made = document.createElement(tag);
      if (className) made.className = className;
      if (text !== undefined) made.textContent = text;
      return made;
    };
    const root = el('div', 'trk');
    root.tabIndex = 0;
    root.dataset.gadget = gadget.id;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-label', 'Tracker');

    const button = (spec: TrackerButton): HTMLElement => {
      const made = el('button', 'trk__btn', spec.label);
      made.type = 'button';
      made.setAttribute('aria-pressed', String(spec.pressed));
      // A press with the mouse leaves the keyboard in the pattern.
      made.addEventListener('mousedown', (event) => event.preventDefault());
      made.addEventListener('click', () => onEvent({ type: 'click', id: spec.id, values: values() }));
      return made;
    };
    const lcd = el('div', 'trk__lcd trk__lcd--stack');
    for (const figure of gadget.lcd) {
      const line = el('span', '', `${figure.label} `);
      line.append(el('b', '', figure.value));
      lcd.append(line);
    }
    const controls = el('div', 'trk__controls');
    controls.append(...gadget.controls.map(button));
    const menu = el('div', 'trk__menu');
    menu.append(...gadget.menu.map(button));
    const panel = el('div', 'trk__panel');
    panel.append(lcd, controls, menu);

    const status = el('div', 'trk__status');
    gadget.status.forEach((text, index) => {
      status.append(el('span', index === gadget.status.length - 1 ? 'fill' : '', text));
    });

    const rows = el('ol', 'trk__rows');
    gadget.rows.forEach((text, index) => {
      const row = el('li', 'trk__row');
      const number = gadget.first + index;
      if (text === '' || number < 0) {
        row.append(el('span', '', ' '));
      } else {
        if (number % 4 === 0) row.classList.add('trk__row--beat');
        if (index === gadget.current) row.classList.add('trk__row--current');
        row.append(el('span', '', rowNumber(number)));
        const cursor = gadget.cursor?.row === index ? gadget.cursor : undefined;
        for (const segments of trackerCells(text, cursor)) {
          const cell = el('span', '');
          for (const segment of segments) {
            const classes = [segment.kind === 'note' ? 'n' : segment.kind === 'effect' ? 'e' : '', segment.cursor ? 'trk__cursor' : ''];
            cell.append(el('span', classes.filter(Boolean).join(' '), segment.text));
          }
          row.append(cell);
        }
        row.addEventListener('pointerdown', (event) => {
          const cell = event.target instanceof Element ? event.target.closest('.trk__row > span') : null;
          onEvent({ type: 'pick', id: gadget.id, row: index, cell: cell ? [...row.children].indexOf(cell) : 0, values: values() });
        });
      }
      rows.append(row);
    });
    const pattern = el('div', 'trk__pattern');
    pattern.style.height = `${gadget.rows.length * 18 + 4}px`;
    pattern.append(rows);

    const scope = el('div', 'trk__scope');
    for (const levels of scopeBoxes(gadget.scope)) {
      const box = el('div', '');
      for (const level of levels) {
        const bar = el('i', '');
        bar.style.setProperty('--lvl', `${level}%`);
        box.append(bar);
      }
      scope.append(box);
    }

    root.addEventListener('keydown', (event) => {
      if (event.target !== root || event.key === 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      onEvent({ type: 'key', id: gadget.id, key: event.key.slice(0, 20), code: event.code.slice(0, 20), shift: event.shiftKey, values: values() });
    });
    root.append(panel, status, pattern, scope);
    return root;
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
      case 'tracker':
        return buildTracker(gadget);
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
