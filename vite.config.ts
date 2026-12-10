import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

function page(name: string): string {
  return fileURLToPath(new URL(name, import.meta.url));
}

export default defineConfig({
  base: '/art-qr/',
  build: {
    rollupOptions: {
      input: {
        main: page('index.html'),
        issuer: page('issuer.html'),
        scanner: page('scanner.html'),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
