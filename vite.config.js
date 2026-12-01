import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  server: { port: 5180 },
  build: { target: 'es2019', rollupOptions: { input: { main: resolve(__dirname, 'index.html'), order: resolve(__dirname, 'order.html') } } }
});
