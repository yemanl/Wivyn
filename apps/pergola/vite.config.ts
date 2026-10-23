import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      // Sonner 2.0.8 injects its CSS at runtime, which the desktop CSP forbids.
      // theme.css imports Sonner's stylesheet instead, and this drops the injection call.
      treeshake: { manualPureFunctions: ['__insertCSS'] },
    },
  },
});
