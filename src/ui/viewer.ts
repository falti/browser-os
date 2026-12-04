/** The inside of a window that shows a text file. It can be scrolled, not edited. */
export function createTextView(text: string): { element: HTMLElement; focus(): void } {
  const element = document.createElement('pre');
  element.className = 'viewer';
  element.tabIndex = 0;
  element.textContent = text;
  return { element, focus: () => element.focus() };
}
