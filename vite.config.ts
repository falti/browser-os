import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The compiler worker is a module of its own, loaded on first use.
  worker: { format: 'es' },
  // Prepared when the dev server starts; found only on the first compile, it would make the
  // server reload the page in the middle of that compile.
  optimizeDeps: { include: ['assemblyscript/asc'] },
  test: {
    environment: 'node',
    env: { TZ: 'UTC' },
    include: ['tests/**/*.test.ts'],
    // Node keeps what .wasm programs need, JavaScript Promise Integration, behind a flag.
    execArgv: ['--experimental-wasm-jspi'],
  },
});
