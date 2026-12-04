export interface EditorView {
  readonly element: HTMLElement;
  /** The text as it stands in the window. */
  readonly text: string;
  focus(): void;
}

export interface EditorOptions {
  /** Called after every change to the text. */
  onInput(): void;
  /** Called for Ctrl+S, or Cmd+S on a Mac. */
  onSave(): void;
}

/** The inside of a text editor window: one plain text area. */
export function createEditorView(text: string, options: EditorOptions): EditorView {
  const element = document.createElement('textarea');
  element.className = 'editor';
  element.spellcheck = false;
  element.setAttribute('aria-label', 'Text');
  element.value = text;

  element.addEventListener('input', options.onInput);
  element.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyS') {
      event.preventDefault(); // not the browser's "save page"
      options.onSave();
    }
  });

  return {
    element,
    get text() {
      return element.value;
    },
    focus: () => element.focus(),
  };
}
