import type { Editor } from '../editor.ts';
import type { MapSolid } from '../vmf/map.ts';
import { lift, planKey, vertexPos, writeHeights, type Disp } from './terrain.ts';
import { TerrainEdit } from './terrainEdit.ts';
import { groundHeight, groundPoint } from './standing.ts';
import { GroundLock, type Footprint } from './footprints.ts';

/** Fit ground: cuts and fills the ground to a road, building or fence that floats above it or lies buried in it. */

/** The ground stays level this far around a thing (its points are 64 apart), and then slopes up or down this steeply. */
const SHOULDER = 64, BANK = Math.tan((30 * Math.PI) / 180);
/** How far the slopes can reach. */
const REACH = 1024;
/** Ground sticking out of a road by less than this is still under it (a road's top lies a little above its line). */
const CLEAR = 0.5;

const over = (d: Disp, f: Footprint, by: number) =>
  d.bounds.max.x > f.box.x0 - by && d.bounds.min.x < f.box.x1 + by && d.bounds.max.y > f.box.y0 - by && d.bounds.min.y < f.box.y1 + by;

/** Moves the ground to the height the things stand at. Returns the patches changed. */
export function fitTerrain(disps: Disp[], prints: Footprint[]): Disp[] {
  const changed = new Set<Disp>();
  const floors = disps.filter((d) => d.floor);
  const heights = (d: Disp) => Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i).z);
  const before = new Map(floors.map((d) => [d, heights(d)]));
  for (const d of floors) {
    const near = prints.filter((f) => over(d, f, REACH));
    for (let i = 0; near.length && i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      const best = near.map((f) => f.at(p.x, p.y)).reduce((a, b) => (b.out < a.out ? b : a));
      if (best.out >= REACH) continue;
      const slack = Math.max(0, best.out - SHOULDER) * BANK;
      const dz = Math.max(best.z - slack, Math.min(best.z + slack, p.z)) - p.z;
      if (Math.abs(dz) < 0.01) continue;
      lift(d, i, dz);
      changed.add(d);
    }
  }
  // Where a road bends upwards, the ground (straight from point to point) would stick out of it.
  const roads = prints.flatMap((f) => (f.samples?.(32) ?? []).flatMap((s) => floors.filter((d) => over(d, f, 0)).flatMap((d) => {
    const at = groundPoint(d, s.x, s.y);
    return at ? [{ d, at, z: s.z }] : [];
  })));
  for (let pass = 0; pass < 8; pass++) {
    const down = new Map<string, number>();
    for (const { d, at, z } of roads) {
      const out = groundHeight(d, at) - z - CLEAR;
      if (out <= 0.01) continue;
      for (const i of at.i) { const k = planKey(vertexPos(d, i)); down.set(k, Math.max(down.get(k) ?? 0, out)); }
    }
    if (!down.size) break;
    for (const d of floors) {
      for (let i = 0; i < d.size * d.size; i++) {
        const dz = down.get(planKey(vertexPos(d, i)));
        if (dz) { lift(d, i, -dz); changed.add(d); }
      }
    }
  }
  // Less than that isn't worth an undo step: it fits.
  const out = [...changed].filter((d) => heights(d).some((z, i) => Math.abs(z - before.get(d)![i]) > CLEAR));
  for (const d of out) writeHeights(d);
  return out;
}

/**
 * Fits the ground to things (`solids`: the brushes they are, if any), as one undo step; with `lock`, not where other
 * things stand. Returns how many patches changed, or null without terrain under them.
 */
export function fitGround(editor: Editor, prints: Footprint[], lock: boolean, solids: MapSolid[] = []): number | null {
  const entities = prints.map((f) => f.entity);
  const edit = new TerrainEdit(editor, { lock: lock ? new GroundLock(editor, { entities, solids }) : null, fits: entities });
  const disps = [...new Set(prints.flatMap((f) => edit.within({ x0: f.box.x0 - REACH, y0: f.box.y0 - REACH, x1: f.box.x1 + REACH, y1: f.box.y1 + REACH })))];
  if (!disps.some((d) => d.floor && prints.some((f) => over(d, f, 0)))) return null;
  const changed = edit.shape(disps, () => fitTerrain(disps, prints));
  if (changed.length) edit.finish('Fit ground', { fitSky: true });
  return changed.length;
}
