import { Box3, Vector3 } from 'three';
import { KVNode, KVPair } from '../vmf/keyvalues.ts';
import type { MapSolid } from '../vmf/map.ts';
import { buildBrushFaces } from '../geom/brush.ts';
import { buildDisplacement } from '../geom/displacement.ts';
import { clearBlendRows, noiseWeight, paintLayer, readBlendRows, writeBlendRows, type NoiseLayer } from './multiblend.ts';

/**
 * Painting and sculpting displacement terrain. A brush stroke changes the alphas (which of a blend
 * material's two textures shows) or the distances (height) of every displacement vertex in its radius.
 * Vertices are found by their position seen from above, so the shared edges of neighbouring patches change
 * alike and no cracks open.
 */

export type BrushMode = 'paint' | 'erase' | 'raise' | 'lower' | 'smooth' | 'flatten';
/** What the Ground tool does: the brushes, the ramp dragged from one point to another, hills and height levels. */
export type GroundMode = BrushMode | 'ramp' | 'hill' | 'level';

/** Blend materials: alpha 0 shows the first texture, 255 the second. */
export const GROUND_SETS = [
  { material: 'NATURE/BLENDGRASSDIRT01A', label: 'Grass → dirt' },
  { material: 'NATURE/BLEND_GRASS01_MUD01', label: 'Grass → mud' },
  { material: 'NATURE/BLENDDIRTGRASS01', label: 'Gravel → dirt' },
  { material: 'NATURE/BLENDRUBBLEDIRT001A', label: 'Rubble → dirt' },
  { material: 'NATURE/BLENDSTONEDIRT001A', label: 'Cobble → dirt' },
  { material: 'NATURE/BLENDDEBRIS002A', label: 'Dirt → concrete debris' },
  { material: 'NATURE/BLENDROCKSAND004A', label: 'Rock → sand' },
  { material: 'NATURE/BLENDSNOWFLOOR005C', label: 'Snow → trodden snow' },
] as const;

/** One displacement, with its rows unpacked for editing. */
export interface Disp {
  solid: MapSolid;
  node: KVNode;
  size: number;
  normals: Float32Array;
  dists: Float32Array;
  alphas: Float32Array;
  /** MultiBlend weights, four per vertex. */
  blend: Float32Array;
  /** Undisplaced positions plus offsets and elevation, so position = base + normal · distance. */
  base: Vector3[];
  /** Spacing between neighbouring vertices. */
  step: number;
  bounds: Box3;
  /** Whether the face looks up: shaping moves ground up and down, and leaves walls made of terrain alone. */
  floor: boolean;
}

function rows(node: KVNode | undefined, size: number, stride: number): Float32Array {
  const out = new Float32Array(size * size * stride);
  for (let r = 0; r < size && node; r++) {
    const vals = (node.get('row' + r) ?? '').trim().split(/\s+/);
    for (let k = 0; k < size * stride && k < vals.length; k++) out[r * size * stride + k] = parseFloat(vals[k]) || 0;
  }
  return out;
}

function writeRows(disp: KVNode, name: string, size: number, stride: number, data: Float32Array, decimals = 2): void {
  let block = disp.child(name);
  if (!block) {
    block = new KVNode(name);
    disp.items.push(block);
  }
  const k10 = 10 ** decimals;
  const fmt = (v: number) => String(Math.round(v * k10) / k10);
  for (let r = 0; r < size; r++) {
    const vals: string[] = [];
    for (let k = 0; k < size * stride; k++) vals.push(fmt(data[r * size * stride + k]));
    block.set('row' + r, vals.join(' '));
  }
}

/** The editable displacement of a brush, or null. */
export function readDisp(solid: MapSolid): Disp | null {
  const faces = buildBrushFaces(solid);
  for (const face of faces) {
    const node = face.side.dispinfo;
    if (!node) continue;
    const grid = buildDisplacement(face, node);
    if (!grid) continue;
    const size = grid.size;
    const normals = rows(node.child('normals'), size, 3);
    const dists = rows(node.child('distances'), size, 1);
    const alphas = rows(node.child('alphas'), size, 1);
    // Vertices whose normal is unset (flat, never sculpted) move along the face normal.
    for (let i = 0; i < size * size; i++) {
      if (normals[i * 3] === 0 && normals[i * 3 + 1] === 0 && normals[i * 3 + 2] === 0) {
        normals[i * 3] = face.plane.normal.x; normals[i * 3 + 1] = face.plane.normal.y; normals[i * 3 + 2] = face.plane.normal.z;
      }
    }
    const base = grid.positions.map((p, i) => p.clone().addScaledVector(new Vector3(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]), -dists[i]));
    const bounds = new Box3().setFromPoints(grid.positions);
    return { solid, node, size, normals, dists, alphas, blend: readBlendRows(node, size), base, step: grid.base[0].distanceTo(grid.base[1]), bounds, floor: face.plane.normal.z > 0.3 };
  }
  return null;
}

export const vertexPos = (d: Disp, i: number) =>
  d.base[i].clone().add(new Vector3(d.normals[i * 3], d.normals[i * 3 + 1], d.normals[i * 3 + 2]).multiplyScalar(d.dists[i]));

export interface BrushOptions {
  mode: BrushMode;
  radius: number;
  /** 0..1 per dab. */
  strength: number;
  /** Raise and lower: units the ground under the centre moves by in this dab, instead of going by the strength. */
  amount?: number;
  /** How much of the radius fades out: 1 from the centre (soft), towards 0 only at the rim (hard). */
  edge?: number;
  /** Flatten: the height to level to (one for each place, when there are more). */
  level?: number | number[];
  /** Paint a MultiBlend layer (0 = base, 1..3) instead of the two-texture alphas; Erase goes back to the base. */
  layer?: number;
}

/** The brush's effect `dist` from its centre, 0..1. */
export function brushFalloff(dist: number, radius: number, edge = 1): number {
  const soft = Math.max(0.05, Math.min(1, edge));
  const t = Math.max(0, dist / radius - (1 - soft)) / soft;
  return t >= 1 - 1e-9 ? 0 : (1 - t * t) * (1 - t * t);
}

/** How far a point is from a box, seen from above. */
export const planDistance = (b: Box3, x: number, y: number) =>
  Math.hypot(Math.max(0, b.min.x - x, x - b.max.x), Math.max(0, b.min.y - y, y - b.max.y));

/** Moves a vertex up or down, whichever way its own normal points. */
export function lift(d: Disp, i: number, dz: number): void {
  const n = d.normals, k = i * 3;
  if (Math.abs(n[k]) < 1e-4 && Math.abs(n[k + 1]) < 1e-4 && n[k + 2]) {
    d.dists[i] += dz / n[k + 2];
    return;
  }
  const v = new Vector3(n[k], n[k + 1], n[k + 2]).multiplyScalar(d.dists[i]);
  v.z += dz;
  const len = v.length();
  if (len > 1e-3) { n[k] = v.x / len; n[k + 1] = v.y / len; n[k + 2] = v.z / len; } else { n[k] = n[k + 1] = 0; n[k + 2] = 1; }
  d.dists[i] = len;
}

/** Writes a sculpted displacement's heights back to its node. */
export function writeHeights(d: Disp): void {
  writeRows(d.node, 'distances', d.size, 1, d.dists);
  // Two decimals would move the vertices of tilted normals sideways and open cracks between patches.
  writeRows(d.node, 'normals', d.size, 3, d.normals, 6);
  d.bounds = new Box3().setFromPoints(Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i)));
}

/** Writes a displacement's painted texture back to its node. */
export const writeAlphas = (d: Disp): void => writeRows(d.node, 'alphas', d.size, 1, d.alphas);

/** Remembers a displacement's heights; the function returned puts them back exactly (its node too). */
export function heightSnapshot(d: Disp): () => void {
  const dists = d.dists.slice(), normals = d.normals.slice(), bounds = d.bounds.clone();
  const blocks = ['distances', 'normals'].map((name) => ({ name, props: d.node.child(name)?.props }));
  return () => {
    d.dists.set(dists);
    d.normals.set(normals);
    d.bounds.copy(bounds);
    for (const { name, props } of blocks) {
      const block = d.node.child(name);
      if (props) for (const [k, v] of props) block!.set(k, v);
      else if (block) d.node.removeChild(block);
    }
  };
}

export const planKey = (p: Vector3) => `${Math.round(p.x)},${Math.round(p.y)}`;

/**
 * Moves vertices towards the average of their neighbours, `passes` times. Vertices that meet at a seam count as one,
 * with the neighbours from both sides, so they stay together. `weight` is how far each vertex goes, 0..1.
 */
function smooth(disps: Disp[], passes: number, weight: (p: Vector3) => number): Set<Disp> {
  const index = new Map<string, number>();
  const z: number[] = [], w: number[] = [], near: Set<number>[] = [];
  const verts: [Disp, number, number][] = [];
  for (const d of disps) {
    const ids: number[] = [];
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i), k = planKey(p);
      let id = index.get(k);
      if (id === undefined) {
        index.set(k, (id = z.length));
        z.push(p.z); w.push(weight(p)); near.push(new Set());
      }
      ids.push(id);
      if (w[id] > 0) verts.push([d, i, id]);
    }
    const link = (a: number, b: number) => { if (a !== b) { near[a].add(b); near[b].add(a); } };
    for (let r = 0; r < d.size; r++) {
      for (let c = 0; c < d.size; c++) {
        if (c + 1 < d.size) link(ids[r * d.size + c], ids[r * d.size + c + 1]);
        if (r + 1 < d.size) link(ids[r * d.size + c], ids[(r + 1) * d.size + c]);
      }
    }
  }
  const before = [...z];
  for (let k = 0; k < passes; k++) {
    const from = [...z];
    for (let id = 0; id < z.length; id++) {
      if (w[id] <= 0 || !near[id].size) continue;
      let sum = 0;
      for (const n of near[id]) sum += from[n];
      z[id] += (sum / near[id].size - from[id]) * w[id];
    }
  }
  const changed = new Set<Disp>();
  for (const [d, i, id] of verts) { lift(d, i, z[id] - before[id]); changed.add(d); }
  return changed;
}

/** The radius a dab really has: a brush smaller than the gap between vertices would miss them all. */
export function brushRadius(disps: Disp[], centre: Vector3, radius: number): number {
  return Math.max(radius, ...disps.filter((d) => planDistance(d.bounds, centre.x, centre.y) === 0).map((d) => d.step * 0.75));
}

/** How many times one dab averages neighbours: a wide brush needs more to level a broad hill. */
const smoothPasses = (radius: number, step: number) => Math.max(1, Math.min(6, Math.round(radius / step)));

/**
 * One dab of the brush at a place, or at several at once (mirrored; where they overlap, the strongest counts). Returns
 * the displacements it changed (their nodes are already updated; bump their solids' versions to redraw). The brush is a
 * cylinder: how high the ground is doesn't matter, or the patches at a hill's foot would stay behind and tear off the
 * hill.
 */
export function dab(disps: Disp[], at: Vector3 | Vector3[], o: BrushOptions): Disp[] {
  const centres = Array.isArray(at) ? at : [at];
  const painting = o.mode === 'paint' || o.mode === 'erase';
  const radius = Math.max(...centres.map((c) => brushRadius(disps, c, o.radius)));
  const near = disps.filter((d) => (painting || d.floor) && centres.some((c) => planDistance(d.bounds, c.x, c.y) <= radius));
  const changed = new Set<Disp>();
  /** The place that counts at a point, and how much. */
  let place = 0;
  const strongest = (p: Vector3) => {
    let best = 0;
    centres.forEach((c, k) => {
      const f = brushFalloff(Math.hypot(p.x - c.x, p.y - c.y), radius, o.edge);
      if (f > best) { best = f; place = k; }
    });
    return best;
  };
  const each = (fn: (d: Disp, i: number, p: Vector3, f: number) => void) => {
    for (const d of near) {
      for (let i = 0; i < d.size * d.size; i++) {
        const p = vertexPos(d, i);
        const f = strongest(p);
        if (f <= 0) continue;
        changed.add(d);
        fn(d, i, p, f);
      }
    }
  };
  if (painting) {
    const target = o.mode === 'paint' ? 255 : 0;
    const layer = o.mode === 'erase' ? 0 : o.layer;
    each((d, i, _p, f) => {
      if (o.layer !== undefined) paintLayer(d.blend, i, layer!, f * o.strength);
      else d.alphas[i] += (target - d.alphas[i]) * f * o.strength;
    });
  } else if (o.mode === 'raise' || o.mode === 'lower') {
    const dz = (o.mode === 'raise' ? 1 : -1) * (o.amount ?? o.radius * 0.08 * o.strength);
    each((d, i, _p, f) => lift(d, i, dz * f));
  } else if (o.mode === 'flatten') {
    each((d, i, p, f) => lift(d, i, (((Array.isArray(o.level) ? o.level[place] : o.level) ?? p.z) - p.z) * f * o.strength));
  } else {
    const passes = near.length ? smoothPasses(radius, Math.min(...near.map((d) => d.step))) : 0;
    for (const d of smooth(near, passes, (p) => strongest(p) * o.strength)) changed.add(d);
  }
  for (const d of changed) {
    if (!painting) writeHeights(d);
    else if (o.layer !== undefined) writeBlendRows(d.node, d.size, d.blend);
    else writeAlphas(d);
  }
  return [...changed];
}

/**
 * Makes an even slope from `a` to `b`: flat across for `half` units to both sides of the line, then blending into
 * the ground over `margin`. Nothing changes beyond the two ends. Returns the displacements it changed.
 */
export function rampTerrain(disps: Disp[], a: Vector3, b: Vector3, half: number, margin: number): Disp[] {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  if (len < 1) return [];
  const changed = new Set<Disp>();
  for (const d of disps) {
    if (!d.floor) continue;
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len);
      const out = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len - half;
      if (t < -1e-3 || t > 1 + 1e-3 || out >= margin) continue;
      const u = out <= 0 ? 1 : 1 - out / margin;
      lift(d, i, (a.z + (b.z - a.z) * Math.max(0, Math.min(1, t)) - p.z) * u * u * (3 - 2 * u));
      changed.add(d);
    }
  }
  for (const d of changed) writeHeights(d);
  return [...changed];
}

/** The steepness of a slope in degrees. */
export const slopeAngle = (run: number, rise: number) => (Math.atan2(Math.abs(rise), run) * 180) / Math.PI;

/**
 * What units can walk on, in degrees: all of them up to WALK_ALL; above it the navmesh of the bigger ones gets
 * holes (Recast's ledge test), and above WALK_MAX (the game's `recast_maxslope`) nobody on foot gets up.
 */
export const WALK_ALL = 36, WALK_MAX = 45;

/** Who can walk a slope, in a few words. */
export const walkLabel = (deg: number) => (deg <= WALK_ALL ? 'everyone can walk it' : deg <= WALK_MAX ? 'small units only' : 'nobody can walk it');

/**
 * Sets a displacement brush's top material (the blend set), keeping its alphas. MultiBlend materials get
 * weight rows (all zero: the base layer); other materials lose them, since VBSP writes multiblend data for
 * any displacement that has the rows.
 */
/** The displacements among `solids` whose ground material is `material` (any case). */
export function patchesUsing(solids: MapSolid[], material: string): MapSolid[] {
  const m = material.toUpperCase();
  return solids.filter((s) => s.sides.some((side) => side.dispinfo && side.material.toUpperCase() === m));
}

/** Points displacements at another ground material, keeping their weights (record a history step around it). */
export function repointPatches(solids: MapSolid[], material: string): void {
  for (const s of solids) {
    for (const side of s.sides) {
      if (!side.dispinfo) continue;
      side.material = material.toUpperCase();
      side.node.set('material', side.material);
    }
    s.reload();
  }
}

export function setGroundMaterial(d: Disp, material: string, multiblend = false): boolean {
  const side = d.solid.sides.find((s) => s.dispinfo);
  if (!side) return false;
  if (multiblend && !d.node.child('multiblend')) writeBlendRows(d.node, d.size, d.blend);
  if (!multiblend && d.node.child('multiblend')) {
    clearBlendRows(d.node);
    d.blend.fill(0);
  }
  if (side.material.toUpperCase() === material.toUpperCase()) return false;
  side.material = material.toUpperCase();
  side.node.set('material', side.material);
  return true;
}

/**
 * Fills MultiBlend weights from world-space fractal noise, one noise field per layer, so large ground areas
 * break up into patches instead of showing the same tile everywhere. Neighbouring patches get matching
 * weights on their shared edges. `keep` (0..1) keeps that much of the weights painted before.
 */
export function noiseFill(disps: Disp[], layers: NoiseLayer[], keep = 0): Disp[] {
  for (const d of disps) {
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      for (let k = 0; k < 3; k++) {
        const n = layers.find((l) => l.layer === k + 1);
        const w = n ? noiseWeight(p.x, p.y, n) : 0;
        d.blend[i * 4 + k] = d.blend[i * 4 + k] * keep + w * (1 - keep);
      }
      d.blend[i * 4 + 3] = 1;
    }
    writeBlendRows(d.node, d.size, d.blend);
  }
  return disps;
}

/** Turns a key/value list into a node, for building dispinfo blocks. */
export function rowsNode(name: string, size: number, row: (r: number) => string): KVNode {
  const n = new KVNode(name);
  for (let r = 0; r < size; r++) n.items.push(new KVPair(`row${r}`, row(r)));
  return n;
}
