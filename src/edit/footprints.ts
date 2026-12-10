import { Raycaster, Vector3, type Box3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapEntity, MapSolid } from '../vmf/map.ts';
import { buildBrushFaces } from '../geom/brush.ts';
import { ROAD_STYLES, roadLine, roadOf, type RoadSpec } from '../gen/roads.ts';
import { blockOf, idTest, movedBy } from '../gen/buildingStore.ts';
import { isGeneratorHandle } from '../gen/handle.ts';
import { roomsOf } from '../gen/rooms/store.ts';
import { fenceOf } from '../gen/fenceStore.ts';
import { stairsOf } from '../gen/stairsStore.ts';
import { poiOf } from '../gen/poi/registry.ts';
import { fineTurn, turnedBounds, turnPoint, unturn, type TurnRect } from '../gen/turn.ts';

/** Where the things built on the ground stand: the ground under them is locked, and can be fitted to them. */

export interface Footprint {
  /** What stands there, in a word. */
  what: string;
  entity: MapEntity | null;
  box: TurnRect;
  /** How far a point lies outside it (0 inside), and the height it stands at nearest to there. */
  at(x: number, y: number): { out: number; z: number };
  /** A road or fence: points all over it, with its height there. */
  samples?(step: number): P3[];
  /** Points it stands on the ground with. */
  feet?: { x: number; y: number }[];
}

interface P3 { x: number; y: number; z: number }

const grow = (b: TurnRect, by: number): TurnRect => ({ x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by });
function boxOf(pts: { x: number; y: number }[]): TurnRect {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** A strip along stretches, `half` wide to both sides. It ends square, and turns round its corners. */
function stripFootprint(what: string, entity: MapEntity | null, stretches: [P3, P3][], half: number): Footprint {
  const segs = stretches.map(([a, b]) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, b, len, dx: len ? (b.x - a.x) / len : 1, dy: len ? (b.y - a.y) / len : 0 };
  }).filter((s) => s.len > 0.5);
  // Where stretches meet, the corner is round.
  const ends = new Map<string, { p: P3; n: number }>();
  for (const s of segs) {
    for (const p of [s.a, s.b]) {
      const k = `${Math.round(p.x)},${Math.round(p.y)}`, had = ends.get(k);
      if (had) had.n++; else ends.set(k, { p, n: 1 });
    }
  }
  const joints = [...ends.values()].filter((e) => e.n > 1).map((e) => e.p);
  return {
    what, entity,
    box: grow(boxOf(stretches.flat()), half),
    at(x, y) {
      let out = Infinity, near = Infinity, z = 0;
      const take = (o: number, d: number, h: number) => { if (o < out - 1e-6 || (o < out + 1e-6 && d < near)) { out = o; near = d; z = h; } };
      for (const s of segs) {
        const u = (x - s.a.x) * s.dx + (y - s.a.y) * s.dy, v = Math.abs((y - s.a.y) * s.dx - (x - s.a.x) * s.dy);
        const past = Math.max(0, -u, u - s.len);
        take(Math.hypot(past, Math.max(0, v - half)), Math.hypot(past, v), s.a.z + (s.b.z - s.a.z) * Math.max(0, Math.min(1, u / s.len)));
      }
      for (const p of joints) { const d = Math.hypot(x - p.x, y - p.y); take(Math.max(0, d - half), d, p.z); }
      return { out, z };
    },
    samples(step) {
      const pts: P3[] = [];
      // How much further a stretch goes on the outside of a bend, per unit to its left.
      const mitre = (a: (typeof segs)[number], b: (typeof segs)[number] | undefined) =>
        b && Math.hypot(a.b.x - b.a.x, a.b.y - b.a.y) < 1 ? Math.max(-1, Math.min(1, (a.dx * b.dy - a.dy * b.dx) / Math.max(0.1, 1 + a.dx * b.dx + a.dy * b.dy))) : 0;
      segs.forEach((s, j) => {
        const start = j ? mitre(segs[j - 1], s) : 0, end = mitre(s, segs[j + 1]);
        const along = Math.max(1, Math.ceil(s.len / step)), across = Math.max(1, Math.ceil((half * 2) / step));
        for (let i = 0; i <= along; i++) {
          for (let k = 0; k <= across; k++) {
            const v = -half + (half * 2 * k) / across, from = v * start, t = (from + (s.len - v * end - from) * (i / along)) / s.len;
            pts.push({ x: s.a.x + s.dx * s.len * t - s.dy * v, y: s.a.y + s.dy * s.len * t + s.dx * v, z: s.a.z + (s.b.z - s.a.z) * t });
          }
        }
      });
      return pts;
    },
  };
}

/** Rectangles at one height; a single one can stand at an angle. */
function rectFootprint(what: string, entity: MapEntity | null, rects: TurnRect[], z: number, angle = 0): Footprint {
  const turn = rects.length === 1 ? fineTurn(rects[0], angle) : null;
  return {
    what, entity,
    box: boxOf(rects.flatMap((r) => { const b = turnedBounds(r, turn); return [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 }]; })),
    at(x, y) {
      const [px, py] = turn ? turnPoint(unturn(turn), x, y) : [x, y];
      return { out: Math.min(...rects.map((r) => Math.hypot(Math.max(0, r.x0 - px, px - r.x1), Math.max(0, r.y0 - py, py - r.y1)))), z };
    },
  };
}

const lineOf = (pts: P3[]): [P3, P3][] => pts.slice(1).map((p, i) => [pts[i], p]);

/** How far a road reaches to either side: its carriageway, kerb and pavement. */
const roadHalf = (r: RoadSpec) => r.width / 2 + ((r.kerbs ?? ROAD_STYLES[r.style].kerb) ? 8 : 0) + r.pavement;

/** Where a generated thing (its func_detail) stands, or null for anything else. */
export function footprintOf(e: MapEntity): Footprint | null {
  if (e.classname !== 'func_detail') return null;
  const road = roadOf(e);
  if (road) return road.points.length > 1 ? stripFootprint('road', e, lineOf(roadLine(road)), roadHalf(road)) : null;
  const block = blockOf(e);
  if (block) {
    const [dx, dy] = movedBy(e) ?? [0, 0], r = block.rect;
    return rectFootprint('building', e, [{ x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy }], block.z, block.angle ?? 0);
  }
  const rooms = roomsOf(e);
  if (rooms) {
    const { origin: o, cell } = rooms;
    const rects = rooms.rooms.map(({ cells: c }) => ({ x0: o.x + c.x0 * cell, y0: o.y + c.y0 * cell, x1: o.x + c.x1 * cell, y1: o.y + c.y1 * cell }));
    return rects.length ? rectFootprint('building', e, rects, o.z) : null;
  }
  const poi = poiOf(e);
  if (poi) return rectFootprint('point of interest', e, [poi.spec.rect], poi.spec.z, poi.spec.rotation);
  const stairs = stairsOf(e);
  if (stairs) {
    const half = Math.max(stairs.options.width, ...stairs.flights.map((f) => f.width ?? 0)) / 2 + 16;
    return stairs.flights.length ? stripFootprint('stairs', e, stairs.flights.map((f) => [stairs.nodes[f.from], stairs.nodes[f.to]]), half) : null;
  }
  const fence = fenceOf(e);
  if (fence) return fence.links.length ? stripFootprint('fence', e, fence.links.map((l) => [fence.points[l.from], fence.points[l.to]]), 16) : null;
  return null;
}

/** A convex outline, anticlockwise. */
function hull(pts: Vector3[]): { x: number; y: number }[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: Vector3, a: Vector3, b: Vector3) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Vector3[]) => {
    const out: Vector3[] = [];
    for (const v of list) {
      while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], v) <= 1e-6) out.pop();
      out.push(v);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half(p.reverse())];
}

/** The lowest of some brushes, which the ground goes up or down to: a wall counts, the roof on it doesn't. */
export function brushFootprints(solids: MapSolid[]): Footprint[] {
  const all = solids.filter((s) => !s.isDisplacement)
    .map((s) => buildBrushFaces(s).flatMap((f) => f.verts)).filter((v) => v.length > 2)
    .map((verts) => ({ verts, z: Math.min(...verts.map((v) => v.z)) }));
  const low = Math.min(...all.map((b) => b.z));
  return all.filter((b) => b.z < low + 32).map(({ verts }) => {
    const poly = hull(verts);
    return {
      what: 'brush', entity: null, box: boxOf(poly),
      feet: [...poly, ...poly.map((a, i) => { const b = poly[(i + 1) % poly.length]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; })],
      at(x: number, y: number) {
        let inside = true, out = Infinity;
        poly.forEach((a, i) => {
          const b = poly[(i + 1) % poly.length], dx = b.x - a.x, dy = b.y - a.y;
          if (dx * (y - a.y) - dy * (x - a.x) < 0) inside = false;
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          out = Math.min(out, Math.hypot(x - a.x - dx * t, y - a.y - dy * t));
        });
        return { out: inside ? 0 : out, z: low };
      },
    };
  });
}

/** The ground's points are 64 apart: locking this far around a thing keeps all the ground under it in place. */
const PAD = 64;
/** From there the brush works more and more, up to all it can. */
const FADE = 128;
const REACH = PAD + FADE;

/** Brushes that aren't there in the game, or that nothing stands on: triggers, clips and the like. */
export const isVolume = (s: MapSolid): boolean =>
  /^(trigger_|fow_blocker|func_nav_blocker|func_clip|func_areaportal|func_map_boundary)/.test(s.entity?.classname ?? '') || s.sides.every((x) => /^(TOOLS|EDITOR)[\\/]/i.test(x.material));

/** The lists of the world brushes that generators made. */
const WORLD_LISTS = ['she_building_world', 'she_poi_world', 'she_rooms_world', 'she_stairs_world', 'she_fence_world'];

/** The map's brushes that were made by hand. */
function handMade(editor: Editor): { solid: MapSolid; box: Box3 }[] {
  const { doc } = editor;
  const lists = doc.entities.flatMap((e) => WORLD_LISTS.map((k) => e.get(k)).filter((v): v is string => !!v)).map(idTest);
  const made = new Map<MapEntity, boolean>();
  const generated = (e: MapEntity) => {
    let v = made.get(e);
    if (v === undefined) made.set(e, (v = isGeneratorHandle(e) || e.node.props.some(([k]) => /^she_(road|fence|stairs|rooms|poi|building)/.test(k))));
    return v;
  };
  const out: { solid: MapSolid; box: Box3 }[] = [];
  for (const solid of doc.allSolids()) {
    if (solid.isDisplacement || (solid.entity ? generated(solid.entity) : lists.some((has) => has(Number(solid.node.get('id'))))) || isVolume(solid)) continue;
    const box = editor.world.solidBounds(solid);
    if (box) out.push({ solid, box });
  }
  return out;
}

/**
 * The ground that stays where it is: under roads, buildings, stairs and points of interest, and under brushes standing
 * on it. Fences don't lock it, but follow it. `except`: what doesn't count.
 */
export class GroundLock {
  private editor: Editor;
  private prints: Footprint[];
  private brushes: { solid: MapSolid; box: Box3; print?: Footprint | null }[];
  private known = new Map<string, number>();

  constructor(editor: Editor, except: { entities?: (MapEntity | null)[]; solids?: MapSolid[] } = {}) {
    this.editor = editor;
    this.prints = editor.doc.entities.map(footprintOf).filter((f): f is Footprint => !!f && f.what !== 'fence' && !except.entities?.includes(f.entity));
    this.brushes = handMade(editor).filter((b) => !except.solids?.includes(b.solid));
  }

  /** The things with a footprint within `reach` of a point (or nearly). */
  private near(x: number, y: number, reach: number): Footprint[] {
    const out = this.prints.filter(({ box: b }) => x >= b.x0 - reach && x <= b.x1 + reach && y >= b.y0 - reach && y <= b.y1 + reach);
    for (const b of this.brushes) {
      if (x < b.box.min.x - reach || x > b.box.max.x + reach || y < b.box.min.y - reach || y > b.box.max.y + reach) continue;
      if (b.print === undefined) b.print = this.standing(b.solid, b.box);
      if (b.print) out.push(b.print);
    }
    return out;
  }

  /** A brush's footprint, if it stands on the ground or in it. */
  private standing(solid: MapSolid, box: Box3): Footprint | null {
    const [print] = brushFootprints([solid]);
    const down = new Vector3(0, 0, -1);
    return print?.feet!.some(({ x, y }) => {
      const z = this.editor.world.raycast(new Raycaster(new Vector3(x, y, 1e5), down), { terrain: true })?.point.z;
      return z !== undefined && box.min.z <= z + 8 && box.max.z > z + 1;
    }) ? print : null;
  }

  /** What locks the ground at a point, or null. */
  by(x: number, y: number): Footprint | null {
    return this.near(x, y, 0).find((f) => f.at(x, y).out === 0) ?? null;
  }

  /** How much the ground at a point may move: 0 is locked, 1 is free. */
  free(x: number, y: number): number {
    const k = `${Math.round(x)},${Math.round(y)}`;
    let free = this.known.get(k);
    if (free !== undefined) return free;
    free = 1;
    for (const f of this.near(x, y, REACH)) {
      const t = Math.max(0, Math.min(1, (f.at(x, y).out - PAD) / FADE));
      free = Math.min(free, t * t * (3 - 2 * t));
    }
    this.known.set(k, free);
    return free;
  }
}
