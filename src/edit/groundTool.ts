import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineLoop, LineSegments, Raycaster, Vector2, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapSolid } from '../vmf/map.ts';
import type { Tool, ToolName } from './tools.ts';
import { pickSurface } from './tools.ts';
import {
  GROUND_SETS, WALK_ALL, WALK_MAX, brushRadius, dab, noiseFill, planDistance, rampTerrain, readDisp, setGroundMaterial, slopeAngle, walkLabel,
  type BrushMode, type Disp, type GroundMode,
} from './terrain.ts';
import { terrainPatch } from '../gen/layout.ts';
import { solidBounds } from './brushes.ts';
import { skyFloorUnder } from './skyFloor.ts';
import type { NoiseLayer } from './multiblend.ts';

const RING = 64;
/** The ring's colour, and the ramp's by who can walk it. */
const COLOR = 0xffd060, COLOR_ALL = 0x7fd68a, COLOR_SMALL = 0xf2c230, COLOR_NONE = 0xff5a48;
/** Brushes work this often while the button is held (seconds): often enough to look smooth. */
const TICK = 1 / 40;
/** A single click works as long as holding the button this many seconds. */
const CLICK = 0.12;
/** How many times a second the strength of Smooth and Flatten applies. */
const RATE = 20;
export const RADIUS_MIN = 64, RADIUS_MAX = 1024;

export const isPainting = (m: GroundMode): m is 'paint' | 'erase' => m === 'paint' || m === 'erase';

/** Terrain being changed by a drag: read patch by patch as the brush reaches them, and one undo step in the end. */
class TerrainEdit {
  private editor: Editor;
  private solids: MapSolid[];
  private read = new Map<MapSolid, { disp: Disp | null; end: () => void }>();
  private changed = new Set<Disp>();

  /** With terrain selected, only that changes (so a brush at a yard's edge doesn't reach the field next to it). */
  constructor(editor: Editor) {
    this.editor = editor;
    const shown = (s: MapSolid) => s.isDisplacement && !editor.hidden.has(s);
    const selected = [...editor.selection.solids].filter(shown);
    this.solids = selected.length ? selected : editor.doc.allSolids().filter(shown);
  }

  get empty(): boolean {
    return !this.solids.length;
  }

  /** The patches within `radius` of a point, seen from above. */
  near(p: Vector3, radius: number): Disp[] {
    const out: Disp[] = [];
    for (const s of this.solids) {
      const box = this.editor.world.solidBounds(s);
      if (!box || planDistance(box, p.x, p.y) > radius) continue;
      let r = this.read.get(s);
      if (!r) this.read.set(s, (r = { end: this.editor.history.begin('Ground', [s]), disp: readDisp(s) }));
      if (r.disp) out.push(r.disp);
    }
    return out;
  }

  /** Records patches as changed and redraws them (`editor.changed` follows). */
  touch(disps: Disp[]): void {
    for (const d of disps) {
      this.changed.add(d);
      d.solid.version++;
    }
  }

  finish(label: string): void {
    if (this.changed.size) {
      this.editor.history.group(label, () => {
        for (const d of this.changed) {
          d.solid.reload();
          this.read.get(d.solid)!.end();
        }
      });
    }
    this.editor.changed();
  }
}

interface Stroke {
  edit: TerrainEdit;
  mode: BrushMode;
  /** Where the brush is, where it last worked, and when. */
  at: Vector3;
  last: Vector3;
  time: number;
  /** Seconds of work done. */
  spent: number;
  level: number;
  /** The top of the sky floor below, looked up on the first dig. */
  floor?: number;
}

/**
 * Shapes and paints displacement terrain. Raise, lower, smooth and flatten work for as long as the button is held;
 * Ctrl does the opposite and Shift smooths. A ramp is dragged from one point to another. Paint shows the second
 * texture of the ground set (with a MultiBlend set, the chosen layer), Erase brings back the first (the base);
 * painting with a different ground set switches the touched patches to it. One undo step per drag.
 */
export class GroundTool implements Tool {
  name: ToolName = 'ground';
  private editor: Editor;
  private ring: LineLoop;
  private inner: LineLoop;
  private rampLines: LineSegments;
  private stroke: Stroke | null = null;
  private ramp: { from: Vector3; to: Vector3 } | null = null;
  private active = false;
  mode: GroundMode = 'raise';
  radius = 128;
  /** Paint, Erase, Smooth and Flatten: how strong a dab is, 0..1. */
  strength = 0.35;
  /** Raise and Lower: units a second, at the centre. */
  speed = 96;
  /** How soft the brush's edge is (see `brushFalloff`). */
  edge = 1;
  /** Flatten: the height to go to; null goes to where the stroke starts. */
  flattenTo: number | null = null;
  /** The next click on the ground sets the height to flatten to. */
  picking = false;
  /** Colours for where units can walk, and contour lines, while shaping. */
  showWalk = true;
  showContours = false;
  /** The ground under the cursor. */
  under: { z: number; slope: number } | null = null;
  set: string = GROUND_SETS[0].material;
  /** MultiBlend layer painted (1..3); 0 paints the base back. */
  layer = 1;
  /** Noise fill settings for MultiBlend layers 1..3. */
  noise: NoiseLayer[] = [
    { layer: 1, coverage: 0.3, scale: 768, seed: 11 },
    { layer: 2, coverage: 0.2, scale: 448, seed: 23 },
    { layer: 3, coverage: 0.1, scale: 256, seed: 37 },
  ];

  /** Whether the current set is a MultiBlend (known once its VMT loaded). */
  get multiblend(): boolean {
    return !!this.editor.materials.get(this.set).multiblend;
  }

  private displacements(solids: MapSolid[]): Disp[] {
    return solids.filter((s) => s.isDisplacement && !this.editor.hidden.has(s)).map(readDisp).filter((d): d is Disp => !!d);
  }

  /**
   * Switches the selected terrain to the current MultiBlend set and fills its layers from noise. Nothing changes
   * without a selection (a click must not repaint the whole map). One undo step. Returns the number of patches changed.
   */
  noiseFill(layers: NoiseLayer[], keep = 0): number {
    const ed = this.editor;
    const sel = [...ed.selection.solids].filter((s) => s.isDisplacement);
    const disps = sel.length ? this.displacements(sel) : [];
    if (!disps.length || !this.multiblend) return 0;
    const end = ed.history.begin('Ground: noise blend', disps.map((d) => d.solid));
    for (const d of disps) setGroundMaterial(d, this.set, true);
    noiseFill(disps, layers, keep);
    for (const d of disps) d.solid.reload();
    end();
    ed.changed();
    return disps.length;
  }

  constructor(editor: Editor) {
    this.editor = editor;
    const loop = (opacity: number) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(RING * 3), 3));
      const l = new LineLoop(g, new LineBasicMaterial({ color: COLOR, depthTest: false, transparent: true, opacity }));
      l.renderOrder = 12;
      l.frustumCulled = false;
      l.visible = false;
      editor.scene.add(l);
      return l;
    };
    this.ring = loop(0.9);
    this.inner = loop(0.45);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(8 * 3), 3));
    this.rampLines = new LineSegments(g, new LineBasicMaterial({ color: COLOR_ALL, depthTest: false, transparent: true }));
    this.rampLines.renderOrder = 12;
    this.rampLines.frustumCulled = false;
    this.rampLines.visible = false;
    editor.scene.add(this.rampLines);
    editor.on('frame', () => this.tick());
    editor.on('document', () => { this.stroke = this.ramp = null; this.hideRings(); });
    // Shift + wheel sets the radius (ahead of the camera's zoom). Browsers turn it into a sideways scroll.
    editor.renderer.domElement.addEventListener('wheel', (e) => {
      if (!this.active || !e.shiftKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.setRadius(this.radius * ((e.deltaY || e.deltaX) < 0 ? 1.15 : 1 / 1.15));
    }, { capture: true, passive: false });
  }

  activate(): void {
    this.active = true;
  }
  deactivate(): void {
    this.active = false;
    this.picking = false;
    this.ramp = null;
    if (this.stroke) this.end();
    this.hideRings();
  }

  /** Sets the radius, in steps of 16, and shows it in the panel. */
  setRadius(v: number): void {
    const to = Math.round(v / 16) * 16;
    // At a small radius 15% is less than a step.
    const next = to === this.radius ? this.radius + Math.sign(v - this.radius) * 16 : to;
    this.radius = Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, next));
    this.editor.emit('ground');
  }

  key(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape' || !(this.ramp || this.picking)) return false;
    this.ramp = null;
    this.picking = false;
    this.rampLines.visible = false;
    this.editor.emit('ground');
    return true;
  }

  private hideRings(): void {
    this.ring.visible = this.inner.visible = this.rampLines.visible = false;
    this.under = null;
  }

  /** The terrain at a plan position. */
  private terrainAt(x: number, y: number): { z: number; slope: number } | null {
    const hit = this.editor.world.raycast(new Raycaster(new Vector3(x, y, 1e5), new Vector3(0, 0, -1)), { terrain: true });
    return hit && { z: hit.point.z, slope: slopeAngle(Math.abs(hit.normal.z), Math.hypot(hit.normal.x, hit.normal.y)) };
  }

  /** The ground under the cursor: the terrain there, also when something stands on it. */
  private pick(ndc: Vector2): Vector3 | null {
    const p = pickSurface(this.editor, ndc)?.point.clone() ?? null;
    this.under = p && this.terrainAt(p.x, p.y);
    if (p && this.under) p.z = this.under.z;
    return p;
  }

  private drape(loop: LineLoop, p: Vector3, radius: number): void {
    const pos = loop.geometry.getAttribute('position') as BufferAttribute;
    for (let k = 0; k < RING; k++) {
      const a = (k / RING) * Math.PI * 2;
      const x = p.x + Math.cos(a) * radius, y = p.y + Math.sin(a) * radius;
      pos.setXYZ(k, x, y, (this.terrainAt(x, y)?.z ?? p.z) + 4);
    }
    pos.needsUpdate = true;
    loop.visible = true;
  }

  /** The brush's rim, and inside it where it works at half strength. */
  private showRings(p: Vector3): void {
    this.drape(this.ring, p, this.radius);
    if (this.mode === 'ramp') this.inner.visible = false;
    else this.drape(this.inner, p, this.radius * (1 - this.edge * 0.46));
  }

  private status(): void {
    const u = this.under;
    const where = u ? ` · height ${Math.round(u.z)} · slope ${Math.round(u.slope)}°` : '';
    this.editor.status = `Ground: ${this.mode}, radius ${this.radius}${where}`;
  }

  hoverAt(ndc: Vector2): void {
    const p = this.pick(ndc);
    if (p) this.showRings(p); else this.hideRings();
    this.status();
  }

  /** The mode a drag works in: Ctrl turns it round, Shift smooths. */
  private modeFor(e: PointerEvent): BrushMode {
    const m = this.mode as BrushMode;
    if (isPainting(m)) return e.ctrlKey ? (m === 'paint' ? 'erase' : 'paint') : m;
    if (e.shiftKey) return 'smooth';
    if (!e.ctrlKey) return m;
    return m === 'raise' ? 'lower' : m === 'lower' ? 'raise' : m;
  }

  down(e: PointerEvent, ndc: Vector2): void {
    const p = this.pick(ndc);
    if (!p) return;
    if (this.picking) {
      this.flattenTo = Math.round(p.z);
      this.picking = false;
      this.editor.emit('ground');
      return;
    }
    const edit = new TerrainEdit(this.editor);
    if (edit.empty) {
      this.editor.status = 'No terrain here: turn a floor brush into terrain first (tool options).';
      return;
    }
    if (this.mode === 'ramp') {
      this.ramp = { from: p, to: p };
      return;
    }
    const mode = this.modeFor(e);
    this.stroke = { edit, mode, at: p, last: p, time: performance.now(), spent: 0, level: this.flattenTo ?? p.z };
    if (isPainting(mode)) this.paint(p);
  }

  move(e: PointerEvent, ndc: Vector2): void {
    const p = this.pick(ndc);
    if (!p) return;
    this.showRings(p);
    if (this.ramp) {
      this.ramp.to = p;
      this.showRamp();
      return;
    }
    this.status();
    const s = this.stroke;
    if (!s) return;
    s.at = p;
    if (isPainting(s.mode)) {
      // Dabs about a quarter radius apart keep strokes even at any mouse speed.
      if (Math.hypot(s.last.x - p.x, s.last.y - p.y) >= this.radius * 0.25) this.paint(p);
    } else if (!isPainting(this.mode)) s.mode = this.modeFor(e);
  }

  up(): void {
    if (this.ramp) this.buildRamp();
    if (this.stroke) this.end();
  }

  // ---- Paint and Erase: one dab per stretch of the drag ----

  private paint(p: Vector3): void {
    const s = this.stroke!;
    s.last = p;
    const mb = this.multiblend;
    const disps = s.edit.near(p, this.reach(s, p));
    const changed = dab(disps, p, { mode: s.mode, radius: this.radius, strength: this.strength, edge: this.edge, layer: mb ? this.layer : undefined });
    if (!changed.length) return;
    if (s.mode === 'paint') for (const d of changed) setGroundMaterial(d, this.set, mb);
    s.edit.touch(changed);
    this.editor.changed(true);
  }

  /** How far the brush reaches at `p`: a patch with few vertices widens it. */
  private reach(s: Stroke, p: Vector3): number {
    return brushRadius(s.edit.near(p, 0), p, this.radius);
  }

  // ---- Shaping: works for as long as the button is held ----

  private tick(): void {
    const painting = isPainting(this.mode);
    this.editor.world.setTerrainView({ walk: this.active && !painting && this.showWalk, contours: this.active && this.showContours });
    const s = this.stroke;
    if (!s || isPainting(s.mode)) return;
    const dt = (performance.now() - s.time) / 1000;
    if (dt < TICK) return;
    this.work(s, Math.min(0.1, dt));
    this.under = this.terrainAt(s.at.x, s.at.y);
    if (this.under) this.showRings(new Vector3(s.at.x, s.at.y, this.under.z));
    this.status();
    const u = this.under;
    if (u && s.mode === 'lower') {
      const floor = (s.floor ??= skyFloorUnder(this.editor.doc, s.at.x, s.at.y, s.level) ?? -Infinity);
      if ( u.z <= floor + 2) this.editor.status = `Below the sky floor (${Math.round(floor)}): units can't walk there. The checklist (F4) can lower it.`;
    }
  }

  /** `dt` seconds of shaping, spread along the way the brush came since the last time. */
  private work(s: Stroke, dt: number): void {
    const n = Math.max(1, Math.min(8, Math.ceil(Math.hypot(s.at.x - s.last.x, s.at.y - s.last.y) / (this.radius * 0.25))));
    const strength = 1 - (1 - Math.min(0.99, this.strength)) ** ((dt * RATE) / n);
    let any = false;
    for (let k = 1; k <= n; k++) {
      const p = s.last.clone().lerp(s.at, k / n);
      const changed = dab(s.edit.near(p, this.reach(s, p)), p, { mode: s.mode, radius: this.radius, strength, amount: (this.speed * dt) / n, edge: this.edge, level: s.level });
      s.edit.touch(changed);
      any ||= changed.length > 0;
    }
    s.last = s.at;
    s.time = performance.now();
    s.spent += dt;
    if (any) this.editor.changed(true);
  }

  private end(): void {
    const s = this.stroke!;
    this.stroke = null;
    if (!isPainting(s.mode) && s.spent < CLICK) this.work(s, CLICK - s.spent);
    s.edit.finish(`Ground: ${s.mode}`);
  }

  // ---- Ramp: dragged from one end to the other ----

  private rampSlope(): { run: number; rise: number; deg: number } {
    const { from, to } = this.ramp!;
    const run = Math.hypot(to.x - from.x, to.y - from.y), rise = to.z - from.z;
    return { run, rise, deg: run ? slopeAngle(run, rise) : 0 };
  }

  private showRamp(): void {
    const { from, to } = this.ramp!;
    const { run, rise, deg } = this.rampSlope();
    const side = new Vector3(from.y - to.y, to.x - from.x, 0).normalize().multiplyScalar(this.radius);
    const up = new Vector3(0, 0, 6);
    const a = from.clone().add(up), b = to.clone().add(up);
    const pts = [a, b, a.clone().add(side), b.clone().add(side), a.clone().sub(side), b.clone().sub(side), b.clone().add(side), b.clone().sub(side)];
    const pos = this.rampLines.geometry.getAttribute('position') as BufferAttribute;
    pts.forEach((v, i) => pos.setXYZ(i, v.x, v.y, v.z));
    pos.needsUpdate = true;
    (this.rampLines.material as LineBasicMaterial).color.setHex(deg <= WALK_ALL ? COLOR_ALL : deg <= WALK_MAX ? COLOR_SMALL : COLOR_NONE);
    this.rampLines.visible = true;
    this.editor.status = `Ramp: ${Math.round(run)} long, ${Math.round(Math.abs(rise))} ${rise < 0 ? 'down' : 'up'}, ${Math.round(deg)}° · ${walkLabel(deg)} · Esc cancels`;
  }

  private buildRamp(): void {
    const { from, to } = this.ramp!;
    const { run } = this.rampSlope();
    this.ramp = null;
    this.rampLines.visible = false;
    // A click without a drag.
    if (run < 32) return;
    const edit = new TerrainEdit(this.editor);
    const margin = Math.max(64, this.radius * this.edge);
    const mid = from.clone().lerp(to, 0.5);
    const changed = rampTerrain(edit.near(mid, run / 2 + this.radius + margin), from, to, this.radius, margin);
    edit.touch(changed);
    edit.finish('Ground: ramp');
  }
}

/**
 * Replaces flat floor brushes with displacement terrain covering their top: patches of up to 512 units
 * (9×9 vertices, 64 apart) in the chosen ground set, all showing its first texture (a MultiBlend's base).
 * One undo step.
 */
export function makeTerrain(editor: Editor, solids: MapSolid[], material: string): number {
  const doc = editor.doc;
  const created: MapSolid[] = [];
  const multiblend = !!editor.materials.get(material).multiblend;
  editor.history.group('Make terrain', () => {
    for (const s of solids) {
      const b = solidBounds(s);
      const top = Math.round(b.max.z);
      for (let x = b.min.x; x < b.max.x - 1; x += 512) {
        for (let y = b.min.y; y < b.max.y - 1; y += 512) {
          const w = Math.min(512, b.max.x - x), h = Math.min(512, b.max.y - y);
          const power = Math.min(w, h) >= 256 ? 3 : 2;
          const patch = doc.addSolid(terrainPatch(doc, x, y, w, material, () => top, () => 0, power, top, h));
          const d = multiblend ? readDisp(patch) : null;
          if (d) setGroundMaterial(d, material, true);
          created.push(patch);
        }
      }
    }
    editor.history.remove('Remove floor', solids);
    editor.history.added('Add terrain', created);
  });
  editor.selection.clear();
  editor.changed();
  return created.length;
}
