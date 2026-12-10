import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { VmfDocument } from '../src/vmf/map.ts';
import { terrainPatch } from '../src/gen/layout.ts';
import { boxSolid, solidBounds } from '../src/edit/brushes.ts';
import { groundBelowSky, lowerSkyFloor, skyFloorUnder } from '../src/edit/skyFloor.ts';
import { brushFalloff, dab, rampTerrain, readDisp, setGroundMaterial, slopeAngle, vertexPos, walkLabel, type Disp } from '../src/edit/terrain.ts';
import { stubEditor } from './stubEditor.ts';

/** Two 512 patches side by side at z = 64, sharing the edge x = 512. */
function patches(): Disp[] {
  const doc = VmfDocument.empty();
  for (const x of [0, 512]) doc.addSolid(terrainPatch(doc, x, 0, 512, 'NATURE/BLENDGRASSDIRT01A', () => 64, () => 0, 3, 64));
  return doc.worldEntity.solids.map((s) => readDisp(s)!);
}
const at = (ds: Disp[], x: number, y: number) => ds.flatMap((d) => Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i)))
  .filter((p) => Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1);

describe('terrain painting', () => {
  it('reads flat patches at their height', () => {
    const ds = patches();
    expect(ds.every((d) => d.size === 9)).toBe(true);
    expect(at(ds, 256, 256)[0].z).toBeCloseTo(64, 3);
  });

  it('raises shared edge vertices of both patches alike, so no crack opens', () => {
    const ds = patches();
    for (let k = 0; k < 4; k++) dab(ds, new Vector3(512, 256, 64), { mode: 'raise', radius: 200, strength: 1 });
    const edge = at(ds, 512, 256);
    expect(edge).toHaveLength(2);
    expect(edge[0].z).toBeGreaterThan(100);
    expect(edge[0].z).toBeCloseTo(edge[1].z, 5);
    // Outside the radius nothing moved.
    expect(at(ds, 0, 0)[0].z).toBeCloseTo(64, 3);
  });

  it('smooths a spike and flattens to a level', () => {
    const ds = patches();
    dab(ds, new Vector3(256, 256, 64), { mode: 'raise', radius: 70, strength: 1 });
    const spike = at(ds, 256, 256)[0].z;
    for (let k = 0; k < 6; k++) dab(ds, new Vector3(256, 256, 64), { mode: 'smooth', radius: 200, strength: 1 });
    expect(at(ds, 256, 256)[0].z).toBeLessThan(spike - 2);
    for (let k = 0; k < 10; k++) dab(ds, new Vector3(256, 256, 64), { mode: 'flatten', radius: 300, strength: 1, level: 32 });
    expect(at(ds, 256, 256)[0].z).toBeCloseTo(32, 0);
  });

  it('paints alphas towards 255 and writes them to the dispinfo; switching sets keeps them', () => {
    const ds = patches();
    const changed = dab(ds, new Vector3(100, 100, 64), { mode: 'paint', radius: 128, strength: 1 });
    expect(changed).toHaveLength(1);
    const d = changed[0];
    const written = d.node.child('alphas')!.props.flatMap(([, v]) => v.split(' ').map(Number));
    expect(Math.max(...written)).toBeGreaterThan(200);
    expect(setGroundMaterial(d, 'NATURE/BLEND_GRASS01_MUD01')).toBe(true);
    const again = readDisp(d.solid)!;
    expect(Math.max(...again.alphas)).toBeGreaterThan(200);
    again.alphas.forEach((a, i) => expect(a).toBeCloseTo(d.alphas[i], 1));
  });
});

/** The largest height difference between vertices of neighbouring patches that share a place. */
function gap(ds: Disp[]): number {
  const at = new Map<string, number[]>();
  for (const d of ds) for (let i = 0; i < d.size * d.size; i++) {
    const p = vertexPos(d, i), k = `${Math.round(p.x)},${Math.round(p.y)}`;
    at.set(k, [...(at.get(k) ?? []), p.z]);
  }
  return Math.max(...[...at.values()].map((z) => Math.max(...z) - Math.min(...z)));
}

describe('terrain shaping', () => {
  it('keeps patches joined on a hill higher than the brush is wide', () => {
    const ds = patches();
    // The brush's centre follows the ground up, as it does under the cursor.
    for (let k = 0; k < 20; k++) dab(ds, new Vector3(480, 256, 64 + k * 40), { mode: 'raise', radius: 128, strength: 1, amount: 40 });
    expect(at(ds, 512, 256)[0].z).toBeGreaterThan(500);
    expect(gap(ds)).toBeLessThan(0.01);
    // Also after the rows are written and read back.
    expect(gap(ds.map((d) => { d.solid.reload(); return readDisp(d.solid)!; }))).toBeLessThan(0.05);
  });

  it('smooths across a seam without opening it', () => {
    const ds = patches();
    dab(ds, new Vector3(448, 256, 64), { mode: 'raise', radius: 100, strength: 1, amount: 100 });
    for (let k = 0; k < 10; k++) dab(ds, new Vector3(512, 256, 64), { mode: 'smooth', radius: 200, strength: 1 });
    expect(gap(ds)).toBeLessThan(0.01);
    expect(Math.max(...ds.flatMap((d) => Array.from({ length: 81 }, (_, i) => vertexPos(d, i).z)))).toBeLessThan(120);
  });

  it('moves by the amount given, and a brush between vertices still moves something', () => {
    const ds = patches();
    dab(ds, new Vector3(256, 256, 64), { mode: 'lower', radius: 200, strength: 0.1, amount: 10 });
    expect(at(ds, 256, 256)[0].z).toBeCloseTo(54, 3);
    expect(dab(ds, new Vector3(96, 96, 64), { mode: 'raise', radius: 8, strength: 1, amount: 10 })).toHaveLength(1);
  });

  it('has a soft and a hard edge', () => {
    expect(brushFalloff(50, 100, 1)).toBeLessThan(0.6);
    expect(brushFalloff(50, 100, 0.2)).toBe(1);
    expect(brushFalloff(100, 100, 0.2)).toBe(0);
  });

  it('makes an even ramp, flat across', () => {
    const ds = patches();
    dab(ds, new Vector3(800, 256, 64), { mode: 'raise', radius: 400, strength: 1, amount: 128, edge: 0.05 });
    rampTerrain(ds, new Vector3(128, 256, 64), new Vector3(640, 256, 192), 100, 64);
    expect(at(ds, 384, 256)[0].z).toBeCloseTo(128, 1);
    expect(at(ds, 384, 320)[0].z).toBeCloseTo(128, 1);
    expect(at(ds, 384, 512)[0].z).toBeCloseTo(64, 1);
    expect(at(ds, 64, 256)[0].z).toBeCloseTo(64, 1);
    expect(gap(ds)).toBeLessThan(0.01);
  });

  it('names who can walk a slope', () => {
    expect(slopeAngle(100, 100)).toBeCloseTo(45, 3);
    expect([20, 40, 50].map(walkLabel)).toEqual(['everyone can walk it', 'small units only', 'nobody can walk it']);
  });
});

describe('ground below the sky floor', () => {
  const SKY = 'TOOLS/TOOLSSKYBOX';
  /** A patch at z 64 in a sky shell whose floor lies at -64. */
  function sealed() {
    const doc = VmfDocument.empty();
    doc.addSolid(terrainPatch(doc, 0, 0, 512, 'NATURE/BLENDGRASSDIRT01A', () => 64, () => 0, 3, 64));
    const sky = (a: number[], b: number[]) => doc.addSolid(boxSolid(doc, new Vector3(...a), new Vector3(...b), SKY));
    const floor = sky([-256, -256, -80], [768, 768, -64]);
    const roof = sky([-256, -256, 1024], [768, 768, 1040]);
    const wall = sky([-272, -256, -80], [-256, 768, 1040]);
    return { editor: stubEditor(doc), doc, floor, roof, wall, disp: readDisp(doc.worldEntity.solids[0])! };
  }
  const dig = (disp: Disp, by: number) => { dab([disp], new Vector3(256, 256, 64), { mode: 'lower', radius: 200, strength: 1, amount: by }); disp.solid.version++; };

  it('finds the floor under the ground, and ground above it is fine', () => {
    const { doc, disp } = sealed();
    expect(skyFloorUnder(doc, 256, 256, 64)).toBe(-64);
    dig(disp, 100);
    expect(groundBelowSky(doc)).toBeNull();
  });

  it('reports ground dug through it, and lowers floor and walls to fit', () => {
    const { editor, doc, disp, floor, roof, wall } = sealed();
    dig(disp, 200);
    expect(groundBelowSky(doc)).toMatchObject({ z: -136, floor: -64 });
    lowerSkyFloor(editor);
    expect(groundBelowSky(doc)).toBeNull();
    const f = solidBounds(floor), w = solidBounds(wall);
    expect(f.max.z).toBeLessThanOrEqual(-136 - 64);
    expect(w.min.z).toBeLessThanOrEqual(f.min.z);
    expect(w.max.z).toBe(1040);
    expect(solidBounds(roof).min.z).toBe(1024);
    editor.history.undo();
    expect(solidBounds(doc.allSolids().find((s) => s.id === floor.id)!).max.z).toBe(-64);
  });
});
