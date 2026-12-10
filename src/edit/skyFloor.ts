import { Vector3, type Box3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapSolid, VmfDocument } from '../vmf/map.ts';
import { readDisp, vertexPos } from './terrain.ts';
import { remapSolid, solidBounds, translateSolid } from './brushes.ts';

/**
 * Ground dug into or through the sky shell's floor. Such a map compiles without a word, but the engine drops the
 * ground there from the navmesh, so units can't walk on it.
 */

const SKY = 'TOOLS/TOOLSSKYBOX';
/** Room between the lowest ground and the sky floor, as a New map has. */
const GAP = 64;
/** Ground this close above the floor counts as in it: the navmesh looks 2 units up. */
const NEAR = 2;

interface SkyBox { solid: MapSolid; box: Box3 }

const skyBoxes = (doc: VmfDocument): SkyBox[] => doc.worldEntity.solids
  .filter((s) => !s.isDisplacement && s.sides.every((x) => x.material.toUpperCase() === SKY))
  .map((solid) => ({ solid, box: solidBounds(solid) }));

/** The sky brushes lying under ground: flat ones, wider than tall. */
const floorsOf = (sky: SkyBox[]) => sky.filter(({ box }) => {
  const h = box.max.z - box.min.z;
  return box.max.x - box.min.x > h && box.max.y - box.min.y > h;
});

/** The top of the sky floor under a point that lies above it at `above` (the undug ground), or null. */
export function skyFloorUnder(doc: VmfDocument, x: number, y: number, above: number): number | null {
  let top: number | null = null;
  for (const { box } of floorsOf(skyBoxes(doc))) {
    if (x < box.min.x || x > box.max.x || y < box.min.y || y > box.max.y || box.max.z > above) continue;
    top = Math.max(top ?? -Infinity, box.max.z);
  }
  return top;
}

const reads = new WeakMap<MapSolid, { version: number; undug: number; low: number; x: number; y: number }>();

/** A patch's lowest point and the height of its brush, read once per version. */
function lowest(s: MapSolid) {
  const had = reads.get(s);
  if (had && had.version === s.version) return had;
  const d = readDisp(s);
  const out = { version: s.version, undug: solidBounds(s).max.z, low: Infinity, x: 0, y: 0 };
  if (d?.floor) for (let i = 0; i < d.size * d.size; i++) { const p = vertexPos(d, i); if (p.z < out.low) { out.low = p.z; out.x = p.x; out.y = p.y; } }
  reads.set(s, out);
  return out;
}

/** The lowest ground that lies in or under the sky floor, or null when all of it is above. */
export function groundBelowSky(doc: VmfDocument): { x: number; y: number; z: number; floor: number } | null {
  const floors = floorsOf(skyBoxes(doc));
  let worst: { x: number; y: number; z: number; floor: number } | null = null;
  for (const s of doc.worldEntity.solids) {
    if (!s.isDisplacement) continue;
    const g = lowest(s);
    for (const { box } of floors) {
      if (box.max.z > g.undug || g.low > box.max.z + NEAR || g.x < box.min.x || g.x > box.max.x || g.y < box.min.y || g.y > box.max.y) continue;
      if (!worst || g.low < worst.z) worst = { x: g.x, y: g.y, z: g.low, floor: box.max.z };
    }
  }
  return worst;
}

/** Moves the sky floor down until it lies below all ground, and the sky walls with it. One undo step. */
export function lowerSkyFloor(editor: Editor): void {
  const low = groundBelowSky(editor.doc);
  if (!low) return;
  const top = Math.floor((low.z - GAP) / GAP) * GAP;
  const down = low.floor - top;
  const sky = skyBoxes(editor.doc);
  const floors = floorsOf(sky).filter(({ box }) => Math.abs(box.max.z - low.floor) < 1);
  const depth = Math.min(...floors.map(({ box }) => box.min.z));
  const walls = sky.filter((w) => !floors.includes(w) && w.box.min.z >= depth - 1 && w.box.min.z <= low.floor + 1);
  const end = editor.history.begin('Lower the sky floor', [...floors, ...walls].map((b) => b.solid));
  for (const { solid } of floors) translateSolid(solid, new Vector3(0, 0, -down));
  for (const { solid, box } of walls) {
    const to = box.clone();
    to.min.z -= down;
    remapSolid(solid, box, to);
  }
  end();
  editor.changed();
}
