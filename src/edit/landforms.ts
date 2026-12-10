import { Vector3 } from 'three';
import { writeHeights, writeAlphas, lift, planDistance, planKey, vertexPos, type Disp } from './terrain.ts';
import { fbm, paintLayer, writeBlendRows } from './multiblend.ts';

/** Ready-made ground shapes: hills and craters, height levels with cliffs, and dirt on steep slopes. */

export type HillShape = 'round' | 'plateau' | 'bluff' | 'rough';

export interface Hill {
  shape: HillShape;
  radius: number;
  /** Units up; negative digs a crater. */
  height: number;
  /** Bluff: the direction of its gentle side, in radians. */
  dir: number;
  /** Rough: which bumps. */
  seed: number;
}

const smoothstep = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

/** How much of its height a hill has at (dx, dy) from its middle, 0..1. */
export function hillShare(h: Hill, dx: number, dy: number): number {
  const t = Math.hypot(dx, dy) / h.radius;
  if (t >= 1) return 0;
  const round = (1 - t * t) ** 2;
  if (h.shape === 'plateau') return smoothstep((1 - t) / 0.5);
  if (h.shape === 'bluff') {
    // Its sides take up a fifth of the radius on the steep side and four fifths on the gentle one.
    const turn = (1 + Math.cos(Math.atan2(dy, dx) - h.dir)) / 2;
    return smoothstep((1 - t) / (0.2 + 0.6 * smoothstep(turn * 1.4 - 0.3)));
  }
  if (h.shape === 'rough') return round * (0.55 + 0.9 * fbm(dx, dy, Math.max(160, h.radius * 0.6), h.seed));
  return round;
}

/** The vertex nearest to a point, which a hill is centred on so it gets its full height. */
export function nearestVertex(disps: Disp[], p: Vector3): Vector3 {
  let best = p, least = Infinity;
  for (const d of disps) {
    if (!d.floor || planDistance(d.bounds, p.x, p.y) > d.step) continue;
    for (let i = 0; i < d.size * d.size; i++) {
      const v = vertexPos(d, i), dist = Math.hypot(v.x - p.x, v.y - p.y);
      if (dist < least) { least = dist; best = v; }
    }
  }
  return best;
}

/** Where a hill is put, and which way its east and north point there (a mirrored hill). */
export interface HillPlace { centre: Vector3; turn?: (dx: number, dy: number) => [number, number] }

/** Puts a hill or crater on the ground, in one or more places. Returns the displacements it changed. */
export function hillTerrain(disps: Disp[], at: Vector3 | HillPlace[], h: Hill): Disp[] {
  const places: HillPlace[] = Array.isArray(at) ? at : [{ centre: at }];
  const changed = new Set<Disp>();
  // A flat top is flat: it goes to one height instead of following the ground below it.
  const flat = h.shape === 'plateau' || h.shape === 'bluff';
  for (const d of disps) {
    if (!d.floor || places.every(({ centre }) => planDistance(d.bounds, centre.x, centre.y) >= h.radius)) continue;
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      let f = 0, top = 0;
      for (const { centre, turn } of places) {
        const dx = p.x - centre.x, dy = p.y - centre.y;
        const share = turn ? hillShare(h, ...turn(dx, dy)) : hillShare(h, dx, dy);
        if (share > f) { f = share; top = centre.z + h.height; }
      }
      if (f <= 0) continue;
      let dz = flat ? (top - p.z) * f : h.height * f;
      // On a hillside, a plateau doesn't cut into the ground above it (or a crater fill what's below).
      if (h.height > 0 ? dz < 0 : dz > 0) dz = 0;
      lift(d, i, dz);
      changed.add(d);
    }
  }
  for (const d of changed) writeHeights(d);
  return [...changed];
}

export type LevelMode = 'up' | 'same' | 'down';

/** The height to paint with, starting at a point: a whole number of levels above the undug ground there. */
export function levelTarget(disps: Disp[], p: Vector3, step: number, mode: LevelMode): number {
  let base = 0, at = p.z, least = Infinity;
  for (const d of disps) {
    if (!d.floor) continue;
    for (let i = 0; i < d.size * d.size; i++) {
      const v = vertexPos(d, i), dist = Math.hypot(v.x - p.x, v.y - p.y);
      if (dist < least) { least = dist; base = d.base[i].z; at = v.z; }
    }
  }
  return base + (Math.round((at - base) / step) + (mode === 'up' ? 1 : mode === 'down' ? -1 : 0)) * step;
}

/**
 * Sets the ground within `radius` of a point to a level's height. The next vertex out stays where it was, so the
 * edge is always a cliff. Up never lowers ground that is higher already, and Down never raises it.
 */
export function levelTerrain(disps: Disp[], centre: Vector3, radius: number, target: number, mode: LevelMode): Disp[] {
  const changed = new Set<Disp>();
  for (const d of disps) {
    if (!d.floor || planDistance(d.bounds, centre.x, centre.y) > radius) continue;
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      if (Math.hypot(p.x - centre.x, p.y - centre.y) > radius) continue;
      const dz = target - p.z;
      if (Math.abs(dz) < 0.01 || (mode === 'up' && dz < 0) || (mode === 'down' && dz > 0)) continue;
      lift(d, i, dz);
      changed.add(d);
    }
  }
  for (const d of changed) writeHeights(d);
  return [...changed];
}

/** Calls `fn` with the three vertices of every triangle of a displacement's grid. */
function triangles(d: Disp, fn: (a: number, b: number, c: number) => void): void {
  for (let r = 0; r + 1 < d.size; r++) {
    for (let c = 0; c + 1 < d.size; c++) {
      const i = r * d.size + c;
      fn(i, i + 1, i + d.size);
      fn(i + 1, i + d.size + 1, i + d.size);
    }
  }
}

const upright = (n: Vector3) => (n.z < 0 ? n.negate() : n);
const steepness = (n: Vector3) => (Math.acos(Math.max(0, Math.min(1, n.z / (n.length() || 1)))) * 180) / Math.PI;

/** The steepest ground within `radius` of a point, in degrees. */
export function steepest(disps: Disp[], centre: Vector3, radius: number): number {
  let worst = 0;
  for (const d of disps) {
    if (!d.floor || planDistance(d.bounds, centre.x, centre.y) > radius) continue;
    const at = Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i));
    triangles(d, (a, b, c) => {
      if (![a, b, c].some((i) => Math.hypot(at[i].x - centre.x, at[i].y - centre.y) < radius)) return;
      worst = Math.max(worst, steepness(upright(at[b].clone().sub(at[a]).cross(at[c].clone().sub(at[a])))));
    });
  }
  return worst;
}

/** Slopes from here start to get dirt, and from there are all dirt (degrees, averaged around a vertex). */
const DIRT_FROM = 28, DIRT_ALL = 42;

/**
 * Paints the second texture of the ground's own blend (with a MultiBlend, `layer`) on steep slopes, where `inside`.
 * It never takes painted texture away. Returns the displacements it changed.
 */
export function paintSteep(disps: Disp[], layer: number, inside: (p: Vector3) => boolean = () => true): Disp[] {
  const floors = disps.filter((d) => d.floor);
  // Slopes are averaged around each vertex, also across seams, so neighbouring patches get the same paint.
  const normals = new Map<string, Vector3>();
  for (const d of floors) {
    const at = Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i));
    triangles(d, (a, b, c) => {
      const n = upright(at[b].clone().sub(at[a]).cross(at[c].clone().sub(at[a])));
      for (const i of [a, b, c]) {
        const k = planKey(at[i]);
        const had = normals.get(k);
        if (had) had.add(n); else normals.set(k, n.clone());
      }
    });
  }
  const changed = new Set<Disp>();
  for (const d of floors) {
    const multi = !!d.node.child('multiblend');
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      const f = smoothstep((steepness(normals.get(planKey(p))!) - DIRT_FROM) / (DIRT_ALL - DIRT_FROM));
      if (f <= 0 || !inside(p)) continue;
      if (multi) paintLayer(d.blend, i, layer, f);
      else if (d.alphas[i] < 255 * f) d.alphas[i] = 255 * f;
      else continue;
      changed.add(d);
    }
  }
  for (const d of changed) {
    if (d.node.child('multiblend')) writeBlendRows(d.node, d.size, d.blend);
    else writeAlphas(d);
  }
  return [...changed];
}
