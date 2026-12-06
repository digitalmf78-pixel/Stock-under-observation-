import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {defineConfig} from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'disable-hmr-client-ws',
        apply: 'serve',
        configureServer(server) {
          if (process.env.DISABLE_HMR !== 'true') return;
          let cachedSafeClientCode: string | null = null;
          server.middlewares.use(async (req, res, next) => {
            const reqPath = (req.url || '').split('?')[0];
            if (req.method !== 'GET' || reqPath !== '/@vite/client') {
              return next();
            }
            try {
              if (!cachedSafeClientCode) {
                const transformed = await server.transformRequest('/@vite/client');
                if (transformed?.code) {
                  cachedSafeClientCode = transformed.code.replace(
                    'const createWebSocketModuleRunnerTransport = (options) => {',
                    'const createWebSocketModuleRunnerTransport = (_options) => ({ async connect() {}, disconnect() {}, send() {} }); const _unusedCreateWebSocketModuleRunnerTransport = (options) => {'
                  );
                }
              }
              if (!cachedSafeClientCode) return next();
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
              res.setHeader('Cache-Control', 'no-cache');
              res.end(cachedSafeClientCode);
            } catch {
              next();
            }
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          try {
            const rootDir = __dirname || process.cwd();
            const distDir = path.resolve(rootDir, 'dist');
            const srcAssets = path.resolve(rootDir, 'src/assets');
            const distAssets = path.resolve(distDir, 'src/assets');

            if (fs.existsSync(srcAssets)) {
              if (!fs.existsSync(distDir)) {
                fs.mkdirSync(distDir, { recursive: true });
              }
              fs.mkdirSync(distAssets, { recursive: true });
              fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
            }
          } catch (err) {
            console.error('Failed to copy unbundled src/assets:', err);
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: (() => {
      const disableHmr = process.env.DISABLE_HMR === 'true';
      return {
        host: process.env.HOST || '0.0.0.0',
        port: Number(process.env.PORT) || 3000,
        allowedHosts: true as const,
        // HMR and WebSocket server are disabled in AI Studio when DISABLE_HMR=true
        // to prevent port 24678 binding conflicts and CPU churn during edits.
        hmr: !disableHmr,
        ws: disableHmr ? (false as const) : undefined,
        // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
        watch: disableHmr
          ? null
          : {
              ignored: ['**/data/**', '**/outputs/**', '**/dist/**'],
            },
      };
    })(),
  };
});

