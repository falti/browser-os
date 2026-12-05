import { Ai, AiError, installedModels, megabytes } from '../ai';
import { factoryReset } from '../boot';
import { DEFAULT_MACHINE, hypervisorAddress } from '../storage/machine';
import { listMachines, readMachine } from '../storage/machines';
import { Compiler } from '../compiler';
import { createCompilerWorker } from '../compiler/browser-worker';
import { FsError, resolvePath, type FileSystem } from '../fs';
import { createSandbox, pipeOf, ProcessTable, startProcess, STATE_NAMES, type ProcessEntry, type ProcessInfo, type ProcessKind } from '../process';
import { STARTUP_SEQUENCE } from '../seed';
import { MemoryBackend, type StorageBackend } from '../storage/backend';
import { SysLog } from '../syslog';
import { buildDoRequest, carryOut, chatSystemPrompt, formatDate, quote, Shell, ShellError } from '../shell';
import { decodePcm, Sound, SoundError } from '../sound';
import { NetError, Network, ping, talk, type Connection } from '../net';
import { isWasm } from '../wasm/listing';
import { createAboutView, type AboutView } from './about';
import { createConnectView, type ConnectView } from './connect-view';
import { createAiModelsView } from './ai-models-view';
import { createChatView } from './chat-view';
import { diskSummary } from './disk-usage';
import {
  baseName,
  childPath,
  dropAction,
  isProgram,
  isSound,
  duplicate,
  listDrawer,
  movedPath,
  nameProblem,
  parentPath,
  samePath,
  topLevel,
  type DrawerEntry,
} from './drawer-model';
import { createDrawerView, type DrawerView } from './drawer-view';
import { createEditorView } from './editor';
import { languageOf } from './highlight';
import { createHexView } from './hex-view';
import { createIcon, IconSelection, type IconTarget } from './icon';
import { enableLasso, type LassoItem } from './lasso';
import { createLogView } from './log-view';
import { mountMenuBar, type Menu } from './menu';
import { createProgramView } from './program-view';
import { ProgramWindows, type SurfaceOpener } from './program-windows';
import { createRequester, type RequesterOptions } from './requester';
import { createProcessView } from './process-view';
import { createShellView, type ProgramIO } from './shell-view';
import { emptyTrash, isInTrash, isTrashDrawer, listTrash, moveToTrash, TRASH_TARGET } from './trash';
import { WindowManager, type ManagedWindow } from './window-manager';
import { windowKey, WindowMemory, type SavedWindow } from './window-memory';

/** Also what stops a Startup-Sequence that says "newshell" from opening windows forever. */
const MAX_SHELLS = 8;

/** The language models the other machines of this browser have installed. Never rejects. */
async function modelsOfOtherMachines(machine: string): Promise<Set<string>> {
  const keep = new Set<string>();
  try {
    for (const other of await listMachines()) {
      if (other === machine) continue;
      for (const id of installedModels((await readMachine(other)).get('bos:ai'))) keep.add(id);
    }
  } catch {
    // Unknown: better keep every file than delete one another machine needs.
    return new Set(['*']);
  }
  return keep;
}

/**
 * Builds the screen: the title bar with its menus, the desktop with its icons, and the windows
 * that were open the last time, or a first Shell. `store` is where the places of windows are
 * remembered; by default they are forgotten with the page. `log` is the system log the window
 * system and the Shells report to and the System Log window shows. `restart` starts the whole
 * system again (the page reloads); a factory reset needs it. `sound` is the sound system the
 * Shells, the programs and the Workbench's own beep use; by default one that is never heard.
 * `machine` is the name of the machine this is, shown in the About window, and `net` its
 * network, which `net`, `ping` and `talk` use; by default one that reaches this machine only.
 */
export function mountDesktop(
  root: HTMLElement,
  fs: FileSystem,
  store: StorageBackend = new MemoryBackend(),
  log: SysLog = new SysLog(),
  restart: () => void = () => {},
  sound: Sound = new Sound({ store, log }),
  machine = DEFAULT_MACHINE,
  net: Network = new Network(machine, { log }),
): void {
  root.className = 'wb-screen desktop';
  root.innerHTML = `
    <div class="screenbar"></div>
    <main class="desktop__area"><div class="wb-icons desktop__icons"></div></main>`;
  const area = root.querySelector<HTMLElement>('.desktop__area')!;
  const memory = new WindowMemory(store);
  /** True once the store was wiped for a factory reset: nothing is saved or redrawn any more. */
  let resetting = false;
  /** True while the last session's windows are being opened again; nothing is saved meanwhile. */
  let restoring = true;
  /** The remembered window that is being opened again just now. */
  let reopening: SavedWindow | null = null;
  const windows = new WindowManager(area, () => remember(), log);
  /** One for the whole desktop, so that every Shell finds the compiler loaded already. */
  const compiler = new Compiler(fs, createCompilerWorker, { log });
  /** The language model; its engine (wllama) is loaded the first time a model is needed. */
  const ai = new Ai(store, () => import('../ai/wllama-engine').then((m) => m.createWllamaEngine(log)), { log });
  /** Where a window of this description goes: the place it had the last time, if any. */
  const placeOf = (win: SavedWindow) => ({ ...memory.rect(windowKey(win)), zoomed: reopening?.zoomed ?? false });
  const selection = new IconSelection();

  /** Process numbers in use; a closed Shell's number is handed out again, as on the Amiga. */
  const processes = new Set<number>();
  /** Everything that runs: the Workbench, each Shell, and what runs in them. */
  const processTable = new ProcessTable({ log });
  // The Workbench is the first process, as long as the page lives; nothing can stop it.
  processTable.start({ kind: 'workbench', command: 'Workbench', shell: 0 });

  const shells = new Map<ManagedWindow, { shell: Shell; process: number; entry: ProcessEntry }>();
  /** What a Shell shows as its command in the process table: where it is. */
  const shellCommand = (cwd: string) => `Shell ${cwd}`;

  /** A network error from `ping` or `talk` as the Shell's message. */
  const netCall = <T,>(command: string, start: () => T): T => {
    try {
      return start();
    } catch (e) {
      if (e instanceof NetError) throw new ShellError(`${command}: ${e.message}`);
      throw e;
    }
  };

  /**
   * Opens a Shell window, or returns false when there are too many already. `like` asks for
   * a process number (given if it is free) and a start directory (used if it still exists),
   * and may name a command line the new Shell runs first, shown as if typed.
   */
  const openShell = (like: { process?: number; cwd?: string; run?: string } = {}): boolean => {
    if (processes.size >= MAX_SHELLS) return false;
    let process = like.process !== undefined && !processes.has(like.process) ? like.process : 1;
    while (processes.has(process)) process++;
    processes.add(process);
    const isDrawer = (path: string) => fs.exists(path) && fs.stat(path).type === 'dir';
    const cwd = like.cwd !== undefined && isDrawer(like.cwd) ? like.cwd : 'Work:';

    // The Shell itself is a process: waiting for a command line, or for what runs in it.
    const shellEntry = processTable.start({ kind: 'shell', command: shellCommand(cwd), shell: process });
    let idle = shellEntry.wait('input');
    /** Something runs in the Shell; returns what to call when it is over (more calls do nothing). */
    const busy = () => {
      idle();
      const child = shellEntry.wait('child');
      let over = false;
      return () => {
        if (over) return;
        over = true;
        child();
        idle = shellEntry.wait('input');
      };
    };

    let win: ManagedWindow | undefined;
    /**
     * Lends the window to something that runs on, as `view.runProgram` does, and keeps it in
     * the process table meanwhile. The entry goes when the window hears of the end, and is
     * stopped the way Ctrl+C stops it, so `kill` and the Process Monitor clean up alike.
     */
    const lend = (kind: ProcessKind, command: string, start: (io: ProgramIO, entry: ProcessEntry) => { kill(reason?: string): void }) =>
      view.runProgram((io) => {
        const entry = processTable.start({ kind, command, shell: process });
        const free = busy();
        const counted: ProgramIO = {
          ...io,
          print: (text) => {
            entry.printed(text.split('\n').length);
            io.print(text);
          },
          write: (text) => {
            const ends = text.split('\n').length - 1;
            if (ends > 0) entry.printed(ends);
            io.write(text);
          },
          exit: (error, then) => {
            entry.end(error);
            free();
            io.exit(error, then);
          },
        };
        let handle;
        try {
          handle = start(counted, entry);
        } catch (e) {
          entry.end(e instanceof Error ? e.message : String(e));
          free();
          throw e;
        }
        entry.setStopper((reason) => handle.kill(reason));
        return handle;
      });
    const shell = new Shell(fs, {
      cwd,
      process,
      log,
      host: {
        sound,
        processes: {
          // The Shell that asks is carrying out the command that asks, `ps` itself: it shows so.
          list: () =>
            processTable.list().map((p) =>
              p.pid === shellEntry.pid && p.state === 'input' && shell.current !== null
                ? { ...p, state: STATE_NAMES.running, command: `${shellCommand(shell.cwd)}> ${shell.current}` }
                : { ...p, state: STATE_NAMES[p.state] },
            ),
          kill: (pid) => {
            const target = processTable.get(pid);
            if (!target) return false;
            if (target.kind === 'workbench') throw new ShellError(`kill: ${pid}: The Workbench cannot be stopped`);
            // Only a program's own system() call (or a `do`) reaches here while this Shell
            // runs something; it is stopped once that call is over, not in the middle of it.
            if (target.shell === process) queueMicrotask(() => processTable.kill(pid));
            else processTable.kill(pid);
            return true;
          },
        },
        net: { machine: net.machine, links: () => net.linkKinds(), ports: () => net.openPorts() },
        // Both have the window as a program would; Ctrl+C stops them.
        ping: (target, count) =>
          lend('ping', `ping ${target} ${count}`, (io, entry) => {
            const running = netCall('ping', () => ping(net, target, { count, print: io.print }));
            const waiting = entry.wait('net');
            void running.done.then((ok) => {
              waiting();
              io.exit(ok ? undefined : `ping: No answer from ${target}`);
            });
            return {
              kill: (reason) => {
                io.exit(reason);
                running.stop();
              },
            };
          }),
        talk: (target) =>
          lend('talk', `talk ${target}`, (io, entry) => {
            const running = netCall('talk', () =>
              talk(net, target, {
                print: io.print,
                input: (prompt) => {
                  const answered = entry.wait('input');
                  return io.input(prompt).then((line) => (answered(), line));
                },
              }),
            );
            return {
              kill: (reason) => {
                running.stop();
                io.exit(reason);
              },
            };
          }),
        newShell: () => {
          if (!openShell()) throw new ShellError('Too many Shells');
        },
        exit: () => win?.close(),
        edit: (path) => openEditor(path),
        hex: (path) => openHexEditor(path),
        // The compiler has the window as a program would: its messages show as they come
        // and Ctrl+C stops it.
        compile: (source, output) =>
          lend('compile', `${/\.wat$/i.test(source) ? 'assemble' : 'compile'} ${source}`, (io) =>
            compiler.start({
              source,
              output,
              print: io.print,
              onExit: (error) => {
                io.exit(error);
                update();
              },
            }),
          ),
        ai: {
          list: () =>
            ai.models.map((model) => {
              const state = ai.state(model.id);
              return {
                id: model.id,
                name: model.name,
                size: megabytes(model.bytes),
                licence: model.licence,
                state:
                  state.kind === 'downloading'
                    ? `downloading ${Math.floor((100 * state.loaded) / Math.max(1, state.total))}%`
                    : state.kind === 'installed'
                      ? 'installed'
                      : 'not installed',
                active: state.kind === 'installed' && ai.active()?.id === model.id,
              };
            }),
        },
        // An answer has the window as a program would: it shows as it comes, Ctrl+C stops it.
        ask: (messages) =>
          lend('ask', `ask ${messages[messages.length - 1]?.content ?? ''}`, (io, entry) => {
            let answer;
            try {
              answer = ai.ask({ messages, maxTokens: 512 }, { onText: io.write, onNotice: io.print });
            } catch (e) {
              if (e instanceof AiError) throw new ShellError(`ask: ${e.message}`);
              throw e;
            }
            const thought = entry.wait('ai');
            answer.done.then(
              () => (thought(), io.exit()),
              (e: unknown) => (thought(), io.exit(e instanceof Error ? e.message : String(e))),
            );
            return { kill: (reason) => answer.stop(reason) };
          }),
        // Plain words become command lines: the model's answer is held to them by a grammar,
        // and they run in this Shell while the window is still lent to the `do`.
        do: (request, { confirm }) =>
          lend('do', `do ${request}`, (io, entry) => {
            const { messages, grammar } = buildDoRequest(fs, shell.cwd, request);
            let text = '';
            let answer;
            try {
              answer = ai.ask({ messages, grammar, maxTokens: 160, temperature: 0.1 }, { onText: (t) => (text += t), onNotice: io.print });
            } catch (e) {
              if (e instanceof AiError) throw new ShellError(`do: ${e.message}`);
              throw e;
            }
            const doIO = {
              echo: io.echo,
              print: io.print,
              confirm: (q: string) => {
                const answered = entry.wait('input');
                return io.input(q).then((a) => (answered(), /^y/i.test(a.trim())));
              },
            };
            const thought = entry.wait('ai');
            answer.done
              .finally(thought)
              .then(() => carryOut(shell, text, doIO, { confirm }))
              .then(
                ({ error, rest }) => {
                  io.exit(error, rest);
                  update();
                },
                (e: unknown) => io.exit(e instanceof Error ? e.message : String(e)),
              );
            return {
              kill: (reason) => {
                answer.stop(reason);
                io.exit(reason); // also while it waits for a yes or no
              },
            };
          }),
        runProgram: (path, source, args, pipe) =>
          lend(typeof source === 'string' ? 'js' : 'wasm', [path, ...args.map((arg) => (/^[^\s"*;]+$/.test(arg) ? arg : quote(arg)))].join(' '), (io, entry) => {
            // The table counts the program's windows as they open and close, by whoever.
            const programWindows: ProgramWindows = new ProgramWindows((spec, onEvent, onClosed) =>
              openProgramWindow(spec, onEvent, () => {
                onClosed();
                entry.setWindows(programWindows.count);
              }),
            );
            const clientSound = sound.client(baseName(path));
            const programSound = {
              ...clientSound,
              play: (...tune: Parameters<typeof clientSound.play>) => {
                const over = entry.sounding(tune[1]);
                const played = clientSound.play(...tune);
                played.then(over, over);
                return played;
              },
            };
            const programAi = ai.client();
            return startProcess({
              name: path,
              source,
              args,
              env: {
                fs,
                cwd: shell.cwd,
                print: io.print,
                input: io.input,
                system: (line) => shell.runCommand(line),
                windows: programWindows,
                sound: programSound,
                ai: programAi,
                name: baseName(path),
                processes: () => processTable.list(),
                pid: entry.pid,
                pipe: pipe && pipeOf(pipe.input, pipe.write),
              },
              monitor: {
                call: (name, callArgs) => {
                  const done = entry.call(name, callArgs);
                  return () => {
                    done();
                    entry.setWindows(programWindows.count);
                  };
                },
              },
              sandbox: createSandbox,
              onExit: (error) => {
                // A program's windows and its sound go with it.
                programWindows.closeAll();
                programSound.dispose();
                programAi.dispose();
                io.exit(error);
                update();
              },
              log,
            });
          }),
      },
    });
    const view = createShellView(shell, { onCommand: update });
    win = windows.open({
      title: 'Shell',
      content: view.element,
      width: 720,
      height: 440,
      ...placeOf({ kind: 'shell', process }),
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        processes.delete(process);
        shellEntry.end();
        if (win) shells.delete(win);
      },
    });
    shells.set(win, { shell, process, entry: shellEntry });
    // Stopping the Shell's process closes its window, as endshell does; what runs in it stops too.
    shellEntry.setStopper(() => win?.close());
    if (fs.exists(STARTUP_SEQUENCE)) view.run(`execute "${STARTUP_SEQUENCE}"`);
    if (like.run !== undefined) view.run(like.run, true);
    return true;
  };

  /** Plays a recording (an 8SVX or WAV file); one that cannot be read is said so in a requester. */
  const playSoundFile = (path: string) =>
    attempt(() => {
      try {
        void sound.playSample(decodePcm(fs.readBytes(path)), { owner: baseName(path) });
      } catch (e) {
        if (!(e instanceof SoundError)) throw e;
        tell('Play', `${baseName(path)}: ${e.message}`);
      }
    });

  /**
   * Starts a program the Workbench way: in a Shell window of its own, whose directory is the
   * drawer the program lies in. The Shell stays when the program has ended.
   */
  const runProgramFile = (path: string) => {
    const started = openShell({ cwd: parentPath(path) ?? undefined, run: `run ${quote(baseName(path))}` });
    if (!started) tell('Run', `Too many Shells are open to start ${baseName(path)}. Close one and try again.`);
  };

  /**
   * Puts a program's window on the screen. It is an ordinary window: the user can move it
   * and close it, whatever the program wants. It is not remembered across sessions.
   */
  const openProgramWindow: SurfaceOpener = (spec, onEvent, onClosed) => {
    const view = createProgramView(spec.content, onEvent);
    const win = windows.open({
      title: spec.title,
      content: view.element,
      width: spec.width,
      height: spec.height,
      onFocus: view.focus,
      onClose: onClosed,
    });
    return { setContent: view.set, setTitle: (title) => win.setTitle(title), close: () => win.close() };
  };

  /** The About window; asking again brings the open one to the front. */
  let about: { win: ManagedWindow; view: AboutView } | undefined;
  const openAbout = () => {
    if (about) {
      about.win.activate();
      return;
    }
    const view = createAboutView(fs, machine, () => about?.win.close());
    const win = windows.open({
      title: 'About',
      content: view.element,
      width: 440,
      height: 440,
      ...placeOf({ kind: 'about' }),
      onFocus: view.focus,
      onClose: () => {
        about = undefined;
      },
    });
    about = { win, view };
  };

  /** The connections to machines in other browsers, over WebRTC; they end with the page. */
  const connections = new Set<Connection>();
  /** The Connect window, where those are made; there is only one, and it is not remembered. */
  let connect: { win: ManagedWindow; view: ConnectView } | undefined;
  const openConnect = () => {
    if (connect) {
      connect.win.activate();
      return;
    }
    const view = createConnectView({
      machine,
      connections: () => [...connections],
      onConnected: (connection) => {
        connections.add(connection);
        net.attach(connection.link);
        log.info('net', `Connected with ${connection.remote} in another browser`);
        connection.onClosed = () => {
          connections.delete(connection);
          net.detach(connection.link);
          log.info('net', `Connection with ${connection.remote} ended`);
          connect?.view.refresh();
        };
      },
      copy: (text) => navigator.clipboard.writeText(text),
    });
    const width = 520;
    const height = 600;
    const win = windows.open({
      title: 'Connect',
      content: view.element,
      width,
      height,
      x: Math.max(0, (area.clientWidth - width) / 2),
      y: 16,
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        connect = undefined;
      },
    });
    connect = { win, view };
  };

  /** The AI Models window, where language models are installed; there is only one. */
  let aiModels: ManagedWindow | undefined;
  const openAiModels = () => {
    if (aiModels) {
      aiModels.activate();
      return;
    }
    const view = createAiModelsView(ai);
    aiModels = windows.open({
      title: 'AI Models',
      content: view.element,
      width: 560,
      height: 520,
      ...placeOf({ kind: 'ai-models' }),
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        aiModels = undefined;
      },
    });
  };

  /** The Chat window, a conversation with the language model; there is only one. */
  let chat: ManagedWindow | undefined;
  const openChat = () => {
    if (chat) {
      chat.activate();
      return;
    }
    const view = createChatView(ai, openAiModels, (question) => chatSystemPrompt(fs, question));
    chat = windows.open({
      title: 'Chat',
      content: view.element,
      width: 560,
      height: 440,
      ...placeOf({ kind: 'chat' }),
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        chat = undefined;
      },
    });
  };

  /** The System Log window shows what the system reports, as it happens; there is only one. */
  let syslog: ManagedWindow | undefined;
  const openSysLog = () => {
    if (syslog) {
      syslog.activate();
      return;
    }
    const view = createLogView(log);
    syslog = windows.open({
      title: 'System Log',
      content: view.element,
      width: 760,
      height: 320,
      ...placeOf({ kind: 'syslog' }),
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        syslog = undefined;
      },
    });
  };

  /** The Process Monitor window: what runs, kept up to date, with a way to stop it; there is only one. */
  let procmon: ManagedWindow | undefined;
  const openProcessMonitor = () => {
    if (procmon) {
      procmon.activate();
      return;
    }
    const view = createProcessView(processTable, stopProcess);
    procmon = windows.open({
      title: 'Process Monitor',
      content: view.element,
      width: 640,
      height: 280,
      ...placeOf({ kind: 'processes' }),
      onFocus: view.focus,
      onClose: () => {
        view.dispose();
        procmon = undefined;
      },
    });
  };

  /** Asks, then stops a process as Ctrl+C in its Shell would; a Shell's window closes. */
  const stopProcess = (target: ProcessInfo) => {
    if (target.kind === 'workbench') {
      tell('Stop Process', 'The Workbench cannot be stopped.');
      return;
    }
    ask('Stop Process', {
      text:
        target.kind === 'shell'
          ? `Close Shell ${target.shell} (process ${target.pid})? Whatever runs in it stops too.`
          : `Stop process ${target.pid} in Shell ${target.shell}, ${target.command}?`,
      ok: 'Stop',
      cancel: 'Cancel',
      onOk: () => {
        processTable.kill(target.pid);
      },
    });
  };

  /** Opens a requester in the middle of the desktop. It closes on Cancel, or when onOk has no complaint. */
  const ask = (title: string, options: Omit<RequesterOptions, 'onCancel'>) => {
    let win: ManagedWindow | undefined;
    const view = createRequester({
      ...options,
      onOk: (value) => {
        let problem: string | void;
        try {
          problem = options.onOk(value);
        } catch (e) {
          if (!(e instanceof FsError)) throw e;
          problem = e.message;
        }
        if (problem) return problem;
        win?.close();
        update();
      },
      onCancel: () => win?.close(),
    });
    const width = 400;
    const height = options.value === undefined ? 200 : 232;
    win = windows.open({
      title,
      content: view.element,
      width,
      height,
      x: Math.max(0, (area.clientWidth - width) / 2),
      y: Math.max(0, (area.clientHeight - height) / 3),
      onFocus: view.focus,
    });
  };

  /** Says that something went wrong, with the system's beep, as the Amiga did. */
  const tell = (title: string, text: string) => {
    sound.beep();
    ask(title, { text, onOk: () => {} });
  };

  /** Runs something that reads the disks; a failure is shown in a requester. */
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
      tell('Workbench', e.message);
    }
  };

  /** The open drawer windows. */
  const drawers = new Map<ManagedWindow, DrawerView>();

  /** Opens the window of a drawer; a drawer that is open already comes to the front. */
  const openDrawer = (path: string) =>
    attempt(() => {
      const real = fs.realPath(path);
      for (const [win, view] of drawers) {
        if (samePath(view.path, real)) {
          win.activate();
          return;
        }
      }
      const view = createDrawerView(() => listDrawer(fs, real), real, selection, drawerHandlers);
      const win = windows.open({
        title: real,
        content: view.element,
        width: 440,
        height: 280,
        ...placeOf({ kind: 'drawer', path: real }),
        onFocus: view.focus,
        onClose: () => drawers.delete(win),
      });
      drawers.set(win, view);
    });

  /** A file in an editor window: a text, or with the hex editor the bytes of any file. */
  interface Editor {
    kind: 'editor' | 'hex';
    view: { element: HTMLElement; focus(): void };
    /** Where the file is kept, or null for a text that was never saved. */
    path: string | null;
    /** True when what the window shows is not what the disk holds. */
    changed(): boolean;
    /** Writes what the window shows to `path`. */
    store(path: string): void;
    /** Told when the file has another path: after Save as, a move or a rename. */
    moved?(path: string): void;
  }
  const editors = new Map<ManagedWindow, Editor>();
  const isChanged = (editor: Editor) => editor.changed();
  const editorName = (editor: Editor) => (editor.path ? baseName(editor.path) : 'Unnamed');
  const editorTitle = (editor: Editor) => editorName(editor) + (isChanged(editor) ? ' *' : '');

  /** Brings the window that has `path` open to the front. A file has one window, text or hex. */
  const showOpen = (path: string): boolean => {
    for (const [win, editor] of editors) {
      if (editor.path && samePath(editor.path, path)) {
        win.activate();
        return true;
      }
    }
    return false;
  };

  /** Puts an editor in a window of its own, which asks before it closes with changes. */
  const openEditorWindow = (editor: Editor, size: { width: number; height: number }) => {
    const { kind, path } = editor;
    const win: ManagedWindow = windows.open({
      title: editorTitle(editor),
      content: editor.view.element,
      ...size,
      ...(path !== null ? placeOf({ kind, path }) : {}),
      onFocus: editor.view.focus,
      canClose: () => {
        if (!isChanged(editor)) return true;
        ask('Close', {
          text: `"${editorName(editor)}" has changes that are not saved. Close it anyway?`,
          ok: 'Discard',
          cancel: 'Cancel',
          onOk: () => win.close(),
        });
        return false;
      },
      onClose: () => editors.delete(win),
    });
    editors.set(win, editor);
    return win;
  };

  /**
   * Opens the editor: on a file, on a path where a file is to be (it appears with the first
   * save), or with null on a new text without a name. A file that is open comes to the front,
   * and one that is not text opens in the hex editor.
   */
  const openEditor = (path: string | null) =>
    attempt(() => {
      let saved = '';
      if (path !== null) {
        path = resolvePath(path);
        if (fs.exists(path)) {
          path = fs.realPath(path);
          if (showOpen(path)) return;
          // Shown as text and saved again, a binary file would be ruined.
          if (fs.stat(path).binary) return openHexEditor(path);
          saved = fs.readFile(path);
        } else if (showOpen(path)) return;
      }
      const view = createEditorView(saved, {
        onInput: () => win.setTitle(editorTitle(editor)),
        onSave: () => save(win),
        language: path === null ? null : languageOf(path),
      });
      const editor: Editor = {
        kind: 'editor',
        view,
        path,
        moved: (to) => view.setLanguage(languageOf(to)),
        changed: () => view.text !== saved,
        store: (to) => {
          const text = view.text;
          fs.writeFile(to, text);
          saved = text;
        },
      };
      const win = openEditorWindow(editor, { width: 560, height: 360 });
    });

  /** Opens the hex editor on a file of any kind, or on a path where a file is to be. */
  const openHexEditor = (path: string) =>
    attempt(() => {
      path = resolvePath(path);
      if (fs.exists(path)) path = fs.realPath(path);
      if (showOpen(path)) return;
      const bytes = fs.exists(path) ? fs.readBytes(path) : new Uint8Array();
      const view = createHexView(bytes, {
        onInput: () => win.setTitle(editorTitle(editor)),
        onSave: () => save(win),
      });
      const editor: Editor = {
        kind: 'hex',
        view,
        path,
        changed: () => view.changed,
        store: (to) => {
          fs.writeBytes(to, view.bytes);
          view.markSaved();
        },
      };
      // A program gets room for its listing below the bytes.
      const win = openEditorWindow(editor, { width: 740, height: isWasm(bytes) ? 560 : 360 });
    });

  /** Writes what the editor shows to `path` and makes that the editor's file. */
  const write = (win: ManagedWindow, editor: Editor, path: string) => {
    editor.store(path);
    editor.path = fs.realPath(path);
    editor.moved?.(editor.path);
    win.setTitle(editorTitle(editor));
  };

  const saveAs = (win: ManagedWindow) => {
    const editor = editors.get(win);
    if (!editor) return;
    ask('Save as', {
      text: 'Path of the file, for example Work:Projects/Notes.txt',
      value: editor.path ?? 'Work:Unnamed.txt',
      ok: 'Save',
      cancel: 'Cancel',
      onOk: (value) => {
        if (value.trim() === '') return 'Enter a path';
        const path = resolvePath(value.trim());
        const own = editor.path !== null && samePath(editor.path, path);
        if (!own && fs.exists(path)) return `${fs.realPath(path)} already exists`;
        write(win, editor, path);
      },
    });
  };

  const save = (win: ManagedWindow) => {
    const editor = editors.get(win);
    if (!editor) return;
    const { path } = editor;
    if (path === null) saveAs(win);
    else {
      attempt(() => write(win, editor, path));
      update();
    }
  };

  /** The window of the active editor, if the active window is one. */
  const activeEditor = () => {
    const win = windows.activeWindow;
    return win && editors.has(win) ? win : null;
  };
  const withEditor = (action: (win: ManagedWindow) => void) => () => {
    const win = activeEditor();
    if (win) action(win);
  };

  // Leaving the page would lose what was typed and not saved.
  window.addEventListener('beforeunload', (event) => {
    if (!resetting && [...editors.values()].some(isChanged)) event.preventDefault();
  });

  const drawerHandlers = { onOpen: openEntry, onDrop: dropEntry };

  function openEntry(entry: DrawerEntry): void {
    if (entry.kind === 'drawer') openDrawer(entry.path);
    else if (isProgram(entry.name)) runProgramFile(entry.path);
    else if (isSound(entry.name)) playSoundFile(entry.path);
    else openEditor(entry.path);
  }

  /** After a move or rename, open editors follow their files. */
  const relocate = (from: string, to: string) => {
    for (const [win, editor] of editors) {
      if (editor.path === null) continue;
      editor.path = movedPath(editor.path, from, to);
      editor.moved?.(editor.path);
      win.setTitle(editorTitle(editor));
    }
  };

  /** Puts files and drawers into the trash drawers of their disks. */
  const toTrash = (paths: string[]) => {
    attempt(() => {
      for (const path of topLevel(paths)) {
        const to = moveToTrash(fs, path);
        if (to !== null) relocate(path, to);
      }
      selection.clear();
    });
    update();
  };

  /** The Trashcan window shows the trash drawers of all disks as one; asking again brings it to the front. */
  let trash: { win: ManagedWindow; view: DrawerView } | undefined;
  const openTrash = () => {
    if (trash) {
      trash.win.activate();
      return;
    }
    const view = createDrawerView(() => listTrash(fs), TRASH_TARGET, selection, drawerHandlers);
    const win = windows.open({
      title: 'Trashcan',
      content: view.element,
      width: 440,
      height: 280,
      ...placeOf({ kind: 'trash' }),
      onFocus: view.focus,
      onClose: () => {
        trash = undefined;
      },
    });
    trash = { win, view };
  };

  /** The store was wiped: stop touching it and start again. */
  const startAfresh = () => {
    resetting = true;
    restart();
  };

  const resetSystem = () => {
    ask('Reset to Factory Defaults', {
      text: `Erase every file on System: and Work: of the machine "${machine}" and start it again as new? This cannot be undone.`,
      ok: 'Reset',
      cancel: 'Cancel',
      onOk: () => {
        // The model files live outside the store and are shared by all machines: those no
        // other machine has installed go first, while the store still says which.
        const models = ai.hasFiles ? modelsOfOtherMachines(machine).then((keep) => ai.removeAll(keep)) : Promise.resolve();
        void models.then(() => {
          factoryReset(store, log);
          startAfresh();
        });
      },
    });
  };

  const emptyTrashcan = () => {
    const count = listTrash(fs).length;
    ask('Empty Trashcan', {
      text: `Delete the ${count === 1 ? 'one thing' : `${count} things`} in the Trashcan for good? This cannot be undone.`,
      ok: 'Empty',
      cancel: 'Cancel',
      onOk: () => {
        emptyTrash(fs);
      },
    });
  };

  /**
   * An icon was dropped on a drawer or disk: move it there, or copy it if that is another
   * disk. Dropped on the Trashcan, it goes to the trash of its own disk. An icon that is part
   * of the selection takes the other selected files and drawers along. With `copy`, the drop
   * copies in every case, and dropped where it came from, the icon is duplicated.
   */
  function dropEntry(entry: DrawerEntry, drawer: string, copy: boolean): void {
    const selected = selectedEntries().map((e) => e.path);
    const paths = selected.some((path) => samePath(path, entry.path)) ? topLevel(selected) : [entry.path];
    if (drawer === TRASH_TARGET) {
      // A disk's own Trashcan drawer, caught up in a group, stays where it is.
      toTrash(paths.filter((path) => !isTrashDrawer(path)));
      return;
    }
    attempt(() => {
      for (const path of paths) {
        if (samePath(path, drawer)) continue; // the drawer the group was dropped on is one of the group
        const action = dropAction(path, drawer, copy);
        if (action.kind === 'none') continue;
        if (action.kind === 'refuse') {
          tell('Workbench', action.why);
          return;
        }
        if (action.kind === 'duplicate') {
          duplicate(fs, path);
          continue;
        }
        if (fs.exists(action.to)) throw new FsError('exists', action.to);
        if (action.kind === 'move') {
          fs.rename(path, action.to);
          relocate(path, action.to);
        } else {
          fs.copy(path, action.to, { recursive: true });
        }
      }
      selection.clear();
    });
    update();
  }

  /** The drawer in the active window, if that is a drawer window. */
  const activeDrawer = () => {
    const win = windows.activeWindow;
    return (win && drawers.get(win)) || null;
  };

  /** The drawer view in the active window: a drawer's, or the Trashcan's. */
  const activeView = () => activeDrawer() ?? (trash && windows.activeWindow === trash.win ? trash.view : null);

  /** The selected icons that stand for files and drawers, which can be deleted and thrown away. */
  const selectedEntries = () =>
    selection.targets.flatMap((target) =>
      target.path !== undefined && target.kind !== 'disk' ? [{ ...target, path: target.path }] : [],
    );

  /** The selected icons that stand for files, programs included. */
  const selectedFiles = () => selectedEntries().filter((e) => e.kind === 'file' || e.kind === 'program');

  /** The selected icon, if it is the only one and can be renamed. */
  const selectedEntry = () => (selection.size === 1 ? (selectedEntries()[0] ?? null) : null);

  /** The selected icons that Copy duplicates; a disk's Trashcan drawer is not for copying. */
  const selectedForCopy = () => selectedEntries().filter((e) => !isTrashDrawer(e.path));

  /** The selected icons that can go to the Trashcan. */
  const selectedForTrash = () => selectedEntries().filter((e) => !isTrashDrawer(e.path) && !isInTrash(e.path));

  const newDrawer = () => {
    const drawer = activeDrawer();
    if (!drawer) return;
    ask('New Drawer', {
      text: `Name of the new drawer in ${drawer.path}`,
      value: 'Unnamed',
      cancel: 'Cancel',
      onOk: (name) => nameProblem(name) ?? fs.makeDir(childPath(drawer.path, name.trim())),
    });
  };

  const openParent = () => {
    const drawer = activeDrawer();
    const parent = drawer && parentPath(drawer.path);
    if (parent) openDrawer(parent);
  };

  const renameSelected = () => {
    const entry = selectedEntry();
    if (!entry) return;
    ask('Rename', {
      text: `New name for "${entry.label}"`,
      value: entry.label,
      cancel: 'Cancel',
      onOk: (name) => {
        const problem = nameProblem(name);
        if (problem) return problem;
        const to = childPath(parentPath(entry.path)!, name.trim());
        fs.rename(entry.path, to);
        relocate(entry.path, to);
      },
    });
  };

  /** Makes a copy of each selected file and drawer beside the original. */
  const copySelected = () => {
    attempt(() => {
      for (const path of topLevel(selectedForCopy().map((e) => e.path))) duplicate(fs, path);
      selection.clear();
    });
    update();
  };

  const deleteSelected = () => {
    const entries = selectedEntries();
    const [only] = entries;
    if (!only) return;
    const what =
      entries.length > 1
        ? `the ${entries.length} selected things, with everything in them`
        : only.kind === 'file' || only.kind === 'program'
          ? `"${only.label}"`
          : `the drawer "${only.label}" and everything in it`;
    ask('Delete', {
      text: `Delete ${what}? This cannot be undone.`,
      ok: 'Delete',
      cancel: 'Cancel',
      onOk: () => {
        for (const path of topLevel(entries.map((e) => e.path))) fs.remove(path, { recursive: true });
      },
    });
  };

  const hasActive = () => windows.hasActive;
  const menus: Menu[] = [
    {
      title: 'Workbench',
      items: [
        { label: 'About...', run: openAbout },
        'separator',
        { label: 'Machines...', run: () => window.open(hypervisorAddress(location.href), '_blank', 'noopener') },
        { label: 'Connect...', run: openConnect },
        'separator',
        { label: () => (sound.on ? 'Sound Off' : 'Sound On'), run: () => sound.setOn(!sound.on) },
        'separator',
        { label: 'Reset to Factory Defaults...', run: resetSystem },
      ],
    },
    {
      title: 'Window',
      items: [
        { label: 'New Drawer...', enabled: () => activeDrawer() !== null, run: newDrawer },
        { label: 'Open Parent', enabled: () => parentPath(activeDrawer()?.path ?? 'x:') !== null, run: openParent },
        { label: 'Select Contents', shortcut: 'A', enabled: () => activeView() !== null, run: () => activeView()?.selectAll() },
        'separator',
        { label: 'Zoom', shortcut: 'Z', enabled: hasActive, run: () => windows.zoomActive() },
        { label: 'To front or back', shortcut: 'B', enabled: hasActive, run: () => windows.changeActiveDepth() },
        { label: 'Close', shortcut: 'K', enabled: hasActive, run: () => windows.closeActive() },
        'separator',
        { label: 'Clean up', enabled: () => windows.count > 0, run: () => windows.cleanUp() },
      ],
    },
    {
      title: 'Icons',
      items: [
        {
          label: 'Open',
          shortcut: 'O',
          enabled: () => selection.size > 0,
          run: () => {
            for (const target of selection.targets) target.open();
          },
        },
        {
          // Opening a program runs it; this is the way to its text.
          label: 'Edit',
          shortcut: 'T',
          enabled: () => selectedFiles().length > 0,
          run: () => {
            for (const file of selectedFiles()) openEditor(file.path);
          },
        },
        {
          // The bytes of any file, also of a text.
          label: 'Edit Bytes',
          shortcut: 'H',
          enabled: () => selectedFiles().length > 0,
          run: () => {
            for (const file of selectedFiles()) openHexEditor(file.path);
          },
        },
        { label: 'Copy', shortcut: 'C', enabled: () => selectedForCopy().length > 0, run: copySelected },
        { label: 'Rename...', shortcut: 'R', enabled: () => selectedEntry() !== null, run: renameSelected },
        {
          label: 'To Trashcan',
          shortcut: 'D',
          enabled: () => selectedForTrash().length > 0,
          run: () => toTrash(selectedForTrash().map((e) => e.path)),
        },
        { label: 'Delete...', enabled: () => selectedEntries().length > 0, run: deleteSelected },
        'separator',
        { label: 'Empty Trashcan...', enabled: () => listTrash(fs).length > 0, run: emptyTrashcan },
      ],
    },
    {
      title: 'Editor',
      items: [
        { label: 'New', run: () => openEditor(null) },
        { label: 'Save', shortcut: 'W', enabled: () => activeEditor() !== null, run: withEditor(save) },
        { label: 'Save as...', enabled: () => activeEditor() !== null, run: withEditor(saveAs) },
      ],
    },
    {
      title: 'Tools',
      items: [
        { label: 'New Shell', shortcut: 'S', enabled: () => processes.size < MAX_SHELLS, run: openShell },
        {
          label: 'AI Shell',
          enabled: () => processes.size < MAX_SHELLS,
          run: () => openShell({ run: 'aishell on' }),
        },
        'separator',
        { label: 'Chat', shortcut: 'J', run: openChat },
        { label: 'AI Models...', run: openAiModels },
        'separator',
        { label: 'Process Monitor', shortcut: 'P', run: openProcessMonitor },
        { label: 'System Log', run: openSysLog },
      ],
    },
  ];
  const menuBar = mountMenuBar(root, root.querySelector<HTMLElement>('.screenbar')!, menus, {
    onClose: () => windows.focusActive(),
  });

  // The machine's name and the system date and time, at the right end of the title bar; they
  // stay while the menus show, so it is always plain which machine this is.
  const machineName = document.createElement('span');
  machineName.className = 'screenbar__machine';
  machineName.textContent = `Machine: ${machine}`;
  const clock = document.createElement('time');
  clock.className = 'screenbar__clock';
  root.querySelector('.screenbar')!.append(machineName, clock);
  const tick = () => {
    const now = Date.now();
    clock.dateTime = new Date(now).toISOString();
    clock.textContent = formatDate(now);
    // Wake again just after the next full second, so the display never lags or skips.
    setTimeout(tick, 1000 - (now % 1000) + 5);
  };
  tick();

  /** Brings the screen in line with the disks: the figures in the title bar and the About window, and every open drawer window. */
  function update(): void {
    if (resetting) return;
    menuBar.setTitle(`Browser OS 0.1   ${fs.volumes().map(diskSummary).join('   ')}`);
    about?.view.refresh();
    for (const { shell, entry } of shells.values()) entry.setCommand(shellCommand(shell.cwd));
    // A drawer that was deleted or renamed takes its window with it.
    for (const [win, view] of [...drawers]) {
      if (!view.refresh()) win.close();
    }
    trash?.view.refresh();
    trashIcon.classList.toggle('wb-icon--full', listTrash(fs).length > 0);
    remember(); // a Shell may have changed directory, an editor its file
  }

  /** What to remember a window as, or null for one that is not opened again (requesters, unnamed texts). */
  const describe = (win: ManagedWindow): SavedWindow | null => {
    const shell = shells.get(win);
    if (shell) return { kind: 'shell', process: shell.process, path: shell.shell.cwd };
    const drawer = drawers.get(win);
    if (drawer) return { kind: 'drawer', path: drawer.path };
    const editor = editors.get(win);
    if (editor) return editor.path !== null ? { kind: editor.kind, path: editor.path } : null;
    if (trash?.win === win) return { kind: 'trash' };
    if (about?.win === win) return { kind: 'about' };
    if (syslog === win) return { kind: 'syslog' };
    if (procmon === win) return { kind: 'processes' };
    if (aiModels === win) return { kind: 'ai-models' };
    if (chat === win) return { kind: 'chat' };
    return null;
  };

  /** Stores which windows are open and where, to find them there again after a reload. */
  function remember(): void {
    if (restoring || resetting) return;
    memory.save(
      windows.layout().flatMap(({ window, rect, zoomed }) => {
        const saved = describe(window);
        return saved ? [{ window: zoomed ? { ...saved, zoomed } : saved, rect }] : [];
      }),
    );
  }

  /** Opens a window of the last session again, if what it showed is still there. */
  const reopen = (saved: SavedWindow) => {
    const { kind, path } = saved;
    if (kind === 'shell') openShell({ process: saved.process, cwd: path });
    else if (kind === 'trash') openTrash();
    else if (kind === 'about') openAbout();
    else if (kind === 'syslog') openSysLog();
    else if (kind === 'processes') openProcessMonitor();
    else if (kind === 'ai-models') openAiModels();
    else if (kind === 'chat') openChat();
    else if (path === undefined || !fs.exists(path)) return;
    else if (kind === 'drawer') openDrawer(path);
    else if (fs.stat(path).type !== 'file') return;
    else if (kind === 'hex') openHexEditor(path);
    else openEditor(path);
  };
  // The desktop's own icons: one for each disk, the Shell and the Trashcan.
  const icons = root.querySelector<HTMLElement>('.desktop__icons')!;
  const desktopItems: LassoItem[] = [
    ...fs.volumes().map((volume): IconTarget => {
      const path = `${volume.name}:`;
      return { kind: 'disk', label: volume.name, path, open: () => openDrawer(path) };
    }),
    { kind: 'shell', label: 'Shell', open: openShell } as IconTarget,
    { kind: 'trash', label: 'Trashcan', open: openTrash } as IconTarget,
  ].map((target) => ({ target, icon: createIcon(target, selection) }));
  const trashIcon = desktopItems[desktopItems.length - 1]!.icon;
  trashIcon.dataset.dropPath = TRASH_TARGET;
  icons.append(...desktopItems.map((item) => item.icon));
  // A press on the bare desktop selects nothing; dragging from there draws a selection box.
  enableLasso(
    area,
    selection,
    () => desktopItems,
    (event) => event.target === area || event.target === icons,
  );

  update();
  const session = memory.session();
  if (session === null) openShell();
  else {
    for (reopening of session) reopen(reopening);
    reopening = null;
  }
  restoring = false;
  remember();
}
