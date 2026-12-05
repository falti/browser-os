import type { FileSystem } from '../fs';
import { freeSize, percentFull, usedSize } from './disk-usage';

export interface AboutView {
  readonly element: HTMLElement;
  focus(): void;
  /** Reads the disks again. */
  refresh(): void;
}

/** The content of the About window. `onOk` runs when its button is pressed. */
export function createAboutView(fs: FileSystem, machine: string, onOk: () => void): AboutView {
  const element = document.createElement('div');
  element.className = 'about';
  element.innerHTML = `
    <div class="about__title"><span class="about__name">Browser OS</span><span class="badge">0.1</span></div>
    <p>A sandboxed desktop that runs entirely in your browser. Files live in this browser, on this device only.</p>
    <p>Machine: <span class="about__machine"></span></p>
    <p>The source is on GitHub: <a class="about__link" href="https://github.com/falti/browser-os" target="_blank" rel="noopener noreferrer">github.com/falti/browser-os</a></p>
    <table class="about__disks"><thead><tr><th scope="col">Disk</th><th scope="col">Size</th><th scope="col">Used</th><th scope="col">Free</th><th scope="col">Full</th></tr></thead><tbody></tbody></table>
    <div class="about__actions"><button class="btn btn--primary" type="button">Ok</button></div>`;

  element.querySelector('.about__machine')!.textContent = machine;
  const rows = element.querySelector('tbody')!;
  const refresh = () => {
    rows.replaceChildren();
    for (const volume of fs.volumes()) {
      const row = rows.insertRow();
      const cells = [
        `${volume.name}:`,
        freeSize(volume.capacity),
        usedSize(volume.used),
        freeSize(volume.free),
        percentFull(volume),
      ];
      for (const text of cells) row.insertCell().textContent = text;
    }
  };
  refresh();

  const ok = element.querySelector('button')!;
  ok.addEventListener('click', onOk);
  return { element, focus: () => ok.focus(), refresh };
}
