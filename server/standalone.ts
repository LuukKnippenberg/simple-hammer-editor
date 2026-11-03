import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { editorApi } from './plugin.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

/**
 * The editor without Vite: the built page (`dist/`) and the /api routes on 127.0.0.1. Used by the packaged Electron
 * app, and would be the whole server for a "node server + browser" release. Port 0 picks a free port.
 */
export function startStandalone(opts: { root: string; dist: string; port?: number }): Promise<{ server: Server; url: string }> {
  const api = editorApi(opts.root);
  const server = createServer((req, res) => {
    api(req, res, () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      let file = normalize(join(opts.dist, path));
      if (!file.startsWith(normalize(opts.dist + sep)) || !existsSync(file) || statSync(file).isDirectory()) file = join(opts.dist, 'index.html');
      res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
      res.end(readFileSync(file));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : opts.port}/` });
    });
  });
}
