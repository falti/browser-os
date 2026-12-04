import './styles/workbench-retro/tokens.css';
import './styles/workbench-retro/bundle.css';
import './styles/app.css';
import { createFileSystem } from './boot';
import { Sound } from './sound';
import { createWebAudio } from './sound/web-audio';
import { LocalStorageBackend } from './storage/backend';
import { LoggingBackend, SysLog } from './syslog';
import { mountDesktop } from './ui/desktop';

const log = new SysLog();
log.info('boot', 'Browser OS 0.1 starting');
// Trouble in the page itself belongs in the log too.
window.addEventListener('error', (event) => log.error('js', event.message));
window.addEventListener('unhandledrejection', (event) => log.error('js', `Unhandled rejection: ${event.reason}`));

// One store for the disks and for what the desktop remembers about its windows; what is
// written to it shows in the log.
const storage = new LoggingBackend(new LocalStorageBackend(), log);
const fs = createFileSystem(storage, log);
// Sound is made in the page, by Web Audio; the switch and the volume are kept with the rest.
const sound = new Sound({ backend: createWebAudio(), store: storage, log });
mountDesktop(document.getElementById('screen')!, fs, storage, log, () => location.reload(), sound);
log.info('boot', 'Desktop ready');

// For poking around from the browser console.
Object.assign(globalThis, { bos: { fs, log, sound } });
