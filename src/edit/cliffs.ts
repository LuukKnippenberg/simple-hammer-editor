import { Box3, Vector2, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import { KVNode, KVPair } from '../vmf/keyvalues.ts';
import { MapSolid, vecStr, type VmfDocument } from '../vmf/map.ts';
import { buildBrushFaces } from '../geom/brush.ts';
import { dispBaseGrid, dispCorners } from '../geom/displacement.ts';
import { prismFaces, solidBounds, solidNode } from './brushes.ts';
import { planKey, readDisp, rowsNode, vertexPos, type Disp } from './terrain.ts';
import { fbm } from './multiblend.ts';

/**
 * Rock faces: the way the forest maps make their cliffs. A cliff in the ground itself is a jagged slope with the
 * ground's texture stretched over it, so walls of terrain stand in front of it: they follow the cliff's edge, bulge
 * out of it, and roll over its top. Their texture has grass at its top and rock below, and fits once over the height.
 * The walls made here are marked, so they can be made again when the ground has changed.
 */

/** `lip`: how far its top reaches over the flat ground (see LIP). */
export interface CliffSet { material: string; label: string; title: string; lip?: number }
/** Rock faces that come with the game. */
export const CLIFF_SETS: CliffSet[] = [
  { material: 'NATURE/CLIFF03B', label: 'Crag', title: 'Steep rock with grass along the top, as in the Combine missions' },
  { material: 'NATURE/CLIFF03A', label: 'Ledges', title: 'Layered rock with grass along the top, as in Forest' },
  { material: 'NATURE/CLIFF04A', label: 'Earth', title: 'An earth bank with grass at the top and the foot, as in Forest' },
  { material: 'NATURE/CLIFF01A', label: 'Bare', title: 'Rock without grass, for other ground', lip: 8 },
];

/** Whether a material is one of the rock faces. */
export const isRock = (material: string): boolean => CLIFF_SETS.some((c) => c.material === material.toUpperCase());

const MARK = 'she_cliff';
/** Their textures are this many pixels wide and high. */
const TEXELS = 1024;
/** A cliff has an edge at least this steep (rise over run), and goes on as long as it is at least WEAK (nobody climbs it). */
const STRONG = 1.4, WEAK = 1.01;
const MIN_DROP = 32;
/** Vertices along and up a wall (power 3), and about how long one is. */
const N = 8, LENGTH = 256;
/** How far from the middle of a cliff its foot and its top are looked for. */
const REACH = 176;
/** A wall's top reaches this far over the flat ground, whose edge is shaded like the slope beside it. */
const LIP = 52;
/** A patch's brush is this thick. */
const THICK = 16;

export const isCliff = (s: MapSolid): boolean => s.node.child('editor')?.get(MARK) !== undefined;
const groupOf = (s: MapSolid) => s.node.child('editor')?.get(MARK) ?? '';
/** The rock of a wall made here. */
export const cliffMaterial = (s: MapSolid): string => (s.sides.find((x) => x.dispinfo) ?? s.sides[0]).material.toUpperCase();

/** The line along the middle of a cliff, seen from above, with the low ground on its left. */
export interface CliffLine { points: Vector2[]; closed: boolean }

const reads = new WeakMap<MapSolid, { version: number; disp: Disp | null }>();
function dispOf(s: MapSolid): Disp | null {
  const had = reads.get(s);
  if (had?.version === s.version) return had.disp;
  const disp = readDisp(s);
  reads.set(s, { version: s.version, disp });
  return disp;
}

/** All the ground that can have cliffs. */
export const groundOf = (doc: VmfDocument): Disp[] =>
  doc.worldEntity.solids.filter((s) => s.isDisplacement && !isCliff(s)).map(dispOf).filter((d): d is Disp => !!d?.floor);

/** Finds the cliffs in the ground: lines between the vertices on top and the ones at the foot. */
export function traceCliffs(disps: Disp[]): CliffLine[] {
  interface V { x: number; y: number; z: number; lo: number; hi: number; near: V[] }
  const verts = new Map<string, V>();
  const cells: V[][] = [];
  for (const d of disps) {
    const ids = Array.from({ length: d.size * d.size }, (_, i) => {
      const p = vertexPos(d, i), k = planKey(p);
      let v = verts.get(k);
      if (!v) verts.set(k, (v = { x: p.x, y: p.y, z: p.z, lo: p.z, hi: p.z, near: [] }));
      return v;
    });
    for (let r = 0; r + 1 < d.size; r++) {
      for (let c = 0; c + 1 < d.size; c++) {
        const i = r * d.size + c;
        cells.push([ids[i], ids[i + 1], ids[i + d.size + 1], ids[i + d.size]]);
      }
    }
  }
  const slope = (a: V, b: V) => {
    const rise = Math.abs(a.z - b.z);
    return rise < MIN_DROP ? 0 : rise / (Math.hypot(a.x - b.x, a.y - b.y) || 1);
  };
  const steepCells = cells.filter((c) => c.some((v, i) => slope(v, c[(i + 1) % 4]) >= WEAK));
  const onCliff = new Set<V>();
  for (const c of steepCells) {
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4];
      if (slope(a, b) < WEAK) continue;
      a.near.push(b); b.near.push(a);
      onCliff.add(a); onCliff.add(b);
    }
  }
  // How far down and up the cliff goes from each vertex: the line runs halfway.
  const rising = [...onCliff].sort((a, b) => a.z - b.z);
  for (const v of rising) for (const u of v.near) if (u.z < v.z) v.lo = Math.min(v.lo, u.lo);
  for (const v of rising.reverse()) for (const u of v.near) if (u.z > v.z) v.hi = Math.max(v.hi, u.hi);
  const mid = (v: V) => (v.lo + v.hi) / 2;
  const high = (v: V) => v.z >= mid(v);

  interface Cross { p: Vector2; down: Vector2; strong: boolean; to: Cross[] }
  const crossings = new Map<string, Cross>();
  const cross = (a: V, b: V): Cross | null => {
    if (slope(a, b) < WEAK || high(a) === high(b)) return null;
    const [t, f] = a.z > b.z ? [a, b] : [b, a];
    const k = [planKey(t as unknown as Vector3), planKey(f as unknown as Vector3)].join('|');
    let c = crossings.get(k);
    if (!c) {
      const s = Math.max(0.3, Math.min(0.7, (t.z - (mid(t) + mid(f)) / 2) / (t.z - f.z)));
      const p = new Vector2(t.x + (f.x - t.x) * s, t.y + (f.y - t.y) * s);
      crossings.set(k, (c = { p, down: new Vector2(f.x - t.x, f.y - t.y).normalize(), strong: slope(a, b) >= STRONG, to: [] }));
    }
    return c;
  };
  const link = (a: Cross, b: Cross) => { if (a !== b && a.to.length < 2 && b.to.length < 2 && !a.to.includes(b)) { a.to.push(b); b.to.push(a); } };
  for (const c of steepCells) {
    const sides = c.map((v, i) => cross(v, c[(i + 1) % 4]));
    const hit = sides.filter((s): s is Cross => !!s);
    if (hit.length === 2) link(hit[0], hit[1]);
    else if (hit.length > 2) {
      // Around each corner on top, or at the foot of three: the sides that meet there belong together.
      for (let i = 0; i < 4; i++) {
        const before = sides[(i + 3) % 4], after = sides[i];
        if (before && after && (hit.length === 3 || high(c[i]))) link(before, after);
      }
    }
  }

  const done = new Set<Cross>();
  const out: CliffLine[] = [];
  const walk = (start: Cross) => {
    const line: Cross[] = [start];
    done.add(start);
    for (let at: Cross | undefined = start; at;) {
      const next: Cross | undefined = at.to.find((n) => !done.has(n));
      if (next) { line.push(next); done.add(next); }
      at = next;
    }
    const closed = line.length > 3 && line[line.length - 1].to.includes(start);
    if (line.length < 2 || !line.some((c) => c.strong)) return;
    let left = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const t = line[i + 1].p.clone().sub(line[i].p);
      left += t.x * line[i].down.y - t.y * line[i].down.x;
    }
    if (left < 0) line.reverse();
    out.push({ points: line.map((c) => c.p.clone()), closed });
  };
  for (const c of crossings.values()) if (!done.has(c) && c.to.length < 2) walk(c);
  for (const c of crossings.values()) if (!done.has(c)) walk(c);
  return out;
}

/** Looks up the ground's height; null outside it. */
function sampler(disps: Disp[]): (x: number, y: number) => number | null {
  const CELL = 128;
  const at = new Map<string, Vector3[][]>();
  for (const d of disps) {
    const p = Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i));
    for (let r = 0; r + 1 < d.size; r++) {
      for (let c = 0; c + 1 < d.size; c++) {
        const i = r * d.size + c, a = p[i], b = p[i + 1], e = p[i + d.size], f = p[i + d.size + 1];
        // Both ways to split the square: the higher one counts, so a wall clears either.
        const tris = [[a, b, e], [b, f, e], [a, b, f], [a, f, e]];
        const x0 = Math.min(a.x, b.x, e.x, f.x), x1 = Math.max(a.x, b.x, e.x, f.x), y0 = Math.min(a.y, b.y, e.y, f.y), y1 = Math.max(a.y, b.y, e.y, f.y);
        for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++) {
          for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) {
            const k = `${x},${y}`;
            const had = at.get(k);
            if (had) had.push(...tris); else at.set(k, [...tris]);
          }
        }
      }
    }
  }
  return (x, y) => {
    let best: number | null = null;
    for (const [a, b, c] of at.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      if (Math.abs(det) < 1e-6) continue;
      const u = ((x - a.x) * (c.y - a.y) - (c.x - a.x) * (y - a.y)) / det, v = ((b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y)) / det;
      if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue;
      const z = a.z + (b.z - a.z) * u + (c.z - a.z) * v;
      if (best === null || z > best) best = z;
    }
    return best;
  };
}

/** The average of each value and its neighbours. At the ends of an open line it stays as it is. */
function soften<T>(list: T[], closed: boolean, mean: (a: T, b: T, c: T) => T): T[] {
  const n = list.length;
  return list.map((v, i) => (!closed && (i === 0 || i === n - 1) ? v : mean(list[(i + n - 1) % n], v, list[(i + 1) % n])));
}
const softenNumbers = (l: number[], closed: boolean) => soften(l, closed, (a, b, c) => (a + 2 * b + c) / 4);
const softenPoints = (l: Vector2[], closed: boolean) => soften(l, closed, (a, b, c) => a.clone().add(c).addScaledVector(b, 2).divideScalar(4));

/** Points at equal distances along a line; a closed one doesn't repeat its first. */
function resample(points: Vector2[], closed: boolean, count: number): Vector2[] {
  const pts = closed ? [...points, points[0]] : points;
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = at[at.length - 1];
  const out: Vector2[] = [];
  for (let k = 0, i = 1; k < count; k++) {
    const s = (total * k) / (closed ? count : count - 1);
    while (i < pts.length - 1 && at[i] < s) i++;
    const span = at[i] - at[i - 1] || 1;
    out.push(pts[i - 1].clone().lerp(pts[i], Math.max(0, Math.min(1, (s - at[i - 1]) / span))));
  }
  return out;
}

const lengthOf = (l: CliffLine) => l.points.reduce((n, p, i) => n + (i || l.closed ? p.distanceTo(l.points[(i + l.points.length - 1) % l.points.length]) : 0), 0);

/** A wall's shape from its foot to the far side of its top: how far in (0..1), and how high (0..1). */
const IN = [0, 0.025, 0.05, 0.075, 0.105, 0.15, 0.23, 0.5, 1];
const UP = [0, 0.15, 0.32, 0.5, 0.68, 0.85, 0.97, 1, 1];
/** How much of the bulges each row gets. */
const BULGE = [1, 1, 1, 1, 0.9, 0.75, 0.5, 0, 0];

/** The vertices of the walls along a cliff: `columns` along it, N + 1 up each. */
function wallGrid(line: CliffLine, ground: (x: number, y: number) => number | null, lip = LIP): Vector3[][] | null {
  const total = lengthOf(line);
  if (total < 64) return null;
  const patches = Math.max(line.closed ? 3 : 1, Math.round(total / LENGTH));
  const count = patches * N + (line.closed ? 0 : 1);
  let points = line.points;
  for (let k = 0; k < 4; k++) points = softenPoints(points, line.closed);
  const mid = resample(points, line.closed, count);
  const near = (i: number) => (line.closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i)));
  let normals = mid.map((_, i) => { const t = mid[near(i + 2)].clone().sub(mid[near(i - 2)]).normalize(); return new Vector2(-t.y, t.x); });
  for (let k = 0; k < 2; k++) normals = soften(normals, line.closed, (a, b, c) => a.clone().add(b).add(c).normalize());

  // Out to where the ground is flat again at the foot, and in to where it is on top.
  const until = (p: Vector2, n: Vector2, sign: number) => {
    for (let d = 8; d < REACH; d += 8) {
      const a = ground(p.x + n.x * d * sign, p.y + n.y * d * sign), b = ground(p.x + n.x * (d + 24) * sign, p.y + n.y * (d + 24) * sign);
      if (a === null || b === null || (a - b) * sign < 8) return d;
    }
    return REACH;
  };
  const reach = (sign: number) => {
    let r = mid.map((p, i) => until(p, normals[i], sign));
    r = r.map((v, i) => Math.max(v, r[near(i - 1)], r[near(i + 1)]));
    for (let k = 0; k < 3; k++) r = softenNumbers(r, line.closed);
    return r;
  };
  const outward = reach(1), inward = reach(-1);
  let foot = mid.map((p, i) => p.clone().addScaledVector(normals[i], outward[i]));
  let top = mid.map((p, i) => p.clone().addScaledVector(normals[i], -inward[i] - lip));
  for (let k = 0; k < 2; k++) { foot = softenPoints(foot, line.closed); top = softenPoints(top, line.closed); }
  const heightAt = (p: Vector2, or: number) => ground(p.x, p.y) ?? or;
  const z = mid.map((p) => heightAt(p, 0));
  let low = foot.map((p, i) => heightAt(p, z[i])), up = top.map((p, i) => heightAt(p, z[i]));
  low = softenNumbers(low, line.closed);
  up = softenNumbers(up, line.closed);

  return mid.map((_, i) => {
    const height = Math.max(0, up[i] - low[i]);
    // Towards the end of a cliff (a ramp beside it) it has less room.
    const end = line.closed ? 1 : Math.min(1, Math.min(i, count - 1 - i) / N);
    return IN.map((s, j) => {
      const at = foot[i].clone().lerp(top[i], s);
      let h = low[i] + height * UP[j] + (j === 0 ? -16 : j === N - 1 ? 3 : j === N ? -1 : 0);
      // Wide folds along the cliff, the same all the way up, and rock standing out of it here and there.
      const fold = fbm(at.x, at.y, 300, 5, 2) * 0.5 + fbm(at.x + h * 0.7, at.y - h * 0.7, 90, 9, 3) * 0.3 - 0.2;
      at.addScaledVector(normals[i], Math.max(0, Math.min(72, fold * Math.max(height, 100))) * BULGE[j] * end);
      const g = ground(at.x, at.y);
      if (g !== null) {
        // Never behind the ground it covers, and at the end of a cliff down into it.
        // (Between its own vertices too: the edge of the ground is jagged.)
        if (j > 0 && j < N) h = Math.max(h, 2 + Math.max(g, ...[[-14, 0], [0, 16], [0, -16]].map(([n, t]) => ground(at.x + normals[i].x * n - normals[i].y * t, at.y + normals[i].y * n + normals[i].x * t) ?? -Infinity)));
        const left = line.closed ? N : Math.min(i, count - 1 - i);
        if (left < 3) h = Math.min(h, g + left * 8 - 3);
      }
      return new Vector3(at.x, at.y, h);
    });
  });
}

/** The brushes of the walls along a cliff. `seed` only tells the walls of one cliff from another's. */
export function cliffWalls(doc: VmfDocument, line: CliffLine, ground: Disp[], material: string, group: string): KVNode[] {
  return wallsOf(doc, line, sampler(ground), material, group);
}

function wallsOf(doc: VmfDocument, line: CliffLine, ground: (x: number, y: number) => number | null, material: string, group: string): KVNode[] {
  const grid = wallGrid(line, ground, CLIFF_SETS.find((c) => c.material === material.toUpperCase())?.lip);
  if (!grid) return [];
  const patches = Math.floor(grid.length / N);
  const column = (i: number) => grid[i % grid.length];
  // One height for all of them, so neighbours share an edge (VBSP and the game smooth the light over it).
  const all = grid.flat().map((p) => p.z);
  const z0 = Math.floor(Math.min(...all) / 8) * 8, z1 = Math.ceil(Math.max(...all) / 8) * 8;
  const rise = all.length ? grid.reduce((n, c) => n + c[N].z - c[0].z, 0) / grid.length : 0;
  // The texture fits once over the wall, its top included, and is stretched a little along it.
  let texels = (lengthOf(line) / patches / Math.max(96, (rise + 48) * 1.4)) * TEXELS;
  if (line.closed) texels = (Math.max(1, Math.round((texels * patches) / TEXELS)) * TEXELS) / patches;
  const corner = (i: number) => { const p = column(i)[0]; return new Vector2(Math.round(p.x), Math.round(p.y)); };

  const out: KVNode[] = [];
  for (let k = 0; k < patches; k++) {
    const a = corner(k * N), b = corner((k + 1) * N);
    const long = a.distanceTo(b);
    if (long < 16) continue;
    const along = b.clone().sub(a).divideScalar(long);
    // The low ground is on the left of the line: the wall's brush lies on its right.
    const back = new Vector2(along.y, -along.x).multiplyScalar(THICK);
    const foot = [a, a.clone().add(back), b.clone().add(back), b];
    const faces = prismFaces(foot, z0, z1, { top: 'TOOLS/TOOLSNODRAW', bottom: 'TOOLS/TOOLSNODRAW', sides: ['TOOLS/TOOLSNODRAW', 'TOOLS/TOOLSNODRAW', 'TOOLS/TOOLSNODRAW', material] });
    const front = faces[5];
    const wrap = (v: number) => ((v % TEXELS) + TEXELS) % TEXELS;
    const scale = long / texels, tall = (z1 - z0) / TEXELS;
    const u = new Vector3(-along.x, -along.y, 0);
    front.u = { axis: u, scale, shift: wrap(-k * texels - u.dot(new Vector3(a.x, a.y, 0)) / scale) };
    front.v = { axis: new Vector3(0, 0, -1), scale: tall, shift: wrap(z1 / tall) };
    // The wall first, like the patches of the ground.
    const node = solidNode(doc, [front, ...faces.slice(0, 5)]);
    node.child('editor')!.items.push(new KVPair(MARK, group));

    const face = buildBrushFaces(new MapSolid(node, null)).find((f) => f.side.material.toUpperCase() === material.toUpperCase());
    if (!face || face.verts.length !== 4) continue;
    const start = new Vector3(a.x, a.y, z0);
    const size = N + 1;
    const base = dispBaseGrid(dispCorners(face, start), size);
    const normals: string[] = [], dists: string[] = [];
    for (const p of base) {
      const c = Math.round(((p.x - a.x) * along.x + (p.y - a.y) * along.y) / long * N), r = Math.round(((p.z - z0) / (z1 - z0)) * N);
      const v = column(k * N + c)[r].clone().sub(p);
      const len = v.length();
      const n = len > 1e-3 ? v.divideScalar(len) : face.plane.normal;
      normals.push([n.x, n.y, n.z].map((x) => String(Math.round(x * 1e6) / 1e6)).join(' '));
      dists.push(String(Math.round(len * 1000) / 1000));
    }
    const row = (list: string[]) => (r: number) => list.slice(r * size, r * size + size).join(' ');
    const disp = new KVNode('dispinfo');
    disp.items.push(
      new KVPair('power', '3'), new KVPair('startposition', `[${vecStr(start)}]`), new KVPair('flags', '0'), new KVPair('elevation', '0'), new KVPair('subdiv', '0'),
      rowsNode('normals', size, row(normals)), rowsNode('distances', size, row(dists)),
      rowsNode('offsets', size, () => Array(size).fill('0 0 0').join(' ')), rowsNode('offset_normals', size, () => Array(size).fill('0 0 1').join(' ')),
      rowsNode('alphas', size, () => Array(size).fill('0').join(' ')), rowsNode('triangle_tags', N, () => Array(N * 2).fill('0').join(' ')),
    );
    const allowed = new KVNode('allowed_verts');
    allowed.items.push(new KVPair('10', '-1 -1 -1 -1 -1 -1 -1 -1 -1 -1'));
    disp.items.push(allowed);
    face.side.node.items.push(disp);
    out.push(node);
  }
  return out;
}

const plan = (b: Box3, p: Vector2, margin: number) => p.x > b.min.x - margin && p.x < b.max.x + margin && p.y > b.min.y - margin && p.y < b.max.y + margin;

/**
 * Makes the rock faces of the cliffs in an area (null: everywhere) fit the ground. With a material, every cliff there
 * gets rock; without one, only those that had it keep it. Call it inside a history group. Returns how many walls it made.
 */
export function fitCliffs(editor: Editor, area: ((p: Vector2) => boolean) | null, material: string | null): number {
  const { doc, history } = editor;
  const own = doc.worldEntity.solids.filter(isCliff).map((solid) => {
    const box = solidBounds(solid);
    return { solid, box, group: groupOf(solid), material: cliffMaterial(solid) };
  });
  const inArea = (o: (typeof own)[number]) => !area || [[o.box.min.x, o.box.min.y], [o.box.max.x, o.box.min.y], [o.box.min.x, o.box.max.y], [o.box.max.x, o.box.max.y]]
    .some(([x, y]) => area(new Vector2(x, y))) || area(new Vector2((o.box.min.x + o.box.max.x) / 2, (o.box.min.y + o.box.max.y) / 2));
  const gone = new Set(own.filter(inArea).map((o) => o.group));
  if (!material && !gone.size) return 0;

  const ground = groundOf(doc);
  const lines = traceCliffs(ground);
  // A cliff that is made again takes all its old walls along, and walls that go are made again along the whole cliff.
  const rock = new Map<CliffLine, string>();
  if (material) for (const l of lines) if (!area || l.points.some(area)) rock.set(l, material);
  for (let more = true; more;) {
    more = false;
    for (const o of own) {
      for (const l of lines) {
        if (gone.has(o.group) === rock.has(l) || !l.points.some((p) => plan(o.box, p, 64))) continue;
        if (rock.has(l)) gone.add(o.group); else rock.set(l, o.material);
        more = true;
      }
    }
  }

  const old = own.filter((o) => gone.has(o.group)).map((o) => o.solid);
  if (old.length) history.remove('Remove rock faces', old);
  for (const s of old) editor.selection.solids.delete(s);
  const heights = sampler(ground);
  const made: MapSolid[] = [];
  let id = Math.max(0, ...own.map((o) => Number(o.group) || 0));
  for (const [line, mat] of rock) {
    id++;
    for (const node of wallsOf(doc, line, heights, mat, String(id))) made.push(doc.addSolid(node));
  }
  if (made.length) history.added('Rock faces', made);
  return made.length;
}

/** Gives every cliff on the map rock faces, or with null takes all of them away. One undo step. Returns how many walls there are. */
export function allCliffs(editor: Editor, material: string | null): number {
  let n = 0;
  editor.history.group(material ? 'Rock faces on all cliffs' : 'Remove rock faces', () => {
    if (material) n = fitCliffs(editor, null, material);
    else {
      const own = editor.doc.worldEntity.solids.filter(isCliff);
      if (own.length) editor.history.remove('Remove rock faces', own);
      for (const s of own) editor.selection.solids.delete(s);
    }
  });
  editor.changed();
  return n;
}
