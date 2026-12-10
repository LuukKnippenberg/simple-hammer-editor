import { Raycaster, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapEntity } from '../vmf/map.ts';
import { isSettingsEntity } from '../lw/mapSettings.ts';
import { CINE_KEY } from '../lw/cinematics.ts';
import { BUILDING_HANDLE, FENCE_HANDLE, POI_HANDLE, ROOMS_HANDLE, STAIRS_HANDLE } from '../gen/handle.ts';
import { fenceOf } from '../gen/fenceStore.ts';
import { isCliff } from './cliffs.ts';
import { isVolume } from './footprints.ts';
import { vertexPos, type Disp } from './terrain.ts';

/** What stands on the ground (props, flags, start points, ...) and moves up and down with it. */

/** A thing that could stand on the ground: where it touches it, and its height there. */
export interface Standing { entity: MapEntity; x: number; y: number; z: number }

/** Never on the ground: cameras and their paths, logic, the sky, and cables (a powerline's go with its poles). */
const NOT = /^(path_|point_viewcontrol|point_devshot_camera|point_camera|sky_camera|logic_|math_|multi_manager|move_rope|keyframe_rope|env_sun|env_fog|env_tonemap|env_wind|light_environment|shadow_control|color_correction|water_lod)/;
/** What a generator made stays with it. */
const MADE = [BUILDING_HANDLE, FENCE_HANDLE, POI_HANDLE, ROOMS_HANDLE, STAIRS_HANDLE].map((k) => k.idKey).concat(CINE_KEY);
const LINE_PART = /^(.*?)_(pole|w\d+_\d+|f\d+[ab]_(\d+|mount))$/;
/** A powerline's cables this near a pole are on it. */
const POLE_REACH = 96;

/** Everything in the map that could stand on the ground. */
export function standing(entities: MapEntity[]): Standing[] {
  const out: Standing[] = [];
  const poles = new Map<string, Standing[]>(), cables: [string, MapEntity, Vector3][] = [];
  for (const entity of entities) {
    const o = entity.origin;
    if (!o || entity.solids.length || isSettingsEntity(entity) || MADE.some((k) => entity.get(k) !== undefined)) continue;
    const line = LINE_PART.exec(entity.get('targetname') ?? '');
    if (line && line[2] !== 'pole') { cables.push([line[1], entity, o]); continue; }
    if (NOT.test(entity.classname)) continue;
    const s = { entity, x: o.x, y: o.y, z: o.z };
    out.push(s);
    if (line) poles.set(line[1], [...(poles.get(line[1]) ?? []), s]);
  }
  for (const [line, entity, o] of cables) {
    const pole = poles.get(line)?.find((p) => Math.hypot(p.x - o.x, p.y - o.y) < POLE_REACH);
    if (pole) out.push({ entity, x: pole.x, y: pole.y, z: pole.z });
  }
  return out;
}

/** A point on a patch, as a share of the three vertices round it. */
export interface GroundPoint { i: [number, number, number]; w: [number, number, number] }

/** Where a patch has ground at a point seen from above, or null. */
export function groundPoint(d: Disp, x: number, y: number): GroundPoint | null {
  const b = d.bounds;
  if (x < b.min.x - 0.1 || x > b.max.x + 0.1 || y < b.min.y - 0.1 || y > b.max.y + 0.1) return null;
  const n = d.size;
  const px = (i: number) => d.base[i].x + d.normals[i * 3] * d.dists[i], py = (i: number) => d.base[i].y + d.normals[i * 3 + 1] * d.dists[i];
  for (let r = 0; r + 1 < n; r++) {
    for (let c = 0; c + 1 < n; c++) {
      const p = r * n + c, q = p + 1, s = p + n, t = s + 1;
      // The same triangles as the ground is drawn with (displacement.ts).
      const tris: [number, number, number][] = (r + c) % 2 === 0 ? [[p, s, t], [p, t, q]] : [[p, s, q], [q, s, t]];
      for (const i of tris) {
        const ax = px(i[0]), ay = py(i[0]), bx = px(i[1]) - ax, by = py(i[1]) - ay, cx = px(i[2]) - ax, cy = py(i[2]) - ay;
        const area = bx * cy - by * cx;
        if (Math.abs(area) < 1e-6) continue;
        const v = ((x - ax) * cy - (y - ay) * cx) / area, w = (bx * (y - ay) - by * (x - ax)) / area;
        if (v >= -1e-3 && w >= -1e-3 && v + w <= 1 + 1e-3) return { i, w: [1 - v - w, v, w] };
      }
    }
  }
  return null;
}

export const groundHeight = (d: Disp, g: GroundPoint): number => g.i.reduce((z, i, k) => z + vertexPos(d, i).z * g.w[k], 0);

/** How far above and below the ground a thing still counts as standing on it (a lamp's light, a sunken rock). */
const ABOVE = 256, BELOW = 128;

/** Whether something at height `z` goes with the ground at `ground` under it, instead of with a brush in between. */
export function onGround(editor: Editor, x: number, y: number, z: number, ground: number): boolean {
  if (z > ground + ABOVE || z < ground - BELOW) return false;
  const top = Math.max(z, ground) + 16;
  const ray = new Raycaster(new Vector3(x, y, top), new Vector3(0, 0, -1), 0, top - ground - 1);
  return !editor.world.raycast(ray, { skip: (s) => isCliff(s) || isVolume(s) });
}

/** A point along a fence: one of its own points, or (`point` -1) one in between. */
export interface FencePost { fence: MapEntity; point: number; x: number; y: number; z: number }

/** Points all along the map's fences. */
export function fencePosts(entities: MapEntity[]): FencePost[] {
  const out: FencePost[] = [];
  for (const fence of entities) {
    const spec = fenceOf(fence);
    if (!spec) continue;
    spec.points.forEach((p, point) => out.push({ fence, point, x: p.x, y: p.y, z: p.z }));
    for (const l of spec.links) {
      const a = spec.points[l.from], b = spec.points[l.to], n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 64);
      for (let k = 1; k < n; k++) out.push({ fence, point: -1, x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    }
  }
  return out;
}
