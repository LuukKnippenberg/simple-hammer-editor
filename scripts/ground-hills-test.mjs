// Hills, craters and height levels with the Ground tool (src/edit/groundTool.ts, landforms.ts) in the real editor,
// dirt on their steep sides, rock faces on cliffs (cliffs.ts), and the checklist's camera blocks and Reachable on foot. Saves nothing. Exits non-zero
// when a check fails.
//   SHE_PORT=5203 node scripts/ground-hills-test.mjs [--shots <dir>]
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
  const shot = async (name) => { if (shotsAt) { await page.waitForTimeout(500); await page.screenshot({ path: join(shotsAt, `${name}.png`) }); } };
  const tool = (o = {}) => d.eval((o) => {
    const ed = window.__editor.editor;
    Object.assign(ed.tools.tools.ground, { mode: 'hill', hillShape: 'round', hillRadius: 384, hillHeight: 128, radius: 256, levelMode: 'up', levelStep: 128, dirt: true, rock: null, ...o });
    ed.emit('ground');
  }, o);
  const fresh = async (o) => {
    await d.eval(async () => {
      const { buildTemplate } = await import('/src/lw/mapTemplates.ts');
      const ed = window.__editor.editor;
      ed.loadDocument(buildTemplate({ kind: 'annihilation', players: 2, size: 'medium' }).doc, 'hlw_scratch.vmf');
      (await import('/src/ui/toolbar.ts')).setToolButtons(ed, 'ground');
    });
    await d.settle(2500);
    await d.view([256, -1100, 1000], [256, 256, 0]);
    await tool(o);
    await page.waitForTimeout(200);
  };
  const heightAt = (x, y) => d.eval(([x, y]) => window.__editor.editor.tools.tools.ground.terrainAt(x, y)?.z, [x, y]);
  const steps = () => d.eval(() => window.__editor.editor.history.position);
  const g = () => d.eval(() => { const t = window.__editor.editor.tools.tools.ground; return { r: t.hillRadius, h: t.hillHeight, busy: !!t.hill }; });
  const ground = () => d.eval(async () => {
    const { readDisp, vertexPos } = await import('/src/edit/terrain.ts');
    let max = -Infinity, min = Infinity, dirt = 0, gap = 0;
    const at = new Map();
    for (const s of window.__editor.editor.doc.allSolids()) {
      if (!s.isDisplacement) continue;
      const q = readDisp(s);
      for (let i = 0; i < q.size * q.size; i++) {
        const p = vertexPos(q, i), k = `${Math.round(p.x)},${Math.round(p.y)}`, v = at.get(k) ?? [p.z, p.z];
        max = Math.max(max, p.z); min = Math.min(min, p.z);
        at.set(k, [Math.min(v[0], p.z), Math.max(v[1], p.z)]);
        if (p.z > 1 && q.alphas[i] > 100) dirt++;
      }
    }
    for (const [a, b] of at.values()) gap = Math.max(gap, b - a);
    return { max: Math.round(max * 10) / 10, min: Math.round(min * 10) / 10, dirt, gap: Math.round(gap * 100) / 100 };
  });
  const click = async (p) => { const [x, y] = await d.project(p); await page.mouse.click(x, y); await page.waitForTimeout(250); };
  const undo = () => d.eval(() => window.__editor.editor.undo());
  const checks = () => d.eval(async () => {
    const { mapChecklist } = await import('/src/edit/preflight.ts');
    return Object.fromEntries(mapChecklist(window.__editor.editor).checks.map((c) => [c.id, { ok: c.ok, detail: c.detail }]));
  });
  const settled = async () => { await page.waitForTimeout(4000); return checks(); };

  await d.open('repo:shapes_demo.vmf');

  // ---- Hills ----
  await fresh();
  check('the panel has Hill, Levels and Ramp', (await page.locator('.gp-modes button').allTextContents()).slice(-3).join() === 'Hill,Levels,Ramp');
  await click([512, 512, 0]);
  check('a click places a hill of the size set', (await ground()).max === 128, await ground());
  check('one undo step', (await steps()) === 1);
  // The New map paints a little dirt of its own.
  check('a walkable hill gets no dirt', (await ground()).dirt <= 1, (await ground()).dirt);
  await undo();
  check('undo takes it away', (await ground()).max === 0);

  // Dragged out, then pulled up, and placed with a click.
  {
    const a = await d.project([512, 512, 0]), b = await d.project([1024, 512, 0]);
    await page.mouse.move(...a); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(a[0] + (b[0] - a[0]) * i / 8, a[1] + (b[1] - a[1]) * i / 8);
    await page.mouse.up();
    const sized = await g();
    check('dragging sets the size', Math.abs(sized.r - 512) <= 32 && sized.busy, sized);
    await page.mouse.move(b[0], b[1] - 90, { steps: 5 });
    await page.waitForTimeout(200);
    const pulled = await g();
    check('moving up makes it higher', pulled.h > 180, pulled);
    check('the preview is on the ground', Math.abs((await heightAt(512, 512)) - pulled.h) < 1, await heightAt(512, 512));
    await shot('hill-preview');
    await page.mouse.down(); await page.mouse.up();
    await page.waitForTimeout(200);
    check('a click places it as one undo step', !(await g()).busy && (await steps()) === 1 && (await ground()).gap < 0.05, await ground());
    // Esc leaves nothing behind.
    const before = await ground();
    const c = await d.project([-300, 300, 0]);
    await page.mouse.move(...c); await page.mouse.down(); await page.mouse.move(c[0] + 150, c[1], { steps: 4 }); await page.mouse.up();
    await page.mouse.move(c[0] + 150, c[1] + 200, { steps: 4 });
    await page.waitForTimeout(200);
    check('pulling down digs', (await ground()).min < -10, (await ground()).min);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    check('Esc takes the preview away', JSON.stringify(await ground()) === JSON.stringify(before) && (await steps()) === 1, await ground());
  }

  // The other shapes.
  await fresh();
  for (const [i, hillShape] of ['round', 'plateau', 'bluff', 'rough'].entries()) {
    await tool({ hillShape, hillRadius: 288, hillHeight: 160 });
    await click([-400 + i * 640, 320 + (i % 2) * 500, 0]);
  }
  await tool({ hillRadius: 320, hillHeight: -200 });
  await click([256, -200, 0]);
  const all = await ground();
  check('shapes and a crater', all.max >= 160 && all.min === -200 && all.gap < 0.05 && all.dirt > 0, all);
  check('a deep crater lowers the sky floor', !(await checks()).depth);
  await page.mouse.move(700, 760);
  await shot('hills');

  // ---- Levels ----
  await fresh({ mode: 'level' });
  await d.drag([300, 600, 0], [900, 600, 0], { steps: 12 });
  await page.waitForTimeout(250);
  const up = await ground();
  check('a level is 128 up, flat, with dirt on its cliffs', up.max === 128 && up.dirt > 10 && up.gap < 0.05, up);
  check('its edges are too steep for everyone', await d.eval(async () => {
    const { readDisp } = await import('/src/edit/terrain.ts');
    const { steepest } = await import('/src/edit/landforms.ts');
    const ed = window.__editor.editor, V = ed.camera.position.constructor;
    return steepest(ed.doc.allSolids().filter((s) => s.isDisplacement).map(readDisp), new V(600, 600, 0), 600) > 60;
  }));
  await click([600, 600, 128]);
  check('a second level on top', (await ground()).max === 256, (await ground()).max);
  await page.keyboard.down('Control'); await click([100, -250, 0]); await page.keyboard.up('Control');
  check('Ctrl goes down', (await ground()).min === -128, (await ground()).min);
  await page.mouse.move(700, 780);
  await shot('levels');

  // ---- Rock faces ----
  const rock = () => d.eval(async () => {
    const { isCliff, cliffMaterial, traceCliffs, groundOf } = await import('/src/edit/cliffs.ts');
    const ed = window.__editor.editor, own = ed.doc.worldEntity.solids.filter(isCliff);
    return { walls: own.length, rock: [...new Set(own.map(cliffMaterial))].join(), cliffs: traceCliffs(groundOf(ed.doc)).length };
  });
  await fresh({ mode: 'level' });
  check('the panel offers rock for cliffs', (await page.locator('.gp-rock').allTextContents()).join() === 'None,Crag,Ledges,Earth,Bare');
  await click([300, 500, 0]);
  check('without rock a level has none', (await rock()).walls === 0);
  await page.click('.gp-rock[data-rock="NATURE/CLIFF03A"]');
  await d.drag([600, 500, 0], [1000, 500, 0], { steps: 8 });
  await page.waitForTimeout(250);
  const ledges = await rock();
  check('with it, the cliffs a drag makes get rock', ledges.walls > 4 && ledges.rock === 'NATURE/CLIFF03A' && (await steps()) === 2, ledges);
  await shot('rock');
  await undo();
  check('undo takes them away along with the level', (await rock()).walls === 0);
  await d.eval(() => window.__editor.editor.redo());
  check('and redo brings them back', (await rock()).walls === ledges.walls);
  await tool({ mode: 'ramp', radius: 112 });
  await d.drag([700, -100, 0], [700, 330, 128], { steps: 8 });
  await page.waitForTimeout(250);
  const cutRock = await rock();
  check('a ramp cuts through them', cutRock.walls > 0 && cutRock.walls < ledges.walls && (await d.eval(() => window.__editor.editor.world.column(700, 100).ups.filter((f) => f.z > 20 && f.nz < 0.7).length)) === 0, cutRock);
  await tool({ mode: 'paint', radius: 256, set: 'NATURE/BLEND_GRASS01_MUD01' });
  await click([700, 330, 128]);
  check('painting leaves them alone', JSON.stringify(await rock()) === JSON.stringify(cutRock), await rock());
  await tool({ mode: 'level' });
  await page.click('.gp-rock[data-rock=""]');
  await page.click('.gp-allrock');
  check('None takes all of them away', (await rock()).walls === 0);
  await page.click('.gp-rock[data-rock="NATURE/CLIFF04A"]');
  await page.click('.gp-allrock');
  check('Use on all cliffs gives every cliff rock', (await rock()).walls > 0 && (await rock()).rock === 'NATURE/CLIFF04A', await rock());

  // ---- Reachable on foot, and camera blocks ----
  await fresh({ mode: 'level', radius: 200, rock: 'NATURE/CLIFF03B' });
  const flat = await settled();
  check('a flat map: everything can be reached', flat.reach?.ok === true, flat.reach);
  // A plateau under a requisition point, without a way up.
  const point = await d.eval(() => window.__editor.editor.doc.entities.find((e) => e.classname === 'control_point').origin.toArray());
  await d.view([point[0], point[1] - 1100, 1000], point);
  const beside = [point[0] + 150, point[1] - 60, 0];
  await click(beside);
  const cut = await settled();
  check('a point on a cliff can\'t be reached', cut.reach?.ok === false && /1 requisition point/.test(cut.reach.detail), cut.reach);
  await shot('unreachable');
  await tool({ mode: 'ramp', radius: 128 });
  const high = await heightAt(...beside);
  await d.drag([beside[0] + 520, beside[1], 0], [beside[0] + 120, beside[1], high], { steps: 10 });
  const ramp = await settled();
  check('a ramp makes it reachable', ramp.reach?.ok === true, ramp.reach);

  await fresh({ hillHeight: 320, hillRadius: 640, hillShape: 'plateau' });
  await click([512, 512, 0]);
  check('a hill of 320 asks for camera blocks', (await checks()).camerablocks?.ok === false, (await checks()).camerablocks);
  const blocks = await d.eval(async () => {
    const { mapChecklist } = await import('/src/edit/preflight.ts');
    const ed = window.__editor.editor;
    const b = ed.doc.entities.find((e) => e.classname === 'func_map_boundary');
    const n = b.solids.length;
    mapChecklist(ed).checks.find((c) => c.id === 'camerablocks').fix();
    const e2 = ed.doc.entities.find((e) => e.classname === 'func_map_boundary');
    const out = { added: e2.solids.length - n, left: !!mapChecklist(ed).checks.find((c) => c.id === 'camerablocks') };
    ed.undo();
    out.undone = ed.doc.entities.find((e) => e.classname === 'func_map_boundary').solids.length === n;
    ed.redo();
    out.redone = !mapChecklist(ed).checks.find((c) => c.id === 'camerablocks');
    return out;
  });
  check('the fix adds them in one undo step', blocks.added > 0 && !blocks.left && blocks.undone && blocks.redone, blocks);

  // ---- Dirt on all steep slopes ----
  await fresh({ dirt: false, hillRadius: 160, hillHeight: 200 });
  await click([512, 512, 0]);
  check('no dirt without the checkbox', (await ground()).dirt <= 1);
  await page.click('.gp-tabs button[data-tab="paint"]');
  await page.click('button:has-text("Dirt on all steep slopes")');
  check('the Paint tab paints all steep slopes', (await ground()).dirt > 5, (await ground()).dirt);
  await undo();
  check('in one undo step', (await ground()).dirt <= 1);
});

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
