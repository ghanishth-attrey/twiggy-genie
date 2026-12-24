import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** In development the page comes from Vite and everything else from the Twiggy server. */
const server = 'http://localhost:8787';
export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 },
  server: { port: 5173, strictPort: true, proxy: { '/api': server, '/mcp': server } },
});
