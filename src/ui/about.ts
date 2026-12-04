import type { FileSystem } from '../fs';

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The content of the About window. `onOk` runs when its button is pressed. */
export function createAboutView(fs: FileSystem, onOk: () => void): { element: HTMLElement; focus(): void } {
  const element = document.createElement('div');
  element.className = 'about';
  element.innerHTML = `
    <div class="about__title"><span class="about__name">Browser OS</span><span class="badge">0.1</span></div>
    <p>A sandboxed desktop that runs entirely in your browser. Files live in this browser, on this device only.</p>
    <table class="about__disks"><thead><tr><th scope="col">Disk</th><th scope="col">Used</th><th scope="col">Free</th></tr></thead><tbody></tbody></table>
    <div class="about__actions"><button class="btn btn--primary" type="button">Ok</button></div>`;

  const rows = element.querySelector('tbody')!;
  for (const volume of fs.volumes()) {
    const row = rows.insertRow();
    for (const text of [`${volume.name}:`, megabytes(volume.used), megabytes(volume.free)]) {
      row.insertCell().textContent = text;
    }
  }

  const ok = element.querySelector('button')!;
  ok.addEventListener('click', onOk);
  return { element, focus: () => ok.focus() };
}
