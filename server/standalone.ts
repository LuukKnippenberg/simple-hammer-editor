import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { editorApi } from './plugin.ts';
import type { EditorDirs } from './config.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8',
};

export interface StandaloneOptions {
  /** The editor's folders: its own files, and where it writes (see `EditorDirs`). */
  dirs: string | EditorDirs;
  /** The built page (vite build). */
  dist: string;
  /**
   * The port to listen on. The page's origin includes it, and the browser keeps settings, recent maps and the
   * thumbnail cache per origin, so an app passes the same port every time. 0 picks a free one.
   */
  port?: number;
}

/**
 * Whether a request is addressed to this server by name. A page on another site can make the browser resolve its
 * own host name to 127.0.0.1 (DNS rebinding); its requests then reach this port but still carry that host name.
 */
export function localHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/**
 * The editor without Vite: the built page and the /api routes, plain Node on 127.0.0.1 only. Used by the packaged
 * Electron app. Rejects with EADDRINUSE when `port` is taken.
 */
export function startStandalone(opts: StandaloneOptions): Promise<{ server: Server; url: string; port: number }> {
  const api = editorApi(opts.dirs);
  const dist = normalize(opts.dist);
  let port = opts.port ?? 0;
  const server = createServer((req, res) => {
    if (!localHost(req.headers.host, port)) {
      res.statusCode = 421;
      return res.end('Wrong host');
    }
    api(req, res, () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      let file = normalize(join(dist, path));
      if (!file.startsWith(dist + sep) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
      res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
      res.end(readFileSync(file));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, url: `http://127.0.0.1:${port}/`, port });
    });
  });
}
