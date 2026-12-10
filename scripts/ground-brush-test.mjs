// Shaping terrain with the Ground tool (src/edit/groundTool.ts) in the real editor: hold to raise, no cracks on
// tall hills, Ctrl and Shift, Shift + wheel, flatten to a height, ramps, one undo step per drag, the walking
// colours, the check for ground below the sky floor, and how long a stroke takes on a big map. Saves nothing.
// Exits non-zero when a check fails.
//   SHE_PORT=5203 node scripts/ground-brush-test.mjs [--shots <dir>]
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { withEditor } from './browser.mjs';

const shotsAt = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shotsAt) mkdirSync(shotsAt, { recursive: true });

let failed = 0;
const check = (name, ok, got = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === '' ? '' : `: ${JSON.stringify(got)}`}`);
};

await withEditor(async (d, page) => {
  await page.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()));
  const shot = async (name) => { if (shotsAt) { await page.waitForTimeout(400); await page.screenshot({ path: join(shotsAt, `${name}.png`) }); } };
  const tool = (o = {}) => d.eval((o) => {
    const ed = window.__editor.editor;
    Object.assign(ed.tools.tools.ground, { mode: 'raise', radius: 128, strength: 0.35, speed: 96, edge: 1, flattenTo: null, ...o });
    ed.emit('ground');
  }, o);
  const fresh = async (o) => {
    await d.eval(async () => {
      const { buildTemplate } = await import('/src/lw/mapTemplates.ts');
      const ed = window.__editor.editor;
      ed.loadDocument(buildTemplate({ kind: 'annihilation', players: 2, size: 'medium' }).doc, 'scratch.vmf');
      (await import('/src/ui/toolbar.ts')).setToolButtons(ed, 'ground');
    });
    // Until models and shaders of the new map have loaded: they hold up frames, and with them the brush.
    await d.settle(2500);
    await d.view([256, -900, 900], [256, 256, 0]);
    await tool(o);
    await page.waitForTimeout(200);
  };
  /** Highest and lowest ground, and how far shared vertices of neighbouring patches lie apart. */
  const ground = () => d.eval(async () => {
    const { readDisp, vertexPos } = await import('/src/edit/terrain.ts');
    const at = new Map();
    let max = -Infinity, min = Infinity;
    for (const s of window.__editor.editor.doc.allSolids()) {
      if (!s.isDisplacement) continue;
      const g = readDisp(s);
      for (let i = 0; i < g.size * g.size; i++) {
        const p = vertexPos(g, i), k = `${Math.round(p.x)},${Math.round(p.y)}`;
        max = Math.max(max, p.z); min = Math.min(min, p.z);
        const v = at.get(k) ?? [p.z, p.z];
        at.set(k, [Math.min(v[0], p.z), Math.max(v[1], p.z)]);
      }
    }
    let gap = 0;
    for (const [a, b] of at.values()) gap = Math.max(gap, b - a);
    return { max: Math.round(max * 10) / 10, min: Math.round(min * 10) / 10, gap: Math.round(gap * 100) / 100 };
  });
  const heightAt = (x, y) => d.eval(([x, y]) => window.__editor.editor.tools.tools.ground.terrainAt(x, y)?.z, [x, y]);
  const steps = () => d.eval(() => window.__editor.editor.history.steps.length);
  const hold = async (p, ms) => {
    const [x, y] = await d.project(p);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(ms);
    await page.mouse.up();
    await page.waitForTimeout(150);
  };

  await d.open('repo:shapes_demo.vmf');

  // ---- Raise ----
  await fresh();
  check('the tool opens on Shape', (await page.locator('.gp-tabs button.on').textContent()) === 'Shape');
  await hold([256, 256, 0], 30);
  const click = await ground();
  check('one click is visible (8 to 20 units)', click.max >= 8 && click.max <= 20, click.max);
  check('one undo step', (await steps()) === 1, await steps());
  await hold([256, 256, 0], 2000);
  const held = await ground();
  check('holding still for 2 s raises by about 2 × the speed', held.max - click.max > 130 && held.max - click.max < 230, held.max - click.max);
  await d.eval(() => window.__editor.editor.history.undo());
  await d.eval(() => window.__editor.editor.history.undo());
  await d.eval(() => window.__editor.editor.changed());
  check('undo brings the flat ground back', (await ground()).max === 0, (await ground()).max);

  // A tall hill over a corner of four patches, higher than the radius.
  await fresh({ radius: 256, speed: 512 });
  {
    const [x, y] = await d.project([512, 512, 0]);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 0; i < 80; i++) { await page.mouse.move(x + Math.sin(i / 3) * 60, y + Math.cos(i / 4) * 20); await page.waitForTimeout(25); }
    await page.mouse.up();
  }
  const tall = await ground();
  check('a hill twice as high as the radius has no cracks', tall.max > 450 && tall.gap < 0.05, tall);
  await shot('tall-hill');

  // Ctrl lowers, Shift smooths.
  await fresh();
  await page.keyboard.down('Control'); await hold([256, 256, 0], 600); await page.keyboard.up('Control');
  const dug = await ground();
  check('Ctrl lowers', dug.min < -30 && dug.max === 0, dug);
  await page.keyboard.down('Shift'); await hold([256, 256, dug.min], 1500); await page.keyboard.up('Shift');
  check('Shift smooths', (await ground()).min > dug.min * 0.7, (await ground()).min);
  // Off every vertex: the smallest brush still does something.
  await fresh({ radius: 64 });
  await hold([256 + 32, 256 + 32, 0], 500);
  check('the smallest brush works between vertices', (await ground()).max > 5, (await ground()).max);
  await page.mouse.move(700, 500);
  await page.keyboard.down('Shift'); await page.mouse.wheel(0, -100); await page.keyboard.up('Shift');
  check('Shift + wheel changes the radius', (await d.eval(() => window.__editor.editor.tools.tools.ground.radius)) === 80, await d.eval(() => window.__editor.editor.tools.tools.ground.radius));

  // ---- Flatten ----
  await fresh({ radius: 192, speed: 192 });
  await hold([256, 256, 0], 1000);
  await page.click('.gp-modes button[data-mode="flatten"]');
  await page.fill('input[aria-label="Height to flatten to"]', '48');
  await page.keyboard.press('Enter');
  await tool({ mode: 'flatten', radius: 384, strength: 0.6, flattenTo: await d.eval(() => window.__editor.editor.tools.tools.ground.flattenTo), edge: 0.4 });
  await hold([256, 256, 100], 1500);
  check('flatten to a typed height', Math.abs((await heightAt(256, 256)) - 48) < 1, await heightAt(256, 256));
  await page.click('.gp-height button:has-text("Pick")');
  await page.mouse.click(...(await d.project([900, 256, 0])));
  check('Pick takes a height from the ground', (await d.eval(() => window.__editor.editor.tools.tools.ground.flattenTo)) === 0);

  // ---- Ramp ----
  await fresh({ radius: 256, speed: 256, edge: 0.3 });
  await hold([512, 256, 0], 800);
  const top = await heightAt(512, 256);
  await tool({ mode: 'ramp', radius: 96, edge: 0.5 });
  const before = await steps();
  await d.drag([-100, 256, 0], [512, 256, top], { steps: 10 });
  await page.waitForTimeout(200);
  const mid = await heightAt(192, 256), want = top * ((192 + 100) / 612);
  check('a ramp is an even slope', Math.abs(mid - want) < top * 0.1, [mid, want]);
  check('a ramp is one undo step', (await steps()) === before + 1);
  await shot('ramp');

  // ---- Walking colours and contours ----
  await tool({ mode: 'raise', radius: 256, speed: 400 });
  await hold([-300, 400, 0], 700);
  await page.mouse.move(700, 700);
  check('the panel names the height under the cursor', /^Height -?\d+ · slope/.test(await page.locator('.gp-under').textContent()), await page.locator('.gp-under').textContent());
  await shot('walk-colours');
  await page.click('.gp-checks label:has-text("Contour lines")');
  await page.locator('button', { hasText: /^top$/i }).first().click();
  await page.waitForTimeout(500);
  await shot('contours');
  await page.locator('button', { hasText: /^3d$/i }).first().click();

  // ---- Below the sky floor ----
  await fresh({ mode: 'lower', speed: 400, radius: 192 });
  await hold([256, 256, 0], 800);
  const depth = () => d.eval(async () => {
    const { mapChecklist } = await import('/src/edit/preflight.ts');
    const list = mapChecklist(window.__editor.editor);
    const c = (list.checks ?? list).find((x) => x.id === 'depth');
    return c ? { detail: c.detail, fix: !!c.fix } : null;
  });
  check('digging through the sky floor shows in the checklist', !!(await depth()), await depth());
  check('lowering the sky floor clears it, and keeps the map sealed', await d.eval(async () => {
    const { mapChecklist } = await import('/src/edit/preflight.ts');
    const ed = window.__editor.editor;
    const find = (id) => { const l = mapChecklist(ed); return (l.checks ?? l).find((x) => x.id === id); };
    find('depth').fix();
    return !find('depth') && find('shell').ok;
  }));

  // ---- Speed on a big map ----
  await d.open('repo:sp_garden_district.vmf');
  await d.eval(async () => (await import('/src/ui/toolbar.ts')).setToolButtons(window.__editor.editor, 'ground'));
  await tool({ radius: 256 });
  const perf = await d.eval(async () => {
    const ed = window.__editor.editor, t = ed.tools.tools.ground;
    const { readDisp } = await import('/src/edit/terrain.ts');
    const V = ed.camera.position.constructor;
    const patches = ed.doc.allSolids().filter((s) => s.isDisplacement);
    const p = readDisp(patches[Math.floor(patches.length / 2)]).bounds.getCenter(new V());
    ed.camera.position.set(p.x, p.y - 500, p.z + 900);
    ed.controls.lookAt(p);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const at = p.clone().project(ed.camera);
    const n = { x: at.x, y: at.y };
    const time = (fn) => { const t0 = performance.now(); fn(); return performance.now() - t0; };
    const e = new PointerEvent('pointermove');
    const ndc = { x: n.x, y: n.y, clone() { return this; } };
    t.hoverAt(ndc);
    const down = time(() => t.down(e, ndc));
    const frames = [];
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 30));
      ndc.x = n.x + i * 0.005;
      frames.push(time(() => { t.move(e, ndc); t.tick(); }));
    }
    const up = time(() => t.up());
    const undo = time(() => { ed.history.undo(); ed.changed(); });
    const r = (v) => Math.round(v * 10) / 10;
    return { patches: patches.length, down: r(down), move: r(frames.sort((a, b) => a - b)[15]), worst: r(frames.at(-1)), up: r(up), undo: r(undo) };
  });
  check('a stroke on 504 patches keeps up (under 30 ms a step)', perf.move < 30 && perf.down < 40, perf);
});

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
