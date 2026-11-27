import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, Plugin} from 'vite';

function stripLocalCrossorigin(): Plugin {
  return {
    name: 'strip-local-crossorigin',
    enforce: 'post',
    transformIndexHtml(html) {
      return html
        .replace(/<script([^>]*)\scrossorigin(?=[\s>])/gi, '<script$1')
        .replace(/<link([^>]*)\scrossorigin(?=[\s>])/gi, '<link$1');
    },
  };
}

export default defineConfig(() => {
  return {
    base: './',
    plugins: [react(), tailwindcss(), stripLocalCrossorigin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
