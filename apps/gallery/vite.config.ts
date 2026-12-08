import { createReadStream, existsSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const cacheDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.cache');

/** 开发服务器把仓库的 .cache/ 挂在 /cache/ 下（模型查看页读管线出的 .wxm）。只读文件，不许出 .cache */
function serveCache(): Plugin {
  return {
    name: 'dream-gallery-cache',
    configureServer(server) {
      server.middlewares.use('/cache', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]!);
        const file = resolve(cacheDir, `.${rel}`);
        if (!file.startsWith(cacheDir + sep) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveCache()],
  server: { port: 5184, strictPort: false, fs: { allow: ['../..'] } },
  build: { target: 'es2022' },
});
