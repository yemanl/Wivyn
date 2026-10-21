import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      // Sonner 2.0.8 exports its CSS but also calls this injection helper.
      // Bundle the exported stylesheet below instead of executing that call.
      // Rollup removes the unused helper with the call; the CSP stays unchanged.
      treeshake: { manualPureFunctions: ['__insertCSS'] },
    },
  },
});
