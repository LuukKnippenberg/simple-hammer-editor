// Electron shell for the editor (spike). Three ways to start:
// - `npm run electron`: runs the Vite dev server inside this process (the editorServer plugin with it) and opens it.
//   HMR, the /api routes and server/* restarts behave exactly as under `npm run dev`; a browser tab on the same URL
//   keeps working next to the window.
// - SHE_DEV_URL=http://localhost:5190/ `npm run electron`: only opens a dev server that already runs (`npm run dev`).
// - packaged (app.isPackaged): serves the built dist/ and /api from server/standalone.ts on 127.0.0.1, no Vite.
import { app, BrowserWindow, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

async function serve() {
  if (process.env.SHE_DEV_URL) return process.env.SHE_DEV_URL;
  if (app.isPackaged) {
    const { startStandalone } = await import('./server/standalone.mjs');
    // Writable project folder (editor.config.json, maps/, .autosave/, content/): next to the exe unless SHE_ROOT says.
    const root = process.env.SHE_ROOT ?? join(process.resourcesPath, 'project');
    return (await startStandalone({ root, dist: join(here, 'dist') })).url;
  }
  const { createServer } = await import('vite');
  const root = join(here, '..');
  const server = await createServer({ root, configFile: join(root, 'vite.config.ts') });
  await server.listen();
  server.printUrls();
  return server.resolvedUrls.local[0];
}

app.whenReady().then(async () => {
  const url = await serve();
  const origin = new URL(url).origin;
  const win = new BrowserWindow({
    width: 1600, height: 900, title: 'Simple Hammer Editor', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // The page stays on the editor's origin; links elsewhere open in the system browser.
  win.webContents.setWindowOpenHandler(({ url: to }) => {
    if (/^https?:/.test(to)) void shell.openExternal(to);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, to) => {
    if (new URL(to).origin !== origin) e.preventDefault();
  });
  await win.loadURL(url + (process.env.SHE_QUERY ?? ''));
});

app.on('window-all-closed', () => app.quit());
