import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { VmfDocument } from '../src/vmf/map.ts';
import { terrainPatch } from '../src/gen/layout.ts';
import { heightSnapshot, readDisp, vertexPos, type Disp } from '../src/edit/terrain.ts';
import { hillShare, hillTerrain, levelTarget, levelTerrain, nearestVertex, paintSteep, steepest, type Hill } from '../src/edit/landforms.ts';
import { cameraBlocks, makeCameraBlocks } from '../src/edit/cameraBlocks.ts';
import { WalkGrid, floorsOf, type Column } from '../src/edit/reach.ts';
import { buildTemplate } from '../src/lw/mapTemplates.ts';
import { solidBounds } from '../src/edit/brushes.ts';
import { stubEditor } from './stubEditor.ts';

/** Four 512 patches at z = 0, from (0, 0) to (1024, 1024). */
function patches(): Disp[] {
  const doc = VmfDocument.empty();
  for (const x of [0, 512]) for (const y of [0, 512]) doc.addSolid(terrainPatch(doc, x, y, 512, 'NATURE/BLENDGRASSDIRT01A', () => 0, () => 0));
  return doc.worldEntity.solids.map((s) => readDisp(s)!);
}
const points = (ds: Disp[]) => ds.flatMap((d) => Array.from({ length: d.size * d.size }, (_, i) => ({ p: vertexPos(d, i), alpha: d.alphas[i] })));
const at = (ds: Disp[], x: number, y: number) => points(ds).filter(({ p }) => Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1).map(({ p }) => p.z);
const gap = (ds: Disp[]) => Math.max(...points(ds).map(({ p }) => { const z = at(ds, p.x, p.y); return Math.max(...z) - Math.min(...z); }));
const hill = (o: Partial<Hill> = {}): Hill => ({ shape: 'round', radius: 384, height: 128, dir: 0, seed: 1, ...o });
const middle = new Vector3(512, 512, 0);

describe('hills', () => {
  it('gets its exact height, ends at its radius and keeps patches joined', () => {
    const ds = patches();
    expect(hillTerrain(ds, middle, hill())).toHaveLength(4);
    expect(at(ds, 512, 512)).toEqual([128, 128, 128, 128]);
    expect(at(ds, 512, 64)).toEqual([0, 0]);
    expect(gap(ds)).toBeLessThan(0.01);
    expect(steepest(ds, middle, 384)).toBeGreaterThan(20);
    expect(steepest(ds, middle, 384)).toBeLessThan(36);
  });

  it('digs a crater with a negative height', () => {
    const ds = patches();
    hillTerrain(ds, middle, hill({ height: -100 }));
    expect(at(ds, 512, 512)[0]).toBe(-100);
  });

  it('a plateau is flat on top, also over bumps, and leaves higher ground alone', () => {
    const ds = patches();
    hillTerrain(ds, new Vector3(576, 512, 0), hill({ radius: 100, height: 40 }));
    hillTerrain(ds, middle, hill({ shape: 'plateau', height: 128 }));
    expect([...at(ds, 512, 512), ...at(ds, 576, 512), ...at(ds, 640, 512)].every((z) => Math.abs(z - 128) < 0.01)).toBe(true);
    const high = patches();
    hillTerrain(high, middle, hill({ height: 300 }));
    hillTerrain(high, new Vector3(512, 512, 0), hill({ shape: 'plateau', height: 64 }));
    expect(at(high, 512, 512)[0]).toBe(300);
  });

  it('a bluff is gentle in its direction and steep at its back; a rough hill differs per seed', () => {
    const b = hill({ shape: 'bluff' });
    expect(hillShare(b, 250, 0)).toBeLessThan(0.6);
    expect(hillShare(b, -250, 0)).toBe(1);
    expect(hillShare(hill({ shape: 'rough', seed: 1 }), 100, 50)).not.toBe(hillShare(hill({ shape: 'rough', seed: 2 }), 100, 50));
  });

  it('is centred on a vertex, and a snapshot puts the ground back exactly', () => {
    const ds = patches();
    expect(nearestVertex(ds, new Vector3(500, 530, 0)).x).toBe(512);
    const before = ds.map((d) => d.solid.node.child('side')!.child('dispinfo')!.child('distances')!.props);
    const back = ds.map(heightSnapshot);
    hillTerrain(ds, middle, hill());
    back.forEach((f) => f());
    expect(at(ds, 512, 512)[0]).toBe(0);
    expect(ds.map((d) => d.solid.node.child('side')!.child('dispinfo')!.child('distances')!.props)).toEqual(before);
  });
});

describe('height levels', () => {
  it('counts levels from the undug ground', () => {
    const ds = patches();
    expect(levelTarget(ds, middle, 128, 'up')).toBe(128);
    expect(levelTarget(ds, middle, 128, 'down')).toBe(-128);
    levelTerrain(ds, middle, 200, 128, 'up');
    expect(levelTarget(ds, new Vector3(512, 512, 128), 128, 'up')).toBe(256);
    expect(levelTarget(ds, new Vector3(512, 512, 128), 128, 'same')).toBe(128);
  });

  it('has edges nobody climbs, and Up leaves higher ground alone', () => {
    const ds = patches();
    levelTerrain(ds, middle, 200, 128, 'up');
    const heights = new Set(points(ds).map(({ p }) => Math.round(p.z)));
    expect([...heights].sort()).toEqual([0, 128]);
    expect(gap(ds)).toBeLessThan(0.01);
    expect(steepest(ds, middle, 400)).toBeGreaterThan(60);
    expect(levelTerrain(ds, middle, 100, 64, 'up')).toHaveLength(0);
    expect(levelTerrain(ds, middle, 100, 64, 'same').length).toBeGreaterThan(0);
  });

  it('paints dirt on the cliffs and not on flat ground or gentle hills', () => {
    const ds = patches();
    levelTerrain(ds, middle, 200, 128, 'up');
    expect(paintSteep(ds, 1)).toHaveLength(4);
    for (const { p, alpha } of points(ds)) if (Math.hypot(p.x - 512, p.y - 512) < 100 || Math.hypot(p.x - 512, p.y - 512) > 400) expect(alpha).toBe(0);
    expect(points(ds).some(({ alpha }) => alpha > 200)).toBe(true);
    const gentle = patches();
    hillTerrain(gentle, middle, hill());
    expect(paintSteep(gentle, 1).flatMap((d) => [...d.alphas]).every((a) => a < 60)).toBe(true);
  });
});

describe('camera blocks', () => {
  const map = () => {
    const { doc } = buildTemplate({ kind: 'annihilation', players: 2, size: 'small' });
    return { doc, editor: stubEditor(doc), disps: doc.allSolids().filter((s) => s.isDisplacement).map((s) => readDisp(s)!) };
  };
  const boundary = (doc: VmfDocument) => doc.entities.find((e) => e.classname === 'func_map_boundary')!;

  it('are not needed on flat ground or low hills', () => {
    const { doc, disps } = map();
    expect(cameraBlocks(doc)).toEqual({ need: 0, ok: true });
    hillTerrain(disps, new Vector3(0, 0, 0), hill()).forEach((d) => d.solid.version++);
    expect(cameraBlocks(doc)).toEqual({ need: 0, ok: true });
  });

  it('are made over high hills, made again when the hill goes, and stay below the boundary\'s origin', () => {
    const { doc, editor, disps } = map();
    const before = boundary(doc).solids.length;
    const flat = disps.map(heightSnapshot);
    hillTerrain(disps, new Vector3(0, 0, 0), hill({ radius: 800, height: 600 })).forEach((d) => d.solid.version++);
    expect(cameraBlocks(doc)!.ok).toBe(false);
    makeCameraBlocks(editor);
    expect(cameraBlocks(doc)!.ok).toBe(true);
    const tops = boundary(doc).solids.slice(before).map((s) => solidBounds(s).max.z);
    expect(Math.max(...tops)).toBe(512);
    expect(boundary(doc).origin!.z).toBeGreaterThan(512);
    flat.forEach((f) => f());
    disps.forEach((d) => d.solid.version++);
    expect(cameraBlocks(doc)).toEqual({ need: 0, ok: false });
    makeCameraBlocks(editor);
    expect(boundary(doc).solids).toHaveLength(before);
    editor.history.undo();
    expect(boundary(doc).solids.length).toBeGreaterThan(before);
  });
});

describe('reachable on foot', () => {
  const open = (z: number, nz = 1): Column => ({ ups: [{ z, nz }], downs: [] });

  it('finds the floors units can stand on', () => {
    expect(floorsOf(open(10)).map((f) => f.z)).toEqual([10]);
    expect(floorsOf(open(10, 0.4))).toEqual([]);
    // A bridge (top 200, underside 180) over the ground, and a low shelf.
    expect(floorsOf({ ups: [{ z: 0, nz: 1 }, { z: 200, nz: 1 }], downs: [180] }).map((f) => f.z)).toEqual([0, 200]);
    expect(floorsOf({ ups: [{ z: 0, nz: 1 }, { z: 60, nz: 1 }], downs: [40] }).map((f) => f.z)).toEqual([60]);
    // Inside a solid block standing on the floor (its underside isn't drawn).
    expect(floorsOf({ ups: [{ z: 0, nz: 1 }, { z: 300, nz: 1 }], downs: [] }).map((f) => f.z)).toEqual([300]);
  });

  /** A 16 × 4 cells strip whose height and slope depend on x. */
  function strip(height: (x: number) => number, nz: (x: number) => number = () => 1) {
    const g = new WalkGrid({ x: 0, y: 0 }, { x: 1024, y: 256 });
    while (!g.done) { const { x } = g.next(); g.cells.push(floorsOf(open(height(x), nz(x)))); }
    return g;
  }
  const a = new Vector3(100, 100, 0), b = new Vector3(900, 100, 0);

  it('a cliff stops units, a ramp doesn\'t', () => {
    expect(strip(() => 0).from(a)(b)).toBe(true);
    expect(strip((x) => (x < 512 ? 0 : 128)).from(a)(b)).toBe(false);
    expect(strip((x) => Math.max(0, Math.min(128, (x - 300) / 2)), (x) => (x > 300 && x < 560 ? 0.894 : 1)).from(a)(b)).toBe(true);
  });

  it('a slope of 40 degrees is for small units only', () => {
    const t = Math.tan((40 * Math.PI) / 180), n = Math.cos((40 * Math.PI) / 180);
    const g = strip((x) => Math.max(0, Math.min(300, (x - 300) * t)), (x) => (x > 300 && (x - 300) * t < 300 ? n : 1));
    expect(g.from(a)(b)).toBe(true);
    expect(g.from(a, true)(b)).toBe(false);
  });

  it('something buried in a plateau counts as on top of it', () => {
    expect(strip((x) => (x > 600 && x < 1000 ? 128 : 0)).from(a)(new Vector3(800, 100, 0))).toBe(false);
  });
});
