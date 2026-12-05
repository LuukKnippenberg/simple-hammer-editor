// Electron shell for the editor. Three ways to start:
// - `npm run electron`: runs the Vite dev server inside this process (the editorServer plugin with it) and opens it.
//   HMR, the /api routes and server/* restarts behave exactly as under `npm run dev`; a browser tab on the same URL
//   keeps working next to the window. The repo is the project folder, as under `npm run dev`.
// - SHE_DEV_URL=http://localhost:5190/ `npm run electron`: only opens a dev server that already runs (`npm run dev`).
// - packaged (app.isPackaged): serves the built dist/ and /api from server/standalone.ts on 127.0.0.1, no Vite.
//   The install folder is read only (Steam replaces it on updates), so the editor writes elsewhere:
//     %APPDATA%\Simple Hammer Editor        editor.config.json, .autosave/, .compile/, content/ (blends), and
//                                           Chromium's own storage (settings, recent maps, thumbnail cache)
//     Documents\Simple Hammer Editor\maps   saved maps; the example maps are copied here on first start
//   SHE_USER_DIR and SHE_MAPS_DIR move them (tests use this to start from empty folders).
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NAME = 'Simple Hammer Editor';
/**
 * The packaged server's port. It stays the same between launches because the page's origin includes it, and the
 * browser keeps settings, recent maps and the thumbnail cache per origin. Kept away from the dev ports (5190+).
 */
const APP_PORT = Number(process.env.SHE_APP_PORT ?? 41590);

// Sets the userData folder (%APPDATA%\Simple Hammer Editor) before anything reads it.
app.setName(NAME);
if (process.env.SHE_USER_DIR) app.setPath('userData', process.env.SHE_USER_DIR);

/** @type {BrowserWindow | null} */
let win = null;

async function serve() {
  if (process.env.SHE_DEV_URL) return process.env.SHE_DEV_URL;
  if (app.isPackaged) {
    const { startStandalone } = await import('./server/standalone.mjs');
    const dirs = {
      root: join(process.resourcesPath, 'project'),
      user: app.getPath('userData'),
      maps: process.env.SHE_MAPS_DIR ?? join(app.getPath('documents'), NAME, 'maps'),
    };
    const dist = join(here, 'dist');
    try {
      return (await startStandalone({ dirs, dist, port: APP_PORT })).url;
    } catch (e) {
      if (e?.code !== 'EADDRINUSE') throw e;
      // Another program has the port. The editor still works, but settings made now are kept for this run only.
      console.warn(`Port ${APP_PORT} is in use; using a free port. Settings won't be kept after this run.`);
      return (await startStandalone({ dirs, dist, port: 0 })).url;
    }
  }
  const { createServer } = await import('vite');
  const root = join(here, '..');
  const server = await createServer({ root, configFile: join(root, 'vite.config.ts') });
  await server.listen();
  server.printUrls();
  return server.resolvedUrls.local[0];
}

/**
 * Open… in the desktop app: a native dialog that starts in the folder the page asks for (the game's mapsrc/ or the
 * editor's maps folder, from /api/config); a folder that doesn't exist leaves the start to Windows. Returns the
 * picked file's name and text, or null when cancelled. Only the editor's own window may ask.
 */
ipcMain.handle('she:open-vmf', async (e, defaultPath) => {
  if (!win || e.sender !== win.webContents) return null;
  const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  const start = typeof defaultPath === 'string' && isDir(defaultPath) ? defaultPath : undefined;
  const r = await dialog.showOpenDialog(win, {
    title: 'Open map', defaultPath: start, properties: ['openFile'],
    filters: [{ name: 'Valve map (*.vmf)', extensions: ['vmf'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return { name: basename(r.filePaths[0]), text: await readFile(r.filePaths[0], 'utf8') };
});

// One editor at a time: a second start (double-click on the exe, Steam's Play) brings the open window forward.
// Two would also fight over the port and the autosaves.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    const url = await serve();
    const origin = new URL(url).origin;
    win = new BrowserWindow({
      width: 1600, height: 900, title: NAME, autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(here, 'preload.cjs') },
    });
    // The page stays on the editor's origin; links elsewhere open in the system browser.
    win.webContents.setWindowOpenHandler(({ url: to }) => {
      if (/^https?:/.test(to)) void shell.openExternal(to);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, to) => {
      if (new URL(to).origin !== origin) e.preventDefault();
    });
    win.on('closed', () => { win = null; });
    await win.loadURL(url + (process.env.SHE_QUERY ?? ''));
  });

  app.on('window-all-closed', () => app.quit());
}
