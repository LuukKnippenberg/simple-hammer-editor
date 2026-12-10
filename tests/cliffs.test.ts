import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from 'three';
import { VmfDocument } from '../src/vmf/map.ts';
import { terrainPatch } from '../src/gen/layout.ts';
import { readDisp, vertexPos, writeHeights, type Disp } from '../src/edit/terrain.ts';
import { levelTerrain } from '../src/edit/landforms.ts';
import { rampTerrain } from '../src/edit/terrain.ts';
import { CLIFF_SETS, allCliffs, cliffMaterial, fitCliffs, groundOf, isCliff, traceCliffs } from '../src/edit/cliffs.ts';
import { texelUV, buildBrushFaces } from '../src/geom/brush.ts';
import { stubEditor } from './stubEditor.ts';

const ROCK = CLIFF_SETS[0].material, EARTH = CLIFF_SETS[2].material;

/** Flat ground of 2048 × 2048, with the plateaus asked for. */
function map(plateaus: [x: number, y: number, radius: number, height: number][]) {
  const doc = VmfDocument.empty();
  for (let x = 0; x < 2048; x += 512) for (let y = 0; y < 2048; y += 512) doc.addSolid(terrainPatch(doc, x, y, 512, 'NATURE/BLENDGRASSDIRT01A', () => 0, () => 0));
  const editor = stubEditor(doc);
  for (const [x, y, r, h] of plateaus) raise(doc, x, y, r, h);
  return { doc, editor };
}
const disps = (doc: VmfDocument) => doc.worldEntity.solids.filter((s) => !isCliff(s)).map((s) => readDisp(s)!);
const bump = (ds: Disp[]) => { for (const d of ds) { writeHeights(d); d.solid.reload(); } };
function raise(doc: VmfDocument, x: number, y: number, r: number, h: number): void {
  bump(levelTerrain(disps(doc), new Vector3(x, y, 0), r, h, h > 0 ? 'up' : 'down'));
}
const walls = (doc: VmfDocument) => doc.worldEntity.solids.filter(isCliff);
const points = (d: Disp) => Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i));

describe('finding cliffs', () => {
  it('follows the edge of a plateau all the way round, with the low ground on the left', () => {
    const { doc } = map([[1024, 1024, 300, 128]]);
    const lines = traceCliffs(groundOf(doc));
    expect(lines).toHaveLength(1);
    expect(lines[0].closed).toBe(true);
    for (const p of lines[0].points) expect(Math.abs(p.distanceTo(new Vector2(1024, 1024)) - 300)).toBeLessThan(64);
    // Clockwise seen from above: the plateau on the right.
    const area = lines[0].points.reduce((n, p, i, l) => n + p.cross(l[(i + 1) % l.length]), 0);
    expect(area).toBeLessThan(0);
  });

  it('a pit is a cliff too, and levels on top of each other are one each', () => {
    expect(traceCliffs(groundOf(map([[1024, 1024, 300, -128]]).doc))).toHaveLength(1);
    expect(traceCliffs(groundOf(map([[1024, 1024, 500, 128], [1024, 1024, 250, 256]]).doc))).toHaveLength(2);
  });

  it('stops at a ramp, and hills have none', () => {
    const { doc } = map([[1024, 1024, 300, 128]]);
    bump(rampTerrain(disps(doc), new Vector3(1700, 1024, 0), new Vector3(1200, 1024, 128), 128, 64));
    const lines = traceCliffs(groundOf(doc));
    expect(lines).toHaveLength(1);
    expect(lines[0].closed).toBe(false);
    expect(lines[0].points.every((p) => p.x < 1200 || Math.abs(p.y - 1024) > 100)).toBe(true);
    expect(traceCliffs(groundOf(map([[1024, 1024, 300, 64]]).doc))).toHaveLength(0);
  });
});

describe('rock faces', () => {
  it('stand in front of the cliff, joined to each other, from below its foot to over its top', () => {
    const { doc, editor } = map([[1024, 1024, 300, 128]]);
    expect(allCliffs(editor, ROCK)).toBeGreaterThan(4);
    const all = walls(doc).map((s) => readDisp(s)!);
    for (const d of all) {
      expect(d.floor).toBe(false);
      expect(d.size).toBe(9);
      expect(Math.min(...points(d).map((p) => p.z))).toBeLessThan(0);
      expect(Math.max(...points(d).map((p) => p.z))).toBeGreaterThan(128);
    }
    // Every vertex on a side edge lies on the edge of the next wall.
    const key = (p: Vector3) => p.toArray().map((v) => Math.round(v * 4) / 4).join(',');
    const seen = new Map<string, number>();
    for (const d of all) for (const k of new Set(points(d).map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
    expect([...seen.values()].filter((n) => n === 2)).toHaveLength(all.length * 9);
    // All of them outside the plateau's flat top, or on it.
    for (const p of all.flatMap(points)) if (Math.hypot(p.x - 1024, p.y - 1024) < 200) expect(p.z).toBeGreaterThan(120);
  });

  it('their texture fits once over the height and goes on from wall to wall', () => {
    const { doc, editor } = map([[1024, 1024, 300, 128]]);
    allCliffs(editor, ROCK);
    const ends: { from: string; to: string; u0: number; u1: number }[] = [];
    for (const s of walls(doc)) {
      const face = buildBrushFaces(s).find((f) => f.side.dispinfo)!;
      const uv = face.verts.map((p) => ({ p, uv: texelUV(face.side, p) }));
      const vs = uv.map((x) => x.uv[1]);
      expect(Math.max(...vs) - Math.min(...vs)).toBeCloseTo(1024, 0);
      const [a, b] = [...new Set(uv.map((x) => `${Math.round(x.p.x)},${Math.round(x.p.y)}`))];
      const u = (k: string) => uv.find((x) => `${Math.round(x.p.x)},${Math.round(x.p.y)}` === k)!.uv[0];
      ends.push({ from: a, to: b, u0: u(a), u1: u(b) });
    }
    const at = new Map<string, number[]>();
    for (const e of ends) { at.set(e.from, [...(at.get(e.from) ?? []), e.u0]); at.set(e.to, [...(at.get(e.to) ?? []), e.u1]); }
    for (const us of at.values()) {
      expect(us).toHaveLength(2);
      const off = Math.abs(us[0] - us[1]) % 1024;
      expect(Math.min(off, 1024 - off)).toBeLessThan(8);
    }
  });

  it('only go where they are asked, and one undo takes them away', () => {
    const { doc, editor } = map([[500, 500, 250, 128], [1500, 1500, 250, 128]]);
    editor.history.group('x', () => { fitCliffs(editor, (p) => p.x < 1000, ROCK); });
    expect(walls(doc).length).toBeGreaterThan(2);
    for (const s of walls(doc)) for (const p of points(readDisp(s)!)) expect(p.x).toBeLessThan(1000);
    editor.history.undo();
    expect(walls(doc)).toHaveLength(0);
  });

  it('are made again when the ground changes, also without new rock, and keep theirs', () => {
    const { doc, editor } = map([[700, 800, 250, 128], [1600, 1700, 200, 128]]);
    editor.history.group('x', () => { fitCliffs(editor, (p) => p.x < 1100, EARTH); });
    const before = walls(doc).length;
    raise(doc, 1000, 800, 250, 128);
    editor.history.group('y', () => { fitCliffs(editor, (p) => p.distanceTo(new Vector2(1000, 800)) < 320, null); });
    const now = walls(doc);
    expect(now.length).toBeGreaterThan(before);
    expect(new Set(now.map(cliffMaterial))).toEqual(new Set([EARTH]));
    // None of the old ones are left inside the bigger plateau, and the other plateau still has none.
    for (const s of now) for (const p of points(readDisp(s)!)) {
      expect(p.y).toBeLessThan(1250);
      if (Math.hypot(p.x - 850, p.y - 800) < 120) throw new Error('a wall is left on top of the plateau');
    }
    editor.history.group('z', () => { expect(fitCliffs(editor, (p) => p.distanceTo(new Vector2(1600, 1700)) < 200, null)).toBe(0); });
  });

  it('go when the cliff goes, and all at once', () => {
    const { doc, editor } = map([[1024, 1024, 250, 128]]);
    allCliffs(editor, ROCK);
    bump(levelTerrain(disps(doc), new Vector3(1024, 1024, 0), 400, 0, 'same'));
    editor.history.group('x', () => { fitCliffs(editor, () => true, null); });
    expect(walls(doc)).toHaveLength(0);
    raise(doc, 1024, 1024, 250, 128);
    allCliffs(editor, ROCK);
    expect(walls(doc).length).toBeGreaterThan(0);
    allCliffs(editor, null);
    expect(walls(doc)).toHaveLength(0);
  });

  it('survive saving and loading', () => {
    const { doc, editor } = map([[1024, 1024, 250, 128]]);
    allCliffs(editor, ROCK);
    const again = VmfDocument.parse(doc.serialize());
    expect(walls(again)).toHaveLength(walls(doc).length);
    expect(cliffMaterial(walls(again)[0])).toBe(ROCK);
  });
});
