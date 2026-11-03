// Spike check: the editor in an Electron window, Vite running inside Electron's main process.
// Proves: /api answers inside the window, a CSS edit hot-swaps without a reload, a TS edit reloads the page,
// and what window.prompt does in Electron. Run: SHE_PORT=5203 node scripts/electron-spike.mjs
// (EXE=path\to\packaged.exe checks a packaged build instead: no HMR steps.)
import { _electron as electron } from 'playwright-core';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './browser.mjs';

const shots = join(root, 'review-shots');
mkdirSync(shots, { recursive: true });
const packaged = process.env.EXE;
const app = await electron.launch(packaged
  ? { executablePath: packaged, env: { ...process.env, SHE_QUERY: '?map=repo:c17_district.vmf' } }
  : { args: [root], cwd: root, env: { ...process.env, SHE_QUERY: '?map=repo:c17_district.vmf' } });
const log = (...a) => console.log(' ', ...a);
const css = join(root, 'src', 'style.css');
const ts = join(root, 'src', 'ui', 'stats.ts');
const srv = join(root, 'server', 'models.ts');
const cssBefore = readFileSync(css, 'utf8'), tsBefore = readFileSync(ts, 'utf8'), srvBefore = readFileSync(srv, 'utf8');
try {
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && log('[console]', m.text()));
  page.on('pageerror', (e) => log('[pageerror]', e.message));
  log('url', page.url());
  log('versions', JSON.stringify(await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }))));
  await page.waitForFunction(() => window.__editor?.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => !window.__editor.busy(), null, { timeout: 180000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const gl = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2');
    const ext = c?.getExtension('WEBGL_debug_renderer_info');
    return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : String(!!c);
  });
  log('webgl renderer', gl);
  const api = await page.evaluate(async () => {
    const cfg = await (await fetch('/api/config')).json();
    const post = await fetch('/api/autosave?name=she_electron_spike.vmf', { method: 'POST', headers: { 'X-SHE': '1' }, body: 'versioninfo\n{\n}\n' });
    const noHeader = await fetch('/api/autosave?name=she_electron_spike.vmf', { method: 'POST', body: 'x' });
    return { install: cfg.install, post: post.status, noHeader: noHeader.status };
  });
  log('api', JSON.stringify(api));
  log('prompt()', await page.evaluate(() => { try { return JSON.stringify(window.prompt('x', 'y')); } catch (e) { return 'throws: ' + e.message; } }));
  await page.screenshot({ path: join(shots, packaged ? 'electron-packaged.png' : 'electron-dev.png') });

  if (!packaged) {
    // CSS: Vite swaps the stylesheet; the page (and the loaded map) stays.
    await page.evaluate(() => { window.__marker = 'kept'; });
    appendFileSync(css, '\n#topbar { box-shadow: inset 0 -4px 0 #ff00ff; }\n');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('topbar')).boxShadow.includes('255, 0, 255'), null, { timeout: 20000 });
    log('css edit applied, page kept:', await page.evaluate(() => window.__marker === 'kept'));
    await page.screenshot({ path: join(shots, 'electron-hmr-css.png') });
    // TS: no HMR boundary in this app, so Vite reloads the page (same as in a browser tab).
    const reloaded = page.waitForEvent('load', { timeout: 30000 });
    writeFileSync(ts, tsBefore + '\n// electron-spike edit\n');
    await reloaded;
    await page.waitForFunction(() => window.__editor?.ready, null, { timeout: 180000 });
    log('ts edit reloaded the page:', await page.evaluate(() => window.__marker === undefined));
    // server/*: a dependency of vite.config.ts, so Vite restarts itself (inside Electron's main process here).
    await page.evaluate(() => { window.__marker = 'kept'; });
    const t0 = Date.now();
    writeFileSync(srv, srvBefore + '\n// electron-spike edit\n');
    await page.waitForTimeout(4000);
    await page.waitForFunction(() => window.__editor?.ready, null, { timeout: 180000 });
    log(`server edit: page reloaded ${await page.evaluate(() => window.__marker === undefined)},`,
      `api after restart ${await page.evaluate(async () => (await fetch('/api/config')).status)} (${Date.now() - t0} ms)`);
  }
} finally {
  writeFileSync(css, cssBefore);
  writeFileSync(ts, tsBefore);
  writeFileSync(srv, srvBefore);
  await app.close();
}
