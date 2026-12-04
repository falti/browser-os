import { createFileSystem } from './boot';
import { resolvePath } from './fs';

// Until there is a shell, the filesystem can be tried from the browser console as `bos.fs`.
Object.assign(globalThis, { bos: { fs: createFileSystem(), resolvePath } });
