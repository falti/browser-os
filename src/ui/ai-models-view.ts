import { AiError, megabytes, type Ai, type AiModel } from '../ai';

export interface AiModelsView {
  readonly element: HTMLElement;
  focus(): void;
  /** Ends the subscription to the AI service; call when the window closes. */
  dispose(): void;
}

/**
 * The inside of the AI Models window: the models the system offers, with what each is and
 * costs, and buttons to install (download), cancel, use and remove them.
 */
export function createAiModelsView(ai: Ai): AiModelsView {
  const element = document.createElement('div');
  element.className = 'ai-models';
  element.innerHTML = `
    <p>Language models run on this computer, in WebAssembly. Each is downloaded once from Hugging Face and kept in this browser. The bigger, the better it follows a request and the slower it answers.</p>
    <p class="error" role="alert" hidden></p>
    <div class="ai-models__list"></div>`;
  const problem = element.querySelector<HTMLElement>('.error')!;
  const list = element.querySelector<HTMLElement>('.ai-models__list')!;

  const complain = (e: unknown) => {
    if (e instanceof AiError && e.code === 'stopped') return;
    problem.textContent = e instanceof Error ? e.message : String(e);
    problem.hidden = false;
  };
  const attempt = (action: () => Promise<void> | void) => {
    problem.hidden = true;
    try {
      void Promise.resolve(action()).catch(complain);
    } catch (e) {
      complain(e);
    }
  };

  const button = (label: string, primary: boolean, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${primary ? 'btn--primary' : 'btn--secondary'}`;
    b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };

  /** One model's card; `update()` brings it in line with the service without rebuilding it. */
  const card = (model: AiModel) => {
    const section = document.createElement('section');
    section.className = 'ai-model';
    section.innerHTML = `
      <div class="ai-model__head"><span class="ai-model__name"></span><span class="badge" hidden>In use</span></div>
      <p class="ai-model__summary"></p>
      <p class="ai-model__facts"></p>
      <div class="ai-model__progress" hidden><div class="gt-prop"><div class="gt-prop__knob"></div></div><span></span></div>
      <div class="ai-model__actions"></div>`;
    section.querySelector('.ai-model__name')!.textContent = model.name;
    section.querySelector('.ai-model__summary')!.textContent = model.summary;
    section.querySelector('.ai-model__facts')!.textContent = `${model.parameters} parameters, ${megabytes(model.bytes)}, ${model.licence}`;
    const badge = section.querySelector<HTMLElement>('.badge')!;
    const progress = section.querySelector<HTMLElement>('.ai-model__progress')!;
    const knob = progress.querySelector<HTMLElement>('.gt-prop__knob')!;
    const figure = progress.querySelector('span')!;
    const actions = section.querySelector<HTMLElement>('.ai-model__actions')!;
    const install = button(`Install (${megabytes(model.bytes)})`, true, () => attempt(() => ai.install(model.id)));
    const cancel = button('Cancel', false, () => ai.cancel(model.id));
    const use = button('Use', true, () => attempt(() => ai.use(model.id)));
    const remove = button('Remove', false, () => attempt(() => ai.remove(model.id)));
    actions.append(install, cancel, use, remove);
    let shown = '';

    const update = () => {
      const state = ai.state(model.id);
      const active = ai.active()?.id === model.id && state.kind === 'installed';
      badge.hidden = !active;
      progress.hidden = state.kind !== 'downloading';
      if (state.kind === 'downloading') {
        const share = state.total > 0 ? Math.min(1, state.loaded / state.total) : 0;
        knob.style.width = `${Math.round(share * 100)}%`;
        figure.textContent = `${megabytes(state.loaded)} of ${megabytes(state.total)}`;
      }
      // The buttons change only with the kind of state, so that a click is not lost to a redraw.
      const now = `${state.kind}:${active}`;
      if (now === shown) return;
      const focused = actions.contains(document.activeElement);
      shown = now;
      install.hidden = state.kind !== 'absent';
      cancel.hidden = state.kind !== 'downloading';
      use.hidden = state.kind !== 'installed' || active;
      remove.hidden = state.kind !== 'installed';
      if (focused) [...actions.children].find((b): b is HTMLButtonElement => !(b as HTMLElement).hidden)?.focus();
    };
    update();
    return { section, update };
  };

  const cards = ai.models.map(card);
  list.append(...cards.map((c) => c.section));
  const update = () => cards.forEach((c) => c.update());
  const unsubscribe = ai.subscribe(update);
  // What the browser really holds may differ from what was remembered.
  ai.refresh().catch(complain);

  return {
    element,
    focus: () => list.querySelector<HTMLButtonElement>('button:not([hidden])')?.focus(),
    dispose: unsubscribe,
  };
}
