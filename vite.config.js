import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// HTTPS is REQUIRED for webcam access from other devices: browsers only expose
// getUserMedia on secure contexts (https:// or localhost), never on plain http://<LAN-IP>.
export default defineConfig({
  base: './',
  plugins: [basicSsl()],
  server: {
    host: true, // listen on 0.0.0.0 so devices on the same private network can connect
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
