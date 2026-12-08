// Electron shell for the editor. Three ways to start:
// - `npm run electron`: runs the Vite dev server inside this process (the editorServer plugin with it) and opens it.
//   HMR, the /api routes and server/* restarts behave exactly as under `npm run dev`; a browser tab on the same URL
//   keeps working next to the window. The repo is the project folder, as under `npm run dev`.
// - SHE_DEV_URL=http://localhost:5190/ `npm run electron`: only opens a dev server that already runs (`npm run dev`).
// - packaged (app.isPackaged): serves the built dist/ and /api from server/standalone.ts on 127.0.0.1, no Vite.
//   The install folder is read only (Steam replaces it on updates), so the editor writes elsewhere:
//     %APPDATA%\Simple Hammer Editor        editor.config.json, .autosave/, .compile/, content/ (blends), and
//                                           Chromium's own storage (settings, recent maps, thumbnail cache),
//                                           window-state.json (the window's size, place and maximized state)
//     Documents\Simple Hammer Editor\maps   saved maps; the example maps are copied here on first start
//   SHE_USER_DIR and SHE_MAPS_DIR move them (tests use this to start from empty folders).
import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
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

/** Below this the view gets too small to edit in; the page's layout is made to work down to it. */
const MIN_SIZE = { width: 1024, height: 640 };
/** The window's size when it is first un-maximized, if the screen has room. */
const DEFAULT_SIZE = { width: 1600, height: 900 };
const SAVE_DELAY_MS = 1000;
const stateFile = () => join(app.getPath('userData'), 'window-state.json');

/**
 * Where the window opens. The first start opens maximized on the main screen (with a default size to un-maximize
 * to). Later starts reopen the window where it was, at the size it had, maximized or not; when the saved place is no
 * longer mostly on a screen (a monitor unplugged, the resolution changed) it opens maximized again.
 * @returns {{ bounds: Electron.Rectangle, maximized: boolean, area: Electron.Rectangle }}
 */
function initialWindow() {
  let saved = null;
  try { saved = JSON.parse(readFileSync(stateFile(), 'utf8')); } catch { /* first start or unreadable */ }
  if (saved && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(saved[k])) && saved.width > 0 && saved.height > 0) {
    const rect = { x: Math.round(saved.x), y: Math.round(saved.y), width: Math.round(saved.width), height: Math.round(saved.height) };
    const area = screen.getDisplayMatching(rect).workArea;
    const w = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
    const h = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
    if (w > 0 && h > 0 && w * h >= 0.5 * rect.width * rect.height) {
      const width = Math.min(Math.max(rect.width, Math.min(MIN_SIZE.width, area.width)), area.width);
      const height = Math.min(Math.max(rect.height, Math.min(MIN_SIZE.height, area.height)), area.height);
      const x = Math.min(Math.max(rect.x, area.x), area.x + area.width - width);
      const y = Math.min(Math.max(rect.y, area.y), area.y + area.height - height);
      return { bounds: { x, y, width, height }, maximized: !!saved.maximized, area };
    }
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(DEFAULT_SIZE.width, area.width), height = Math.min(DEFAULT_SIZE.height, area.height);
  const bounds = { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
  return { bounds, maximized: true, area };
}

/** Keeps window-state.json up to date: on close, and a second after the window was moved or resized. */
function rememberWindow(w) {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    // The normal bounds, so un-maximizing next time goes back to a sensible size.
    try { writeFileSync(stateFile(), JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() })); } catch { /* read-only folder */ }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, SAVE_DELAY_MS); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) w.on(ev, later);
  w.on('close', save);
}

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
    const start = initialWindow();
    win = new BrowserWindow({
      ...start.bounds, show: false, title: NAME, autoHideMenuBar: true,
      minWidth: Math.min(MIN_SIZE.width, start.area.width), minHeight: Math.min(MIN_SIZE.height, start.area.height),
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
    // Shown once the page has painted, at its final size: no flash of a small window that then maximizes.
    win.once('ready-to-show', () => {
      if (!win) return;
      if (start.maximized) win.maximize();
      win.show();
      rememberWindow(win);
    });
    win.on('closed', () => { win = null; });
    await win.loadURL(url + (process.env.SHE_QUERY ?? ''));
  });

  app.on('window-all-closed', () => app.quit());
}
