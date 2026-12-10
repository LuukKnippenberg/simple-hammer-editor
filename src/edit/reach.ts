import { Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapEntity } from '../vmf/map.ts';
import { solidBounds } from './brushes.ts';
import { WALK_ALL, WALK_MAX } from './terrain.ts';

/**
 * An estimate of where units can walk, without compiling: the ground is sampled on a grid, and neighbouring samples
 * join when the way between them isn't too steep. It knows terrain and brushes, not models, doors or NPC clip, so it
 * finds cliffs and pits without a way up rather than every blocked passage.
 */

export const REACH_CELL = 64;
/** A sample counts as walkable a little over the limit, so a slope right at it doesn't flicker. */
const ALL = Math.cos(((WALK_ALL + 0.5) * Math.PI) / 180), MAX = Math.cos(((WALK_MAX + 0.5) * Math.PI) / 180);
const CLIMB_ALL = REACH_CELL * Math.tan(((WALK_ALL + 0.5) * Math.PI) / 180), CLIMB_MAX = REACH_CELL * Math.tan(((WALK_MAX + 0.5) * Math.PI) / 180);
/** Headroom a unit needs. */
const HEADROOM = 72;

/** What a vertical line through the map meets: faces looking up (with the z of their normal) and faces looking down. */
export interface Column { ups: { z: number; nz: number }[]; downs: number[] }
interface Floor { z: number; nz: number }

/** The floors units can stand on in a column: not inside a brush, and with room to stand. */
export function floorsOf(c: Column): Floor[] {
  return c.ups.filter((f) => {
    if (f.nz < MAX) return false;
    const up = Math.min(Infinity, ...c.ups.filter((o) => o.z > f.z + 0.5).map((o) => o.z));
    const down = Math.min(Infinity, ...c.downs.filter((z) => z > f.z - 0.5));
    // The top of a brush before its underside: the floor lies inside that brush.
    return up >= down ? down - f.z >= HEADROOM : false;
  });
}

/** A grid of columns, filled one by one, and the ways between them. */
export class WalkGrid {
  readonly nx: number;
  readonly ny: number;
  readonly cells: Floor[][] = [];
  readonly x0: number;
  readonly y0: number;

  constructor(min: { x: number; y: number }, max: { x: number; y: number }) {
    this.x0 = min.x;
    this.y0 = min.y;
    this.nx = Math.max(1, Math.ceil((max.x - min.x) / REACH_CELL));
    this.ny = Math.max(1, Math.ceil((max.y - min.y) / REACH_CELL));
  }

  get size(): number {
    return this.nx * this.ny;
  }

  get done(): boolean {
    return this.cells.length >= this.size;
  }

  /** The middle of the next column to fill. */
  next(): { x: number; y: number } {
    const i = this.cells.length;
    return { x: this.x0 + ((i % this.nx) + 0.5) * REACH_CELL, y: this.y0 + (Math.floor(i / this.nx) + 0.5) * REACH_CELL };
  }

  /** The floor something at a point stands on: the one nearest to its height there, or around it when there is none. */
  private at(p: Vector3): [number, number][] {
    const cx = Math.floor((p.x - this.x0) / REACH_CELL), cy = Math.floor((p.y - this.y0) / REACH_CELL);
    for (const r of [0, 1]) {
      const out: { cell: number; floor: number; off: number }[] = [];
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= this.nx || y >= this.ny) continue;
        const cell = y * this.nx + x;
        this.cells[cell]?.forEach((f, floor) => out.push({ cell, floor, off: Math.abs(f.z - p.z) }));
      }
      const best = Math.min(...out.map((o) => o.off));
      if (out.length) return out.filter((o) => o.off <= best + (r ? 48 : 1)).map((o) => [o.cell, o.floor]);
    }
    return [];
  }

  /** Floods from a point, and returns a test for what it reached. `everyone`: only over slopes that all units manage. */
  from(start: Vector3, everyone = false): (p: Vector3) => boolean {
    const steep = everyone ? ALL : MAX, climb = everyone ? CLIMB_ALL : CLIMB_MAX;
    const seen = new Set<number>();
    const key = (cell: number, floor: number) => cell * 16 + Math.min(15, floor);
    const todo: [number, number][] = [];
    const visit = (cell: number, floor: number) => {
      const k = key(cell, floor);
      if (seen.has(k)) return;
      seen.add(k);
      todo.push([cell, floor]);
    };
    for (const [c, f] of this.at(start)) visit(c, f);
    while (todo.length) {
      const [cell, floor] = todo.pop()!;
      const here = this.cells[cell][floor];
      const x = cell % this.nx;
      for (const [to, ok] of [[cell - 1, x > 0], [cell + 1, x < this.nx - 1], [cell - this.nx, true], [cell + this.nx, true]] as const) {
        if (!ok) continue;
        this.cells[to]?.forEach((f, i) => { if (f.nz >= steep && Math.abs(f.z - here.z) <= climb) visit(to, i); });
      }
    }
    return (p) => this.at(p).some(([c, f]) => seen.has(key(c, f)));
  }
}

/** What players must be able to get to, with how the checklist calls it. */
const TARGETS: Record<string, string> = {
  info_start_wars: 'player start', control_point: 'requisition point', scrap_marker_small: 'scrap pile', scrap_marker: 'scrap pile',
  overrun_wave_spawnpoint: 'wave spawn',
};

export interface ReachResult {
  total: number;
  /** What no unit can walk to from the first start, and what only small units can. */
  blocked: MapEntity[];
  smallOnly: MapEntity[];
}

export const targetName = (e: MapEntity): string => TARGETS[e.classname] ?? e.classname;

/** Edits settle this long, and then each frame spends this long on it. */
const SETTLE_MS = 1000, SLICE_MS = 4;

/** Keeps the estimate of one map up to date in the background, a slice per frame. */
class ReachWatch {
  result: ReachResult | null = null;
  private editor: Editor;
  private grid: WalkGrid | null = null;
  /** What the grid and the result belong to. */
  private world = -1;
  private content = -1;
  private changedAt = 0;
  private seen = -1;

  constructor(editor: Editor) {
    this.editor = editor;
    editor.on('document', () => { this.result = this.grid = null; this.content = this.world = -1; });
    editor.on('frame', () => this.step());
  }

  private step(): void {
    const ed = this.editor;
    const now = performance.now();
    if (ed.contentRev !== this.seen) { this.seen = ed.contentRev; this.changedAt = now; }
    if (ed.contentRev === this.content || now - this.changedAt < SETTLE_MS) return;
    if (!this.grid || this.world !== ed.world.revision) {
      const area = playArea(ed);
      if (!area) { this.content = ed.contentRev; return; }
      this.grid = new WalkGrid(area.min, area.max);
      this.world = ed.world.revision;
    }
    while (!this.grid.done) {
      const { x, y } = this.grid.next();
      this.grid.cells.push(floorsOf(ed.world.column(x, y)));
      if (performance.now() - now > SLICE_MS) return;
    }
    this.content = ed.contentRev;
    this.result = reachOf(ed, this.grid);
    ed.emit('checklist');
  }
}

/** The area units can be in: inside the map boundary, or around everything without one. */
function playArea(editor: Editor): { min: Vector3; max: Vector3 } | null {
  if (!editor.doc.entities.some((e) => e.classname === 'info_start_wars')) return null;
  const boundary = editor.doc.entities.find((e) => e.classname === 'func_map_boundary' && e.solids.length > 0);
  const box = boundary ? boundary.solids.map(solidBounds).reduce((a, b) => a.union(b)) : editor.world.bounds();
  return box.isEmpty() ? null : box;
}

export function reachOf(editor: Editor, grid: WalkGrid): ReachResult | null {
  const targets = editor.doc.entities.filter((e) => TARGETS[e.classname] && e.origin);
  const start = targets.find((e) => e.classname === 'info_start_wars');
  if (!start || targets.length < 2) return null;
  const others = targets.filter((e) => e !== start);
  const anyone = grid.from(start.origin!), everyone = grid.from(start.origin!, true);
  const blocked = others.filter((e) => !anyone(e.origin!));
  return { total: others.length, blocked, smallOnly: others.filter((e) => !blocked.includes(e) && !everyone(e.origin!)) };
}

const watches = new WeakMap<Editor, ReachWatch>();

/** The latest estimate for the open map; null while there is none. Emits `checklist` when a new one is ready. */
export function reach(editor: Editor): ReachResult | null {
  // Without a 3D world (in tests) there is nothing to sample.
  if (!editor.world.column) return null;
  let w = watches.get(editor);
  if (!w) watches.set(editor, (w = new ReachWatch(editor)));
  return w.result;
}

let shown = -1;

/** Selects what can't be reached and shows it, one after the other. */
export function showBlocked(editor: Editor, list: MapEntity[]): void {
  const e = list[(shown = (shown + 1) % list.length)];
  editor.selection.set([], [e]);
  const at = e.origin!;
  editor.setView(new Vector3(at.x, at.y - 900, at.z + 900), at);
}
