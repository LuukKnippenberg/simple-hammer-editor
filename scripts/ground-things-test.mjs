// The ground and what stands on it (src/edit/terrainEdit.ts, footprints.ts, fitGround.ts, mirror.ts) in the real
// editor: props and fences move along, the ground under roads and buildings is locked, Fit ground, and Mirror. Saves
// nothing. Exits non-zero when a check fails.
//   SHE_PORT=5204 node scripts/ground-things-test.mjs [--shots <dir>]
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
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

await withEditor(async (d, page) => {
  await page.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()));
  const shot = async (name) => { if (shotsAt) { await page.waitForTimeout(500); await page.screenshot({ path: join(shotsAt, `${name}.png`) }); } };
  const tool = (o = {}) => d.eval((o) => {
    const ed = window.__editor.editor;
    Object.assign(ed.tools.tools.ground, { mode: 'raise', radius: 192, speed: 256, edge: 1, strength: 0.35, flattenTo: null, hillShape: 'round', hillRadius: 320, hillHeight: 128, levelMode: 'up', levelStep: 128, rock: null, dirt: false, lock: true, mirrorMode: 'off', middle: null, ...o });
    ed.emit('ground');
  }, o);
  const ground = () => d.eval(async () => (await import('/src/ui/toolbar.ts')).setToolButtons(window.__editor.editor, 'ground'));
  const fresh = async (o) => {
    await d.eval(async () => {
      const { buildTemplate } = await import('/src/lw/mapTemplates.ts');
      window.__editor.editor.loadDocument(buildTemplate({ kind: 'annihilation', players: 2, size: 'medium' }).doc, 'hlw_scratch.vmf');
    });
    await ground();
    await d.settle(2000);
    await d.view([0, -1500, 1500], [0, 100, 0]);
    await tool(o);
    await page.waitForTimeout(200);
  };
  const heightAt = (x, y) => d.eval(([x, y]) => window.__editor.editor.tools.tools.ground.terrainAt(x, y)?.z, [x, y]);
  const steps = () => d.eval(() => window.__editor.editor.history.position);
  const undo = () => d.eval(() => window.__editor.editor.undo());
  const status = () => d.eval(() => window.__editor.editor.status);
  const hold = async (p, ms = 700) => {
    const [x, y] = await d.project(p);
    await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up(); await page.waitForTimeout(150);
  };
  const click = async (p) => { const [x, y] = await d.project(p); await page.mouse.click(x, y); await page.waitForTimeout(250); };
  const drag = async (a, b) => {
    const [x, y] = await d.project(a), [u, v] = await d.project(b);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(u, v, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(300);
  };
  const prop = (x, y, z = 0, model = 'models/props_junk/trashdumpster02.mdl') => d.eval(async ([x, y, z, model]) => {
    const { Vector3 } = await import('/node_modules/.vite/deps/three.js');
    const { entityNode } = await import('/src/edit/actions.ts');
    const ed = window.__editor.editor;
    const e = ed.doc.addEntity(entityNode(ed, 'prop_static', new Vector3(x, y, z), { model, angles: '0 0 0' }));
    ed.history.added('prop', [], [e]);
    ed.changed();
    (window.__props ??= []).push(e);
    return window.__props.length - 1;
  }, [x, y, z, model]);
  const propZ = (i) => d.eval((i) => window.__props[i].origin.z, i);
  const road = (points) => d.eval(async (points) => {
    const { Vector3 } = await import('/node_modules/.vite/deps/three.js');
    const { rebuildRoads } = await import('/src/gen/roadAction.ts');
    const { defaultRoad } = await import('/src/gen/roads.ts');
    const ed = window.__editor.editor;
    window.__road = rebuildRoads(ed, 'Road', { add: defaultRoad('asphalt', points.map((p) => new Vector3(...p))) });
  }, points);
  const select = (what) => d.eval(async (what) => {
    (await import('/src/ui/toolbar.ts')).setToolButtons(window.__editor.editor, 'select');
    const ed = window.__editor.editor;
    if (what === 'road') ed.selection.set([], [window.__road]);
    if (what === 'brush') ed.selection.set([window.__brush]);
    if (what === 'none') ed.selection.clear();
  }, what);
  const brush = (a, b) => d.eval(async ([a, b]) => {
    const { Vector3 } = await import('/node_modules/.vite/deps/three.js');
    const { boxSolid } = await import('/src/edit/brushes.ts');
    const ed = window.__editor.editor;
    window.__brush = ed.doc.addSolid(boxSolid(ed.doc, new Vector3(...a), new Vector3(...b), 'BRICK/BRICKWALL001A'));
    ed.history.added('brush', [window.__brush]);
    ed.changed();
  }, [a, b]);
  const fit = async () => {
    const b = page.locator('button.fit-ground');
    if (await b.count() !== 1) return false;
    await b.click();
    await page.waitForTimeout(400);
    return true;
  };

  await d.open('repo:shapes_demo.vmf');

  // ---- Things move along ----
  await fresh();
  const [mid, far] = [await prop(0, 0), await prop(900, 0)];
  const before = await steps();
  {
    const [x, y] = await d.project([0, 0, 0]);
    await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(500);
    const during = await propZ(mid);
    check('a prop rises while the button is held', during > 20, during);
    await page.mouse.up(); await page.waitForTimeout(200);
  }
  check('and stands exactly on the ground', near(await propZ(mid), await heightAt(0, 0), 0.1), [await propZ(mid), await heightAt(0, 0)]);
  check('one further away stays', (await propZ(far)) === 0);
  check('ground and prop are one undo step', (await steps()) === before + 1);
  await undo();
  check('undo takes both back', (await propZ(mid)) === 0 && (await heightAt(0, 0)) === 0);

  await tool({ mode: 'hill' });
  {
    const a = await d.project([0, 0, 0]), b = await d.project([400, 0, 0]);
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(200);
    const up = await propZ(mid);
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    check('a prop goes along with a hill\'s preview, and back on Esc', up > 100 && (await propZ(mid)) === 0, [up, await propZ(mid)]);
  }

  // ---- Locked ground ----
  await fresh();
  await road([[-1200, 0, 0], [1200, 0, 0]]);
  await d.settle(500);
  await hold([0, 0, 0]);
  check('the ground under a road stays', near(await heightAt(0, 0), 0, 0.01), await heightAt(0, 0));
  check('the panel and the status say why', /locked under a road/.test(await page.locator('.gp-under').textContent()) && /locked under a road/.test(await status()), await status());
  check('and the ring is red', await d.eval(() => window.__editor.editor.tools.tools.ground.ring.material.color.getHex() === 0xff5a48));
  await shot('locked');
  await hold([0, 420, 0], 1000);
  check('beside it the brush works', (await heightAt(0, 420)) > 60, await heightAt(0, 420));
  check('and still not under it', near(await heightAt(0, 200), 0, 0.01), await heightAt(0, 200));
  await page.locator('label.check', { hasText: 'Lock ground under buildings' }).locator('input').click();
  await hold([0, 0, 0]);
  check('unlocked, the ground under it rises', (await heightAt(0, 0)) > 40, await heightAt(0, 0));

  await fresh();
  await brush([-64, -64, 0], [64, 64, 128]);
  await d.settle(500);
  await hold([0, -100, 0]);
  check('a hand-made brush locks the ground it stands on', near(await heightAt(0, -100), 0, 0.01), await heightAt(0, -100));
  await tool({ mode: 'level' });
  await click([300, 0, 0]);
  check('levels end at locked ground with a cliff', near(await heightAt(320, 0), 128, 0.1) && near(await heightAt(100, 0), 0, 0.1), [await heightAt(320, 0), await heightAt(100, 0)]);

  // ---- Fit ground ----
  await fresh({ lock: false });
  await road([[-1400, -200, 0], [0, 0, 0], [1400, 200, 0]]);
  const rider = await prop(0, 420);
  await tool({ mode: 'hill', lock: false });
  await click([0, 100, 0]);
  check('a hill over a road buries it', (await heightAt(0, 0)) > 60, await heightAt(0, 0));
  const onHill = await propZ(rider);
  await shot('fit-before');
  await select('road');
  await page.waitForTimeout(300);
  const s0 = await steps();
  check('a road has a Fit ground button', await fit());
  check('it cuts the hill away', near(await heightAt(0, 0), 0, 1.5), await heightAt(0, 0));
  check('what stands on the hill goes down with it', near(await propZ(rider), await heightAt(0, 420), 0.1), [onHill, await propZ(rider)]);
  check('one undo step', (await steps()) === s0 + 1);
  await shot('fit-after');
  await fit();
  check('a second time does nothing', (await steps()) === s0 + 1);
  await undo();
  check('undo brings the hill back', (await heightAt(0, 0)) > 60);

  await fresh();
  await tool({ mode: 'hill', hillRadius: 700 });
  await click([0, 100, 0]);
  await brush([-128, -28, 64], [128, 228, 200]);
  await select('brush');
  await page.waitForTimeout(300);
  check('a block has a Fit ground button', await fit());
  check('it makes a level site', near(await heightAt(0, 100), 64, 0.1) && near(await heightAt(180, 100), 64, 0.1), [await heightAt(0, 100), await heightAt(180, 100)]);
  await shot('fit-block');

  // ---- The road's Fit to ground toggle ----
  await fresh({ mode: 'hill' });
  const onTop = await prop(0, 300);
  await click([0, 100, 0]);
  const hillAt = { road: await heightAt(0, 100), beside: await heightAt(0, 200), prop: await propZ(onTop) };
  const top = await steps();
  await d.eval(() => window.__editor.editor.tools.tools.generate.pick('road'));
  await click([-700, 100, 0]);
  await click([700, 100, 0]);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const toggle = page.locator('.gen-panel .row', { hasText: 'Fit to ground' }).locator('input');
  const flip = async () => { await toggle.click(); await page.waitForTimeout(500); };
  const roadWidth = async (v) => { const i = page.locator('.gen-panel .row', { hasText: 'Width' }).locator('input'); await i.fill(String(v)); await i.press('Enter'); await page.waitForTimeout(500); };
  check('the road box has a Fit to ground toggle, off', await toggle.count() === 1 && !(await toggle.isChecked()));
  check('off, the road leaves the hill alone', (await heightAt(0, 100)) === hillAt.road, hillAt);
  await shot('toggle-off');
  await flip();
  check('on, the hill is cut down to the road', near(await heightAt(0, 100), 0, 1.5) && await toggle.isChecked(), await heightAt(0, 100));
  check('road and ground are one undo step', (await steps()) === top + 1, [top, await steps()]);
  await shot('toggle-on');
  await roadWidth(512);
  check('a wider road cuts wider', near(await heightAt(0, 320), 0, 1.5), await heightAt(0, 320));
  await shot('toggle-wide');
  await roadWidth(64);
  check('a narrower one gives the ground back', (await heightAt(0, 300)) > 8 && near(await heightAt(0, 100), 0, 1.5), [await heightAt(0, 300), await heightAt(0, 100)]);
  check('what stands there goes along', near(await propZ(onTop), await heightAt(0, 300), 0.1), [await propZ(onTop), await heightAt(0, 300)]);
  await shot('toggle-narrow');
  await drag([700, 100, 0], [700, 700, 0]);
  await page.waitForTimeout(400);
  check('a moved pin fits the ground again', (await heightAt(0, 100)) > 40 || near(await heightAt(0, 400), 0, 3), [await heightAt(0, 100), await heightAt(0, 400)]);
  check('still one undo step', (await steps()) === top + 1, [top, await steps()]);
  await flip();
  check('off again, the ground is as it was', (await heightAt(0, 100)) === hillAt.road && (await heightAt(0, 200)) === hillAt.beside && (await propZ(onTop)) === hillAt.prop, [await heightAt(0, 100), await propZ(onTop)]);
  await flip();
  check('and on again', (await heightAt(0, 100)) !== hillAt.road);
  const tuned = await heightAt(0, 100);
  await undo();
  check('undo takes back the road and its ground', (await heightAt(0, 100)) === hillAt.road && (await steps()) === top && (await propZ(onTop)) === hillAt.prop, [await heightAt(0, 100), await steps()]);
  await d.eval(() => window.__editor.editor.redo());
  check('redo brings both back', (await heightAt(0, 100)) === tuned);
  // The next road starts with it on; changes in the sidebar count too.
  await undo();
  await click([-700, 100, 0]);
  await click([700, 100, 0]);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  check('the next road is fitted at once', near(await heightAt(0, 100), 0, 1.5) && (await steps()) === top + 1, [await heightAt(0, 100), await steps()]);
  await d.eval(async () => {
    const ed = window.__editor.editor;
    const i = [...document.querySelectorAll('#sidebar .row')].find((r) => r.querySelector('label')?.textContent === 'Width')?.querySelector('input');
    if (i) { i.value = '512'; i.dispatchEvent(new Event('change')); }
  });
  await page.waitForTimeout(500);
  check('a width typed in the sidebar too', near(await heightAt(0, 320), 0, 1.5) && (await steps()) === top + 1, [await heightAt(0, 320), await steps()]);
  await page.locator('.gen-panel button', { hasText: 'Delete' }).click();
  await page.waitForTimeout(400);
  check('Delete puts the ground back', (await heightAt(0, 100)) === hillAt.road, await heightAt(0, 100));
  await d.eval(() => { window.__editor.editor.tools.tools.road.fit = false; });

  // Generated things: a building, an interior and a fence.
  for (const [name, make] of [
    ['a building', async () => d.eval(async () => {
      const { applyBlock, selectBlock } = await import('/src/gen/buildingAction.ts');
      const ed = window.__editor.editor;
      const { detail } = applyBlock(ed, { uid: 'bt', group: 'gt', street: 'none', groupSeed: 1, rect: { x0: -256, y0: -100, x1: 256, y1: 300 }, z: 40, options: { ...ed.tools.tools.generate.options.building, seed: 3 } }, 'Building');
      (await import('/src/ui/toolbar.ts')).setToolButtons(ed, 'select');
      selectBlock(ed, detail);
    })],
    ['a fence', async () => d.eval(async () => {
      const { applyFence, selectFence } = await import('/src/gen/fenceAction.ts');
      const { DEFAULT_FENCE } = await import('/src/gen/fences.ts');
      const ed = window.__editor.editor;
      const { detail } = applyFence(ed, { uid: 'ft', ...DEFAULT_FENCE, points: [{ x: -400, y: 100, z: 40 }, { x: 400, y: 100, z: 40 }], links: [{ from: 0, to: 1 }] }, 'Fence');
      (await import('/src/ui/toolbar.ts')).setToolButtons(ed, 'select');
      selectFence(ed, detail);
    })],
  ]) {
    await fresh();
    await tool({ mode: 'hill', hillRadius: 700 });
    await click([0, 100, 0]);
    await make();
    await page.waitForTimeout(500);
    check(`${name} has a Fit ground button`, await fit());
    check(`the ground fits ${name}`, near(await heightAt(-200, 100), 40, 1) && near(await heightAt(0, 100), 40, 1), [await heightAt(-200, 100), await heightAt(0, 100)]);
    await shot(`fit-${name.split(' ')[1]}`);
    if (name === 'a fence') {
      await ground();
      await tool();
      await hold([0, 100, 40]);
      const zs = await d.eval(() => window.__editor.editor.doc.entities.filter((e) => e.classname === 'prop_static' && e.get('she_fence_id') === 'ft').map((e) => [e.origin.x, e.origin.z]));
      const [lo, hi] = [Math.min(...zs.map((z) => z[1])), Math.max(...zs.map((z) => z[1]))];
      check('a fence follows the ground you raise under it', hi - lo > 20, [lo, hi]);
      await shot('fence-follows');
    }
  }

  // ---- Mirror ----
  await fresh();
  await d.view([0, -1200, 1900], [0, 50, 0]);
  await page.locator('.gp-mirror button[data-value="turn"]').click();
  await page.waitForTimeout(200);
  {
    const [x, y] = await d.project([400, 256, 0]);
    await page.mouse.move(x, y); await page.waitForTimeout(250);
    check('a second ring and the middle show', await d.eval(() => { const t = window.__editor.editor.tools.tools.ground; return t.copy.visible && t.guide.visible; }));
  }
  await shot('mirror-hover');
  const twin = async (p) => [await heightAt(...p), await heightAt(-p[0], -p[1])];
  const s1 = await steps();
  await hold([400, 256, 0]);
  let t = await twin([400, 256]);
  check('raising also raises the other side', t[0] > 40 && near(...t, 0.1), t);
  check('as one undo step', (await steps()) === s1 + 1);
  await undo();
  check('undo takes back both', (await twin([400, 256])).every((z) => z === 0));
  await tool({ mode: 'hill', hillShape: 'bluff', mirrorMode: 'turn' });
  await click([448, 320, 0]);
  for (const p of [[448, 320], [300, 320], [600, 250], [448, 500]]) { t = await twin(p); check(`a bluff is the same on both sides at ${p}`, near(...t, 0.2) && (p[0] !== 448 || p[1] !== 320 || t[0] > 120), t); }
  await shot('mirror-hill');
  await undo();
  await tool({ mode: 'level', mirrorMode: 'turn', rock: 'NATURE/CLIFF03B' });
  await drag([300, 200, 0], [500, 300, 0]);
  t = await twin([400, 256]);
  check('levels too, with rock on both', near(...t, 0.1) && near(t[0], 128, 0.1) && await d.eval(() => {
    const xs = window.__editor.editor.doc.worldEntity.solids.filter((s) => s.node.child('editor')?.get('she_cliff') !== undefined).map((s) => window.__editor.editor.world.solidBounds(s).min.x);
    return xs.some((x) => x > 100) && xs.some((x) => x < -200);
  }), t);
  await shot('mirror-level');
  await undo();
  await tool({ mode: 'ramp', mirrorMode: 'x', flattenTo: null });
  await d.eval(() => { const t = window.__editor.editor.tools.tools.ground; t.mode = 'hill'; t.hillShape = 'plateau'; window.__editor.editor.emit('ground'); });
  await click([704, 256, 0]);
  check('left-right: a plateau on both sides', near(await heightAt(704, 256), 128, 0.5) && near(await heightAt(-704, 256), 128, 0.5), [await heightAt(704, 256), await heightAt(-704, 256)]);
  await tool({ mode: 'ramp', mirrorMode: 'x', radius: 96 });
  await drag([192, 256, 0], [600, 256, 120]);
  t = [await heightAt(400, 256), await heightAt(-400, 256)];
  check('a ramp on both sides', t[0] > 30 && near(...t, 1), t);
  await shot('mirror-ramp');

  // Paint, and another middle.
  await fresh({ mode: 'paint', mirrorMode: 'y', strength: 1 });
  const alpha = (x, y) => d.eval(async ([x, y]) => {
    const { readDisp, vertexPos } = await import('/src/edit/terrain.ts');
    for (const s of window.__editor.editor.doc.allSolids()) {
      const q = s.isDisplacement && readDisp(s);
      for (let i = 0; q && i < q.size * q.size; i++) { const p = vertexPos(q, i); if (Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1) return q.alphas[i]; }
    }
  }, [x, y]);
  await click([256, 384, 0]);
  check('paint is mirrored, top and bottom', (await alpha(256, 384)) > 200 && (await alpha(256, -384)) > 200, [await alpha(256, 384), await alpha(256, -384)]);
  await tool({ mode: 'raise', mirrorMode: 'x' });
  check('the middle has its own row', (await page.locator('.gp-middle').count()) === 1);
  await page.locator('.gp-middle button', { hasText: 'Set' }).click();
  await click([256, 0, 0]);
  const m = await d.eval(() => window.__editor.editor.tools.tools.ground.mirrorMiddle);
  check('Set takes it from a click', near(m.x, 256, 16), m);
  await hold([0, 256, 0]);
  t = [await heightAt(0, 256), await heightAt(2 * m.x, 256)];
  check('and the map is mirrored there', t[0] > 40 && near(...t, 3), t);
  await shot('middle');
  check('no errors in the console', d.errors === undefined || !d.errors.length, d.errors);
});
console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);
