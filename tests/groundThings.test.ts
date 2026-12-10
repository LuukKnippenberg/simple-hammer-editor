import { describe, expect, it } from 'vitest';
import { Vector3, type Raycaster } from 'three';
import { VmfDocument, type MapEntity } from '../src/vmf/map.ts';
import { terrainPatch } from '../src/gen/layout.ts';
import { dab, readDisp, vertexPos, type Disp } from '../src/edit/terrain.ts';
import { hillTerrain, levelTerrain, type Hill } from '../src/edit/landforms.ts';
import { TerrainEdit } from '../src/edit/terrainEdit.ts';
import { GroundLock, brushFootprints, footprintOf } from '../src/edit/footprints.ts';
import { groundHeight, groundPoint } from '../src/edit/standing.ts';
import { fitGround } from '../src/edit/fitGround.ts';
import { Mirror, mapMiddle } from '../src/edit/mirror.ts';
import { entityNode } from '../src/edit/actions.ts';
import { boxSolid } from '../src/edit/brushes.ts';
import { buildRoads, defaultRoad, roadEntityNode } from '../src/gen/roads.ts';
import { buildBrushFaces } from '../src/geom/brush.ts';
import { addStoredFence, fenceOf } from '../src/gen/fenceStore.ts';
import { DEFAULT_FENCE } from '../src/gen/fences.ts';
import { encodeBlock } from '../src/gen/buildingStore.ts';
import { powerlineEntities, powerlineOf } from '../src/gen/powerlines.ts';
import type { Editor } from '../src/editor.ts';
import { stubEditor } from './stubEditor.ts';

/** Ground at z = 0 from (-1024, -1024) to (1024, 1024), in an editor. */
function ground(): Editor {
  const doc = VmfDocument.empty();
  for (let x = -1024; x < 1024; x += 512) for (let y = -1024; y < 1024; y += 512) doc.addSolid(terrainPatch(doc, x, y, 512, 'NATURE/BLENDGRASSDIRT01A', () => 0, () => 0));
  return stubEditor(doc);
}
const read = (ed: Editor): Disp[] => ed.doc.allSolids().filter((s) => s.isDisplacement).map((s) => readDisp(s)!);
/** The ground at a point, of every patch there. */
const heights = (ed: Editor, x: number, y: number) => read(ed).flatMap((d) => { const g = groundPoint(d, x, y); return g ? [groundHeight(d, g)] : []; });
const at = (ed: Editor, x: number, y: number) => heights(ed, x, y)[0];
const seams = (ed: Editor) => Math.max(...read(ed).flatMap((d) => Array.from({ length: d.size * d.size }, (_, i) => {
  const p = vertexPos(d, i), z = heights(ed, p.x, p.y);
  return Math.max(...z) - Math.min(...z);
})));
const put = (ed: Editor, classname: string, x: number, y: number, z: number, keys: Record<string, string> = {}): MapEntity =>
  ed.doc.addEntity(entityNode(ed, classname, new Vector3(x, y, z), keys));
const hill = (o: Partial<Hill> = {}): Hill => ({ shape: 'plateau', radius: 400, height: 128, dir: 0, seed: 1, ...o });
const raise = (ed: Editor, p = new Vector3(), o: Partial<Hill> = {}, lock: GroundLock | null = null) => {
  const edit = new TerrainEdit(ed, { lock });
  const ds = edit.near(p, 600);
  edit.shape(ds, () => hillTerrain(ds, p, hill(o)));
  return edit;
};
const road = (ed: Editor, points: [number, number, number][]): MapEntity =>
  ed.doc.addEntity(roadEntityNode(ed.doc, defaultRoad('asphalt', points.map((p) => new Vector3(...p))), [boxSolid(ed.doc, new Vector3(0, 0, 0), new Vector3(8, 8, 8), 'A')]));
const building = (ed: Editor, x0: number, y0: number, x1: number, y1: number, z: number, angle = 0): MapEntity =>
  ed.doc.addEntity(entityNode(ed, 'func_detail', null, { she_buildings: encodeBlock({ uid: 'b1', group: 'g1', street: 'none', groupSeed: 1, rect: { x0, y0, x1, y1 }, z, angle, options: { seed: 1 } as never }) }));

describe('things on the ground', () => {
  it('go up with it, all in one undo step, and down again', () => {
    const ed = ground();
    const prop = put(ed, 'prop_static', 10, 20, 0), start = put(ed, 'info_start_wars', 0, 0, 8), far = put(ed, 'prop_static', 900, 900, 0);
    const decal = put(ed, 'info_overlay', 30, 30, 0, { BasisOrigin: '30 30 0' });
    raise(ed).finish('Hill');
    expect(prop.origin!.z).toBeCloseTo(128);
    expect(start.origin!.z).toBeCloseTo(136);
    expect(decal.get('BasisOrigin')).toBe('30 30 128');
    expect(far.origin!.z).toBe(0);
    expect(ed.history.position).toBe(1);
    ed.history.undo();
    expect([prop, start, decal].map((e) => e.origin!.z)).toEqual([0, 8, 0]);
    expect(at(ed, 0, 0)).toBe(0);
    ed.history.redo();
    expect(prop.origin!.z).toBeCloseTo(128);
  });

  it('follows the slope exactly, between the ground\'s points too', () => {
    const ed = ground();
    const props = [[203, 47], [-231, 118], [91, -277]].map(([x, y]) => put(ed, 'prop_static', x, y, -5));
    raise(ed, new Vector3(), { shape: 'round' }).finish('Hill');
    for (const p of props) expect(p.origin!.z).toBeCloseTo(at(ed, p.origin!.x, p.origin!.y) - 5, 1);
  });

  it('leaves cameras, logic, cables, parts of buildings and things high up where they are', () => {
    const ed = ground();
    const all = [put(ed, 'point_viewcontrol', 0, 0, 8), put(ed, 'logic_auto', 0, 0, 8), put(ed, 'move_rope', 0, 0, 100), put(ed, 'prop_static', 0, 0, 0, { she_building_id: 'b1' }), put(ed, 'prop_static', 0, 0, 400)];
    const before = all.map((e) => e.get('origin'));
    raise(ed).finish('Hill');
    expect(all.map((e) => e.get('origin'))).toEqual(before);
  });

  it('leaves what stands on a brush', () => {
    const ed = ground();
    const onRoof = put(ed, 'prop_static', 0, 0, 100), beside = put(ed, 'prop_static', 64, 64, 0);
    ed.world.raycast = ((ray: Raycaster) => (ray.ray.origin.x === 0 && ray.far > 16 ? { point: new Vector3(0, 0, 100) } : null)) as never;
    raise(ed).finish('Hill');
    expect(onRoof.origin!.z).toBe(100);
    expect(beside.origin!.z).toBeCloseTo(128);
  });

  it('are put back when a hill is taken back', () => {
    const ed = ground();
    const prop = put(ed, 'prop_static', 0, 0, 0);
    prop.set('origin', '0.50 0 0');
    const edit = raise(ed);
    expect(prop.origin!.z).toBeGreaterThan(100);
    edit.restore();
    expect(prop.get('origin')).toBe('0.50 0 0');
    expect(ed.history.position).toBe(0);
  });

  it('a powerline takes its cables along and remembers the height of its points', () => {
    const ed = ground();
    const spec = { points: [new Vector3(-600, 0, 0), new Vector3(0, 0, 0), new Vector3(600, 0, 0)], pole: 'wooden' as const, spacing: 600, slack: 0.05 };
    for (const e of powerlineEntities(spec, 'power1')) put(ed, e.classname, e.origin.x, e.origin.y, e.origin.z, e.keys);
    const before = ed.doc.entities.map((e) => e.origin!.z);
    raise(ed, new Vector3(), { radius: 300 }).finish('Hill');
    ed.doc.entities.forEach((e, i) => expect(e.origin!.z - before[i], e.get('targetname')).toBeCloseTo(Math.abs(e.origin!.x) < 100 ? 128 : 0));
    expect(powerlineOf(ed.doc.entities, ed.doc.entities[0])!.spec.points.map((p) => p.z)).toEqual([0, 128, 0]);
    ed.history.undo();
    expect(powerlineOf(ed.doc.entities, ed.doc.entities[0])!.spec.points[1].z).toBe(0);
  });

  it('a fence is built again on the ground', () => {
    const ed = ground();
    addStoredFence(ed.doc, { uid: 'f1', ...DEFAULT_FENCE, points: [{ x: 0, y: 0, z: 0 }, { x: 800, y: 0, z: 0 }], links: [{ from: 0, to: 1, doors: [] }] });
    const fence = ed.doc.entities.find(fenceOf)!;
    raise(ed).finish('Hill');
    expect(fenceOf(fence)!.points.map((p) => p.z)).toEqual([128, 0]);
    expect(ed.history.position).toBe(1);
    ed.history.undo();
    expect(fenceOf(fence)!.points.map((p) => p.z)).toEqual([0, 0]);
  });
});

describe('locked ground', () => {
  it('stays under a road while the ground beside it rises, without tearing', () => {
    const ed = ground();
    road(ed, [[-1000, 0, 0], [1000, 0, 0]]);
    raise(ed, new Vector3(0, 300, 0), { radius: 600 }, new GroundLock(ed)).finish('Hill');
    for (let x = -900; x <= 900; x += 50) for (let y = -230; y <= 230; y += 46) for (const z of heights(ed, x, y)) expect(Math.abs(z)).toBeLessThan(0.01);
    expect(at(ed, 0, 448)).toBeGreaterThan(100);
    expect(seams(ed)).toBeLessThan(0.01);
  });

  it('is free when unlocked', () => {
    const ed = ground();
    road(ed, [[-1000, 0, 0], [1000, 0, 0]]);
    raise(ed).finish('Hill');
    expect(at(ed, 0, 0)).toBeCloseTo(128);
  });

  it('makes a clean cliff of a level, not a slope', () => {
    const ed = ground();
    building(ed, -128, -128, 128, 128, 0);
    const edit = new TerrainEdit(ed, { lock: new GroundLock(ed) });
    const ds = edit.near(new Vector3(), 500);
    edit.shape(ds, () => levelTerrain(ds, new Vector3(), 500, 128, 'up'), true);
    const zs = new Set(read(ed).flatMap((d) => Array.from({ length: d.size * d.size }, (_, i) => Math.round(vertexPos(d, i).z))));
    expect([...zs].sort((a, b) => a - b)).toEqual([0, 128]);
    expect(at(ed, 100, 100)).toBe(0);
  });

  it('counts hand-made brushes that stand on the ground, and no others', () => {
    const ed = ground();
    const box = (x: number, z0: number, z1: number, m = 'BRICK/A') => ed.doc.addSolid(boxSolid(ed.doc, new Vector3(x, 0, z0), new Vector3(x + 64, 64, z1), m));
    box(-900, 0, 128); box(-300, -32, 64); box(300, 200, 300); box(600, 0, 128, 'TOOLS/TOOLSCLIP'); box(900, -200, -100);
    ed.world.raycast = ((ray: Raycaster) => ({ point: new Vector3(ray.ray.origin.x, ray.ray.origin.y, 0) })) as never;
    const lock = new GroundLock(ed);
    expect([-900, -300, 300, 600, 900].map((x) => lock.by(x + 32, 32)?.what)).toEqual(['brush', 'brush', undefined, undefined, undefined]);
    expect(lock.free(-868, 32)).toBe(0);
    expect(lock.free(-868 + 32 + 64 + 64, 32)).toBeCloseTo(0.5);
    expect(lock.free(332, 32)).toBe(1);
  });
});

describe('footprints', () => {
  it('a road ends square and has its height everywhere', () => {
    const f = footprintOf(road(ground(), [[0, 0, 0], [400, 0, 100]]))!;
    expect(f.at(200, 100)).toEqual({ out: 0, z: 50 });
    expect(f.at(200, 332).out).toBeCloseTo(100);
    expect(f.at(-50, 0).out).toBe(50);
  });

  it('a building at an angle', () => {
    const f = footprintOf(building(ground(), -200, -50, 200, 50, 16, 30))!;
    expect(f.at(130, 75).out).toBe(0);
    expect(f.at(130, -75).out).toBeGreaterThan(50);
    expect(f.at(0, 0).z).toBe(16);
  });

  it('of brushes: the lowest ones', () => {
    const { doc } = ground();
    const a = doc.addSolid(boxSolid(doc, new Vector3(0, 0, 10), new Vector3(64, 64, 128), 'A')), roof = doc.addSolid(boxSolid(doc, new Vector3(-64, -64, 128), new Vector3(128, 128, 136), 'A'));
    const fs = brushFootprints([a, roof]);
    expect(fs).toHaveLength(1);
    expect(fs[0].at(32, 32)).toEqual({ out: 0, z: 10 });
    expect(fs[0].at(100, 32).out).toBeCloseTo(36);
  });
});

describe('fit ground', () => {
  it('cuts and fills the ground to a road over a hill and through a dip, with walkable banks', () => {
    const ed = ground();
    raise(ed, new Vector3(-400, 0, 0), { shape: 'round', radius: 400, height: 160 }).finish('Hill');
    raise(ed, new Vector3(500, 100, 0), { shape: 'round', radius: 400, height: -120 }).finish('Dip');
    const before = at(ed, -400, 0);
    const r = road(ed, [[-1000, -60, 0], [-300, 40, 90], [100, 0, 20], [1000, 200, 60]]);
    const f = footprintOf(r)!;
    expect(fitGround(ed, [f], true)).toBeGreaterThan(0);
    for (const p of f.samples!(24)) {
      if (Math.abs(p.x) > 1000) continue;
      // Where the road bends in height, the nearest of its stretches counts.
      const want = f.at(p.x, p.y).z;
      for (const z of heights(ed, p.x, p.y)) { expect(z - want).toBeLessThan(1.5); expect(want - z).toBeLessThan(8); }
    }
    // Every slope away from the road is one units can walk.
    for (const d of read(ed)) {
      for (let i = 0; i < d.size * d.size; i++) {
        const a = vertexPos(d, i), b = i % d.size < d.size - 1 ? vertexPos(d, i + 1) : null;
        if (b) expect(Math.abs(a.z - b.z) / 64).toBeLessThan(Math.tan((36 * Math.PI) / 180) + 0.05);
      }
    }
    expect(seams(ed)).toBeLessThan(0.01);
    ed.history.undo();
    expect(at(ed, -400, 0)).toBe(before);
  });

  it('levels a site for a building, and leaves the one next to it alone', () => {
    const ed = ground();
    raise(ed, new Vector3(), { shape: 'round', radius: 900, height: 200 }).finish('Hill');
    const b = building(ed, -200, -200, 200, 200, 64);
    road(ed, [[-1000, 700, 0], [1000, 700, 0]]);
    const before = at(ed, 0, 700);
    fitGround(ed, [footprintOf(b)!], true);
    for (let x = -240; x <= 240; x += 40) for (const z of heights(ed, x, x / 2)) expect(z).toBeCloseTo(64);
    expect(at(ed, 0, 700)).toBeCloseTo(before);
  });

  it('keeps a fence\'s own points, and does nothing the second time', () => {
    const ed = ground();
    addStoredFence(ed.doc, { uid: 'f1', ...DEFAULT_FENCE, points: [{ x: -400, y: 0, z: 0 }, { x: 400, y: 0, z: 40 }], links: [{ from: 0, to: 1, doors: [] }] });
    const fence = ed.doc.entities.find(fenceOf)!;
    expect(fitGround(ed, [footprintOf(fence)!], true)).toBeGreaterThan(0);
    expect(fenceOf(fence)!.points.map((p) => p.z)).toEqual([0, 40]);
    expect(at(ed, 0, 0)).toBeCloseTo(20, 0);
    expect(fitGround(ed, [footprintOf(fence)!], true)).toBe(0);
  });

  it('says so when there is no ground', () => {
    const ed = stubEditor();
    expect(fitGround(ed, [footprintOf(building(ed, 0, 0, 128, 128, 0))!], true)).toBeNull();
  });
});

describe('roads on fitted ground', () => {
  it.each([
    ['asphalt', [[-900, 48, 4], [100, 48, 247], [532, 48, 258], [900, 48, 258]]],
    ['dirt', [[-992, -496, 0], [-448, -352, 3], [-208, 0, 122], [96, 256, 181], [496, 96, 118], [704, -304, 7], [1000, -448, 0]]],
  ] as ['asphalt' | 'dirt', [number, number, number][]][])('%s: the ground sticks out of it nowhere, and it floats nowhere', (style, points) => {
    const ed = ground();
    raise(ed, new Vector3(100, 100, 0), { shape: 'round', radius: 600, height: 192 }).finish('Hill');
    const spec = defaultRoad(style, points.map((p) => new Vector3(...p)));
    const r = ed.doc.addEntity(roadEntityNode(ed.doc, spec, buildRoads(ed.doc, [spec])[0]));
    fitGround(ed, [footprintOf(r)!], true);
    const disps = read(ed);
    for (const s of r.solids) {
      const top = buildBrushFaces(s).find((f) => f.plane.normal.z > 0.3);
      if (!top) continue;
      const mid = top.verts.reduce((a, v) => a.add(v), new Vector3()).divideScalar(top.verts.length);
      for (const v of top.verts) for (const k of [0, 0.4, 0.8, 0.98]) {
        const p = mid.clone().lerp(v, k);
        for (const d of disps) {
          const g = groundPoint(d, p.x, p.y);
          if (g) { expect(groundHeight(d, g) - p.z).toBeLessThan(0); expect(p.z - groundHeight(d, g)).toBeLessThan(24); }
        }
      }
    }
  });
});

describe('mirror', () => {
  const same = (ed: Editor, m: Mirror) => {
    for (let x = -1000; x <= 1000; x += 125) for (let y = -1000; y <= 1000; y += 125) {
      const p = [Math.round(x / 64) * 64, Math.round(y / 64) * 64] as const;
      expect(at(ed, ...m.place(...p))).toBeCloseTo(at(ed, ...p), 1);
    }
  };
  it.each(['turn', 'x', 'y'] as const)('%s: the brush and an uneven hill are the same on both sides', (mode) => {
    const ed = ground(), m = new Mirror(mode, { x: 0, y: 0 });
    const edit = new TerrainEdit(ed);
    const ds = edit.all(), c = new Vector3(448, 256, 0), [x, y] = m.place(c.x, c.y);
    edit.shape(ds, () => hillTerrain(ds, [{ centre: c }, { centre: new Vector3(x, y, 0), turn: (dx, dy) => m.turn(dx, dy) }], hill({ shape: 'rough', radius: 500 })));
    const p = new Vector3(-512, 640, 0), q = m.place(p.x, p.y);
    edit.shape(ds, () => dab(ds, [p, new Vector3(...q, 0)], { mode: 'raise', radius: 200, strength: 1, amount: 50 }));
    edit.finish('Both');
    expect(at(ed, 448, 256)).toBeGreaterThan(50);
    expect(at(ed, -512, 640)).toBeGreaterThan(49);
    same(ed, m);
  });

  it('doesn\'t count twice where the two sides meet', () => {
    const ed = ground(), ds = read(ed), p = new Vector3(0, 0, 0);
    dab(ds, [p, p.clone()], { mode: 'raise', radius: 200, strength: 1, amount: 40 });
    expect(at(ed, 0, 0)).toBeCloseTo(40);
  });

  it('flattens each side to its own height', () => {
    const ed = ground(), ds = read(ed);
    for (let k = 0; k < 40; k++) dab(ds, [new Vector3(-512, 0, 0), new Vector3(512, 0, 0)], { mode: 'flatten', radius: 200, strength: 1, level: [40, 80] });
    expect([at(ed, -512, 0), at(ed, 512, 0)].map(Math.round)).toEqual([40, 80]);
  });

  it('finds the middle of the map boundary', () => {
    const ed = ground();
    expect(mapMiddle(ed)).toEqual({ x: 0, y: 0 });
    const e = ed.doc.addEntity(entityNode(ed, 'func_map_boundary', null));
    ed.doc.addSolid(boxSolid(ed.doc, new Vector3(-100, 0, 0), new Vector3(300, 200, 64), 'TOOLS/TOOLSTRIGGER'), e);
    expect(mapMiddle(ed)).toEqual({ x: 100, y: 100 });
  });
});
