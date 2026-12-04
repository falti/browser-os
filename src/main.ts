import './styles/workbench-retro/tokens.css';
import './styles/workbench-retro/bundle.css';
import './styles/app.css';
import { createFileSystem } from './boot';
import { mountDesktop } from './ui/desktop';

const fs = createFileSystem();
mountDesktop(document.getElementById('screen')!, fs);

// For poking around from the browser console.
Object.assign(globalThis, { bos: { fs } });
