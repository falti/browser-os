import { highlight, type Language } from './highlight';

export interface EditorView {
  readonly element: HTMLElement;
  /** The text as it stands in the window. */
  readonly text: string;
  /** The language the text is coloured as, or null for plain text. */
  setLanguage(language: Language | null): void;
  focus(): void;
}

export interface EditorOptions {
  /** Called after every change to the text. */
  onInput(): void;
  /** Called for Ctrl+S, or Cmd+S on a Mac. */
  onSave(): void;
  language?: Language | null;
}

/** A longer text than this is not coloured: it would be painted anew with every key. */
const MAX_PAINTED = 200_000;

/**
 * The inside of a text editor window: one plain text area.
 *
 * A text area cannot colour its text. For a text in a known language its letters are therefore
 * made invisible, and the same text is painted in colours behind it, letter under letter:
 * same font, same padding, no wrapping, and moved along as the text area scrolls. Typing,
 * selecting and undo stay the text area's own. The painted text is put in as text.
 */
export function createEditorView(text: string, options: EditorOptions): EditorView {
  const element = document.createElement('div');
  element.className = 'editor-view';

  const paint = document.createElement('pre');
  paint.className = 'editor-paint';
  paint.setAttribute('aria-hidden', 'true');
  const sheet = document.createElement('code');
  paint.append(sheet);

  const area = document.createElement('textarea');
  area.className = 'editor';
  area.spellcheck = false;
  area.wrap = 'off';
  area.setAttribute('aria-label', 'Text');
  area.value = text;
  // A file opens at its beginning, not at its end.
  area.setSelectionRange(0, 0);
  element.append(paint, area);

  let language = options.language ?? null;

  const follow = () => {
    sheet.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
  };

  function draw(): void {
    const painted = language !== null && area.value.length <= MAX_PAINTED;
    area.classList.toggle('editor--painted', painted);
    paint.hidden = !painted;
    if (!painted) {
      sheet.replaceChildren();
      return;
    }
    const parts: (Node | string)[] = [];
    for (const span of highlight(area.value, language!)) {
      if (span.kind === null) parts.push(span.text);
      else {
        const part = document.createElement('span');
        part.className = `syntax-${span.kind}`;
        part.textContent = span.text;
        parts.push(part);
      }
    }
    sheet.replaceChildren(...parts);
    follow();
  }

  area.addEventListener('input', () => {
    draw();
    options.onInput();
  });
  area.addEventListener('scroll', follow);
  area.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyS') {
      event.preventDefault(); // not the browser's "save page"
      options.onSave();
    }
  });

  draw();

  return {
    element,
    get text() {
      return area.value;
    },
    setLanguage(next) {
      if (next === language) return;
      language = next;
      draw();
    },
    focus: () => area.focus(),
  };
}
