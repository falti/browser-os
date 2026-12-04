import { createFileSystem } from './boot';
import { Shell } from './shell';

// Until there is a shell window, try it from the browser console:
//   bos.run('makedir Projects')   bos.run('dir')   bos.fs.readDir('Work:')
const fs = createFileSystem();
const shell = new Shell(fs, { cwd: 'Work:' });
const run = (line: string) => {
  const result = shell.run(line);
  if (result.clear) console.clear();
  if (result.output) console.log(result.output);
  return shell.prompt;
};
Object.assign(globalThis, { bos: { fs, shell, run } });
