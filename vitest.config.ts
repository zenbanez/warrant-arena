import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@warrant-arena/warrant-core': resolve(rootDir, 'packages/warrant-core/src/index.ts'),
      '@warrant-arena/stockroom-env': resolve(rootDir, 'packages/stockroom-env/src/index.ts'),
      '@warrant-arena/arena-engine': resolve(rootDir, 'packages/arena-engine/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
  },
});
