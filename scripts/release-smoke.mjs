// Packaged-app smoke test: starts out/Lambda Wars Level Editor with empty user and maps folders (a first start)
// and checks that the release has what the editor needs: the shipped example maps are copied to the maps folder and
// shown on the start screen and under Recent, an example opens as a copy, the New-map wizard makes a map, the
// bundled blends and the game's assets are found. Needs a Lambda Wars install for the asset check. Removes its
// temporary folders. Exits non-zero when a check fails.
//   npm run electron:pack && node scripts/release-smoke.mjs [--shot <file.png>]
import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_DIR, manifest } from './release-check.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
};
const shotArg = process.argv.indexOf('--shot');

const tmp = mkdtempSync(join(tmpdir(), 'she-release-'));
const maps = join(tmp, 'maps');
const shippedMaps = manifest.project.filter((p) => p.startsWith('maps/')).map((p) => p.slice(5)).sort();
const app = await electron.launch({
  executablePath: join(APP_DIR, 'simple-hammer-editor.exe'),
  env: { ...process.env, SHE_USER_DIR: join(tmp, 'user'), SHE_MAPS_DIR: maps, SHE_APP_PORT: '41599' },
});
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { failed++; console.log('FAIL [pageerror]', e.message); });
  page.on('dialog', (d) => d.accept());
  const api = (path) => page.evaluate(async (p) => { const r = await fetch(p); return { status: r.status, body: r.ok ? await r.json().catch(() => null) : null }; }, path);

  await page.waitForSelector('.start-screen:not([hidden]) .recent-row', { timeout: 60000 });
  check('first start copies exactly the shipped maps', readdirSync(maps).sort(), shippedMaps);
  // Recent shows file times: each example keeps the time of its last commit, not the build's or this start's.
  const committedAt = (name) => Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', `maps/${name}`], { cwd: root, encoding: 'utf8' }).trim()) * 1000;
  check('the copies keep their commit times', shippedMaps.filter((n) => Math.abs(statSync(join(maps, n)).mtimeMs - committedAt(n)) > 2000), []);
  check('start screen examples', await page.$$eval('.start-example b', (els) => els.map((e) => e.textContent)), ['Sofia', 'Garden District']);
  // Recent also lists the game's mapsrc/; from the editor's own maps folder only the examples.
  const recent = (await api('/api/recent')).body.recent.filter((m) => m.id.startsWith('repo:')).map((m) => m.name).sort();
  check('Recent: the maps folder holds only the examples', recent, shippedMaps.filter((n) => n.endsWith('.vmf')));
  if (shotArg > 0) await page.screenshot({ path: process.argv[shotArg + 1] });

  await page.click('.start-example:has(b:text-is("Sofia"))');
  await page.waitForFunction(() => window.__editor?.ready && !window.__editor.busy(), null, { timeout: 180000 });
  check('an example opens as a copy', await page.evaluate(() => window.__editor.editor.mapName), 'sp_sofia_copy.vmf');

  await page.click('#topbar button:has-text("File")');

  await page.click('.dd-item:has-text("New map")');
  const dialog = page.locator('.newmap');
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator('button:text-is("Create map")').click();
  await page.waitForFunction(() => /^hlw_untitled_\d+p\.vmf$/.test(window.__editor.editor.mapName) && !window.__editor.busy(), null, { timeout: 120000 });
  check('the New-map wizard makes a map', await page.evaluate(() => window.__editor.editor.mapName.startsWith('hlw_untitled_')), true);

  check('a bundled blend is served', (await api('/api/file?path=materials/she/blend/garden_lawn.vmt')).status, 200);
  const models = await api('/api/list?folder=models/props_c17&ext=.mdl');
  check('the asset browser finds game models', models.status === 200 && Array.isArray(models.body) && models.body.length > 0, true);
} finally {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
