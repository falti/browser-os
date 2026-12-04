import './styles/workbench-retro/tokens.css';
import './styles/workbench-retro/bundle.css';
import './styles/app.css';
import { createFileSystem } from './boot';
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
mountDesktop(document.getElementById('screen')!, fs, storage, log, () => location.reload());
log.info('boot', 'Desktop ready');

// For poking around from the browser console.
Object.assign(globalThis, { bos: { fs, log } });
