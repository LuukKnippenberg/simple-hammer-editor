import { Vector3, type Box3, type Vector2 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapEntity, MapSolid } from '../vmf/map.ts';
import { heightSnapshot, lift, planDistance, readDisp, vertexPos, writeHeights, type Disp } from './terrain.ts';
import { fitCliffs, isCliff } from './cliffs.ts';
import { lowerSkyFloor } from './skyFloor.ts';
import { moveOverlayBasis } from './decals.ts';
import { GroundLock } from './footprints.ts';
import { fencePosts, groundHeight, groundPoint, onGround, standing, type FencePost, type GroundPoint, type Standing } from './standing.ts';
import { applyFence } from '../gen/fenceAction.ts';
import { fenceOf } from '../gen/fenceStore.ts';
import { encodePowerline, powerlineOf } from '../gen/powerlines.ts';

/** Something standing on a patch: where on it, and how high the ground and the thing were before. */
interface Rider { entity: MapEntity; at: GroundPoint; ground: number; z: number; keys: [string, string | undefined][]; moved: number }
/** A point of a fence on a patch, and how high the ground was before. */
interface Post extends FencePost { at: GroundPoint; ground: number }

interface Patch {
  disp: Disp | null;
  end: () => void;
  restore: () => void;
  /** How much each vertex may move, or null when all of them are free. */
  free: Float32Array | null;
  riders: Rider[];
  posts: Post[];
}

export interface EditOptions {
  /** Only the texture changes: nothing is locked and nothing moves. */
  paint?: boolean;
  /** The ground that stays where it is. */
  lock?: GroundLock | null;
  /** Fit ground: the fences the ground is fitted to, which keep their points. */
  fits?: (MapEntity | null)[];
}

/**
 * Terrain being changed (by a drag, or a button): read patch by patch as the change reaches them, and one undo step in
 * the end. What stands on the ground moves with it, and the ground under roads and buildings stays.
 */
export class TerrainEdit {
  private editor: Editor;
  private solids: MapSolid[];
  private o: EditOptions;
  private read = new Map<MapSolid, Patch>();
  private changed = new Set<Disp>();
  private things: Standing[] | null = null;
  private posts: FencePost[] = [];
  private claimed = new Set<Standing | FencePost>();

  /** With terrain selected, only that changes (so a brush at a yard's edge doesn't reach the field next to it). */
  constructor(editor: Editor, o: EditOptions = {}) {
    this.editor = editor;
    this.o = o;
    const shown = (s: MapSolid) => s.isDisplacement && !isCliff(s) && !editor.hidden.has(s);
    const selected = [...editor.selection.solids].filter(shown);
    this.solids = selected.length ? selected : editor.doc.allSolids().filter(shown);
  }

  get empty(): boolean {
    return !this.solids.length;
  }

  private patches(wanted: (box: Box3) => boolean): Disp[] {
    const out: Disp[] = [];
    for (const s of this.solids) {
      const box = this.editor.world.solidBounds(s);
      if (!box || !wanted(box)) continue;
      let p = this.read.get(s);
      if (!p) this.read.set(s, (p = this.open(s)));
      if (p.disp) out.push(p.disp);
    }
    return out;
  }

  /** The patches within `radius` of a point, seen from above. */
  near(p: Vector3, radius: number): Disp[] {
    return this.patches((b) => planDistance(b, p.x, p.y) <= radius);
  }

  /** The patches in a rectangle. */
  within(r: { x0: number; y0: number; x1: number; y1: number }): Disp[] {
    return this.patches((b) => b.max.x >= r.x0 && b.min.x <= r.x1 && b.max.y >= r.y0 && b.min.y <= r.y1);
  }

  /** All the terrain the edit may change. */
  all(): Disp[] {
    return this.near(new Vector3(), Infinity);
  }

  private open(s: MapSolid): Patch {
    const disp = readDisp(s);
    const riders: Rider[] = [], posts: Post[] = [];
    let free: Float32Array | null = null;
    if (disp?.floor && !this.o.paint) {
      if (!this.things) {
        this.things = standing(this.editor.doc.entities);
        this.posts = fencePosts(this.editor.doc.entities);
      }
      for (const t of this.things) {
        const at = this.claimed.has(t) ? null : groundPoint(disp, t.x, t.y);
        const ground = at ? groundHeight(disp, at) : 0;
        if (!at || !onGround(this.editor, t.x, t.y, t.z, ground)) continue;
        this.claimed.add(t);
        const keys = ['origin', 'BasisOrigin'].map((k): [string, string | undefined] => [k, t.entity.get(k)]);
        riders.push({ entity: t.entity, at, ground, z: t.entity.origin!.z, keys, moved: 0 });
      }
      for (const t of this.posts) {
        const at = this.claimed.has(t) ? null : groundPoint(disp, t.x, t.y);
        if (!at) continue;
        this.claimed.add(t);
        posts.push({ ...t, at, ground: groundHeight(disp, at) });
      }
      if (this.o.lock) {
        // Asked in whole units, so two patches get the same answer where they meet.
        const share = Float32Array.from({ length: disp.size * disp.size }, (_, i) => { const p = vertexPos(disp, i); return this.o.lock!.free(Math.round(p.x), Math.round(p.y)); });
        if (share.some((v) => v < 1)) free = share;
      }
    }
    return { disp, riders, posts, free, end: this.editor.history.begin('Ground', [s], riders.map((r) => r.entity)), restore: disp ? heightSnapshot(disp) : () => {} };
  }

  /**
   * Runs a change of heights, keeping locked ground where it is, and records it like `touch`. `hard`: the ground is
   * either free or locked, without a slope in between (the edges of height levels are cliffs). Returns what `work` does.
   */
  shape(disps: Disp[], work: () => Disp[], hard = false): Disp[] {
    const before = new Map<Disp, number[]>();
    for (const d of disps) if (this.read.get(d.solid)?.free) before.set(d, Array.from({ length: d.size * d.size }, (_, i) => vertexPos(d, i).z));
    const changed = work();
    for (const d of changed) {
      const was = before.get(d);
      if (!was) continue;
      const free = this.read.get(d.solid)!.free!;
      was.forEach((z, i) => {
        const f = hard ? (free[i] < 0.5 ? 0 : 1) : free[i];
        const dz = f < 1 ? vertexPos(d, i).z - z : 0;
        if (dz) lift(d, i, -dz * (1 - f));
      });
      writeHeights(d);
    }
    this.touch(changed);
    return changed;
  }

  /** Records patches as changed and redraws them (`editor.changed` follows), with what stands on them. */
  touch(disps: Disp[]): void {
    for (const d of disps) {
      this.changed.add(d);
      d.solid.version++;
      this.carry(d);
    }
  }

  /** Moves what stands on a patch along with it. */
  private carry(d: Disp): void {
    for (const r of this.read.get(d.solid)!.riders) {
      const dz = Math.round((groundHeight(d, r.at) - r.ground) * 100) / 100;
      if (dz === r.moved) continue;
      r.moved = dz;
      for (const [k, v] of r.keys) if (v !== undefined) r.entity.set(k, v);
      if (!dz) continue;
      const o = r.entity.origin!;
      r.entity.origin = new Vector3(o.x, o.y, r.z + dz);
      moveOverlayBasis(r.entity, new Vector3(0, 0, dz));
    }
  }

  /** Puts every changed patch back as it was. */
  restore(): void {
    for (const d of this.changed) {
      this.read.get(d.solid)!.restore();
      d.solid.version++;
      this.carry(d);
    }
    this.changed.clear();
  }

  /**
   * Ends the edit as one undo step. With `fitSky`, ground that went below the sky floor takes the floor along. Rock
   * faces on the changed ground are made again; with `rock`, the cliffs in an area all get them.
   */
  finish(label: string, opts: { fitSky?: boolean; rock?: { area: (p: Vector2) => boolean; material: string } } = {}): void {
    if (this.changed.size) {
      this.editor.history.group(label, () => {
        for (const d of this.changed) {
          d.solid.reload();
          this.read.get(d.solid)!.end();
        }
        if (opts.fitSky) lowerSkyFloor(this.editor);
        if (this.o.paint) return;
        this.moveRoutes();
        this.moveFences();
        const boxes = [...this.changed].map((d) => d.bounds);
        fitCliffs(this.editor, opts.rock?.area ?? ((p) => boxes.some((b) => planDistance(b, p.x, p.y) < 64)), opts.rock?.material ?? null);
      });
    }
    this.editor.changed();
  }

  /** Powerlines remember how high their points are: as high as the poles there now. */
  private moveRoutes(): void {
    const done = new Set<MapEntity>();
    for (const d of this.changed) {
      for (const r of this.read.get(d.solid)!.riders) {
        const line = r.moved && r.entity.get('targetname')?.endsWith('_pole') ? powerlineOf(this.editor.doc.entities, r.entity) : null;
        if (!line || done.has(line.first)) continue;
        done.add(line.first);
        const poles = line.members.filter((e) => e.get('targetname')!.endsWith('_pole')).map((e) => e.origin!);
        for (const p of line.spec.points) {
          // A tee has a second pole, sunk into the ground.
          const zs = poles.filter((o) => Math.hypot(o.x - p.x, o.y - p.y) < 2).map((o) => o.z);
          if (zs.length) p.z = Math.max(...zs);
        }
        const end = this.editor.history.begin('Powerline', [], [line.first]);
        line.first.set('she_powerline', encodePowerline(line.spec));
        end();
      }
    }
  }

  /** Fences are built again on the ground as it is now. */
  private moveFences(): void {
    const fences = new Map<MapEntity, Map<number, number>>();
    for (const d of this.changed) {
      for (const p of this.read.get(d.solid)!.posts) {
        const dz = groundHeight(d, p.at) - p.ground;
        if (Math.abs(dz) < 0.5) continue;
        if (!fences.has(p.fence)) fences.set(p.fence, new Map());
        if (p.point >= 0 && Math.abs(p.z - p.ground) <= 32 && !this.o.fits?.includes(p.fence)) fences.get(p.fence)!.set(p.point, dz);
      }
    }
    if (!fences.size) return;
    // What stands between their points looks for the ground under it.
    this.editor.changed(true);
    for (const [fence, rise] of fences) {
      const spec = fenceOf(fence)!;
      applyFence(this.editor, { ...spec, points: spec.points.map((p, i) => ({ ...p, z: Math.round(p.z + (rise.get(i) ?? 0)) })) }, 'Fence', fence);
    }
  }
}
