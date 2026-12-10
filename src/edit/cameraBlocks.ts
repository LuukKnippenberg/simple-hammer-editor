import { Box3, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import { KVPair } from '../vmf/keyvalues.ts';
import type { MapEntity, MapSolid, VmfDocument } from '../vmf/map.ts';
import { boxSolid, solidBounds } from './brushes.ts';
import { readDisp, vertexPos } from './terrain.ts';

/**
 * Camera blocks: the game's camera doesn't follow the ground but the floor of the map boundary, so on a high hill it
 * ends up in the ground. Player clip blocks in the boundary entity, as high as the hill, lift it there. The ones made
 * here are marked, so they can be made again when the ground has changed.
 */

const MARK = 'she_camera';
/** Blocks are this wide, and a multiple of STEP high. */
const CELL = 256, STEP = 128;
/** Ground this far above what the camera rides on gets a block. Fully zoomed in, the camera is about 218 above it. */
const LIMIT = 150;
/** The camera rides on a box this far to all sides, so a block lifts it before it is over it. */
const HALF = 128;

const isOurs = (s: MapSolid) => s.node.child('editor')?.get(MARK) === '1';

interface Boundary { entity: MapEntity; /** The inside of its floor, at its top. */ floor: Box3; blocks: { solid: MapSolid; box: Box3 }[] }

/** The map boundary's floor, and the blocks standing on it. */
function boundaryOf(doc: VmfDocument): Boundary | null {
  const entity = doc.entities.find((e) => e.classname === 'func_map_boundary' && e.solids.length > 0);
  if (!entity) return null;
  const all = entity.solids.map((solid) => ({ solid, box: solidBounds(solid) }));
  const whole = all.reduce((b, s) => b.union(s.box), new Box3());
  const wide = (b: Box3, a: 'x' | 'y') => b.max[a] - b.min[a] > (whole.max[a] - whole.min[a]) * 0.8;
  const floor = all.filter((s) => wide(s.box, 'x') && wide(s.box, 'y')).sort((a, b) => a.box.max.z - b.box.max.z)[0];
  if (!floor || floor.box.max.z > whole.min.z + (whole.max.z - whole.min.z) / 2) return null;
  // Walls are as tall as the boundary; the floor and the ceiling are wide.
  const tall = (whole.max.z - whole.min.z) * 0.8;
  const blocks = all.filter((s) => s !== floor && !(wide(s.box, 'x') && wide(s.box, 'y')) && s.box.max.z - s.box.min.z < tall && s.box.min.z < floor.box.max.z + 1024);
  return { entity, floor: floor.box, blocks };
}

const peaks = new WeakMap<MapSolid, { version: number; cells: [string, number][] }>();

/** The highest ground of a patch in each cell it covers. */
function peaksOf(s: MapSolid): [string, number][] {
  const had = peaks.get(s);
  if (had?.version === s.version) return had.cells;
  const cells = new Map<string, number>();
  const d = readDisp(s);
  if (d?.floor) {
    for (let i = 0; i < d.size * d.size; i++) {
      const p = vertexPos(d, i);
      // A vertex on a cell's edge counts for the cells on both sides.
      for (const x of new Set([Math.floor((p.x - 1) / CELL), Math.floor((p.x + 1) / CELL)])) {
        for (const y of new Set([Math.floor((p.y - 1) / CELL), Math.floor((p.y + 1) / CELL)])) {
          const k = `${x},${y}`;
          cells.set(k, Math.max(cells.get(k) ?? -Infinity, p.z));
        }
      }
    }
  }
  const out = [...cells];
  peaks.set(s, { version: s.version, cells: out });
  return out;
}

/** The blocks high ground needs, as one box per cell. `theirs` are blocks that aren't ours to change. */
function wanted(doc: VmfDocument, b: Boundary, theirs: Box3[]): Map<string, number> {
  const out = new Map<string, number>();
  const high = new Map<string, number>();
  for (const s of doc.worldEntity.solids) {
    if (!s.isDisplacement) continue;
    for (const [k, z] of peaksOf(s)) high.set(k, Math.max(high.get(k) ?? -Infinity, z));
  }
  for (const [k, z] of high) {
    const [cx, cy] = k.split(',').map(Number);
    const x = (cx + 0.5) * CELL, y = (cy + 0.5) * CELL;
    // Scenery beyond the boundary: the camera never gets there.
    if (x < b.floor.min.x || x > b.floor.max.x || y < b.floor.min.y || y > b.floor.max.y) continue;
    const ride = Math.max(b.floor.max.z, ...theirs.filter((t) => x > t.min.x - HALF && x < t.max.x + HALF && y > t.min.y - HALF && y < t.max.y + HALF).map((t) => t.max.z));
    if (z - ride > LIMIT) out.set(k, Math.floor((z - b.floor.max.z) / STEP));
  }
  return out;
}

/** Merges cells of the same height into boxes, row by row. */
function boxes(cells: Map<string, number>, floor: number, within: Box3): Box3[] {
  const out: Box3[] = [];
  const left = new Map(cells);
  const keys = [...left.keys()].map((k) => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  for (const [x, y] of keys) {
    const n = left.get(`${x},${y}`);
    if (n === undefined) continue;
    const same = (cx: number, cy: number) => left.get(`${cx},${cy}`) === n;
    let x1 = x, y1 = y;
    while (same(x1 + 1, y)) x1++;
    const row = (cy: number) => { for (let cx = x; cx <= x1; cx++) if (!same(cx, cy)) return false; return true; };
    while (row(y1 + 1)) y1++;
    for (let cy = y; cy <= y1; cy++) for (let cx = x; cx <= x1; cx++) left.delete(`${cx},${cy}`);
    const box = new Box3(new Vector3(x * CELL, y * CELL, floor), new Vector3((x1 + 1) * CELL, (y1 + 1) * CELL, floor + n * STEP));
    box.min.x = Math.max(box.min.x, within.min.x); box.min.y = Math.max(box.min.y, within.min.y);
    box.max.x = Math.min(box.max.x, within.max.x); box.max.y = Math.min(box.max.y, within.max.y);
    out.push(box);
  }
  return out;
}

const boxKey = (b: Box3) => [...b.min.toArray(), ...b.max.toArray()].map(Math.round).join(',');

export interface CameraBlocks { /** How many boxes the high ground needs. */ need: number; /** Whether the map has exactly those. */ ok: boolean }

/** Whether high ground has the camera blocks it needs; null without a map boundary. */
export function cameraBlocks(doc: VmfDocument): CameraBlocks | null {
  const b = boundaryOf(doc);
  if (!b) return null;
  const ours = b.blocks.filter((s) => isOurs(s.solid)).map((s) => s.box);
  const theirs = b.blocks.filter((s) => !isOurs(s.solid)).map((s) => s.box);
  const need = boxes(wanted(doc, b, theirs), b.floor.max.z, b.floor);
  const have = new Set(ours.map(boxKey));
  return { need: need.length, ok: need.length === ours.length && need.every((n) => have.has(boxKey(n))) };
}

/** Makes the camera blocks the high ground needs, in place of the ones made before. One undo step. */
export function makeCameraBlocks(editor: Editor): void {
  const b = boundaryOf(editor.doc);
  if (!b) return;
  const { entity } = b;
  const old = b.blocks.filter((s) => isOurs(s.solid)).map((s) => s.solid);
  const theirs = b.blocks.filter((s) => !isOurs(s.solid)).map((s) => s.box);
  const need = boxes(wanted(editor.doc, b, theirs), b.floor.max.z, b.floor);
  // The entity as a whole: its origin changes along with its brushes.
  const end = editor.history.begin('Camera blocks', [], [entity]);
  for (const o of old) editor.doc.removeSolid(o);
  for (const n of need) {
    const node = boxSolid(editor.doc, n.min, n.max, 'TOOLS/TOOLSPLAYERCLIP');
    node.child('editor')!.items.push(new KVPair(MARK, '1'));
    editor.doc.addSolid(node, entity);
  }
  // The game traces from under the ceiling to the boundary's origin to tell what is inside: a block around or in
  // front of it would put the whole map outside.
  const top = Math.max(-Infinity, ...need.map((n) => n.max.z));
  const at = entity.origin ?? new Vector3();
  if (need.length && at.z < top + 64) {
    const p = entity.origin ?? b.floor.getCenter(new Vector3());
    entity.set('origin', `${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(top + 64)}`);
  }
  end();
  editor.changed();
}
