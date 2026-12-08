// Top bar and small windows check: at 1024, 1280, 1600 and 1920 px every top bar control is inside the window, the
// status bar keeps the grid sizes and the Assets button, the File and Show menus open with their rows, Show ticks a
// kind off and on (the dot on the button follows), Ctrl+Shift+S asks for a name, F4 opens the checklist, and
// clicking the open panel's rail item closes the panel column and gives the view its width.
// Exits non-zero when a check fails. Against a running dev server:
//   SHE_PORT=5202 node scripts/top-bar-test.mjs
import { withEditor } from './browser.mjs';

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
};

await withEditor(async (d, page) => {
  await d.open('repo:c17_district.vmf');
  const fit = () => d.eval(() => {
    const inside = (el) => !!el && el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().width > 0;
    const bar = document.getElementById('topbar');
    const controls = [...bar.querySelectorAll(':scope > button, :scope > .view-seg, :scope > .brand')];
    const sb = document.getElementById('statusbar');
    return {
      bar: bar.scrollWidth <= bar.clientWidth,
      controls: controls.filter((c) => !inside(c)).map((c) => c.textContent.trim()),
      compile: inside(bar.querySelector('.tb-compile')),
      assets: inside(sb.querySelector('.status-right')),
      grid: inside(sb.querySelector('.grid-pick .gs.on')),
    };
  });
  for (const [w, hgt] of [[1920, 1080], [1600, 900], [1280, 720], [1024, 768]]) {
    await page.setViewportSize({ width: w, height: hgt });
    await page.waitForTimeout(300);
    check(`${w} px: everything fits`, await fit(), { bar: true, controls: [], compile: true, assets: true, grid: true });
  }

  const rows = () => d.eval(() => [...document.querySelectorAll('.dd-menu .dd-item .dd-label')].map((r) => r.textContent));
  await page.click('#topbar button:has-text("File")');
  await page.waitForSelector('.dd-menu');
  check('File menu rows', await rows(), ['New map…', 'Open…', 'Open recent', 'Start screen', 'Save', 'Save as…', 'Download .vmf', 'Sketch…', 'Generate map…', 'Game']);
  await page.keyboard.press('Escape');
  check('Esc closes the menu', await d.eval(() => document.querySelectorAll('.dd-menu').length), 0);

  const dot = () => d.eval(() => !document.querySelector('#topbar .tb-dot').hidden);
  check('no Show dot at the start', await dot(), false);
  await page.click('#topbar button:has-text("Show")');
  await page.click('.dd-item:has-text("Props")');
  check('Props off, the menu stays open', [await d.eval(() => window.__editor.editor.entities.showProps), await d.eval(() => document.querySelectorAll('.dd-menu').length)], [false, 1]);
  check('the Show dot marks the change', await dot(), true);
  await page.click('.dd-item:has-text("Back to the defaults")');
  check('back to the defaults', [await d.eval(() => window.__editor.editor.entities.showProps), await dot()], [true, false]);

  let asked = '';
  page.removeAllListeners('dialog');
  page.on('dialog', (dlg) => { asked = dlg.message(); void dlg.dismiss(); });
  await page.click('#viewport');
  await page.keyboard.press('Control+Shift+S');
  await page.waitForTimeout(200);
  check('Ctrl+Shift+S asks for a name', asked, 'Save as (in maps/):');

  await page.keyboard.press('F4');
  check('F4 opens the checklist', await d.eval(() => !document.querySelector('.cl-pop').hidden), true);
  await page.keyboard.press('F4');

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(200);
  const vp = () => d.eval(() => document.getElementById('viewport').offsetWidth);
  const before = await vp();
  await page.click('.rail-item.active');
  await page.waitForTimeout(200);
  const after = await vp();
  check('the open panel closes on a second click', [await d.eval(() => document.getElementById('sidebar').classList.contains('collapsed')), after > before + 300], [true, true]);
  await page.click('.rail-item >> nth=0');
  check('a rail item opens it again', await d.eval(() => document.getElementById('sidebar').classList.contains('collapsed')), false);
});

console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
