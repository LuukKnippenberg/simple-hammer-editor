import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineLoop, LineSegments, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapSolid } from '../vmf/map.ts';
import type { Tool, ToolName } from './tools.ts';
import { pickSurface } from './tools.ts';
import {
  GROUND_SETS, WALK_ALL, WALK_MAX, brushRadius, dab, noiseFill, planDistance, rampTerrain, readDisp, setGroundMaterial, slopeAngle, walkLabel,
  heightSnapshot, type BrushMode, type Disp, type GroundMode,
} from './terrain.ts';
import { hillTerrain, levelTarget, levelTerrain, nearestVertex, paintSteep, steepest, type HillShape, type LevelMode } from './landforms.ts';
import { terrainPatch } from '../gen/layout.ts';
import { solidBounds } from './brushes.ts';
import { CLIFF_SETS, allCliffs, fitCliffs, isCliff } from './cliffs.ts';
import { lowerSkyFloor, skyFloorUnder } from './skyFloor.ts';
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
export const HILL_RADIUS_MIN = 96, HILL_RADIUS_MAX = 2048, HILL_HEIGHT_MAX = 768;

export const isPainting = (m: GroundMode): m is 'paint' | 'erase' => m === 'paint' || m === 'erase';

/** Terrain being changed by a drag: read patch by patch as the brush reaches them, and one undo step in the end. */
class TerrainEdit {
  private editor: Editor;
  private solids: MapSolid[];
  private read = new Map<MapSolid, { disp: Disp | null; end: () => void; restore?: () => void }>();
  private changed = new Set<Disp>();

  /** With terrain selected, only that changes (so a brush at a yard's edge doesn't reach the field next to it). */
  constructor(editor: Editor) {
    this.editor = editor;
    const shown = (s: MapSolid) => s.isDisplacement && !isCliff(s) && !editor.hidden.has(s);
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
      if (!r) {
        const disp = readDisp(s);
        this.read.set(s, (r = { end: this.editor.history.begin('Ground', [s]), disp, restore: disp ? heightSnapshot(disp) : undefined }));
      }
      if (r.disp) out.push(r.disp);
    }
    return out;
  }

  /** All the terrain the edit may change. */
  all(): Disp[] {
    return this.near(new Vector3(), Infinity);
  }

  /** Records patches as changed and redraws them (`editor.changed` follows). */
  touch(disps: Disp[]): void {
    for (const d of disps) {
      this.changed.add(d);
      d.solid.version++;
    }
  }

  /** Puts every changed patch back as it was. */
  restore(): void {
    for (const d of this.changed) {
      this.read.get(d.solid)!.restore!();
      d.solid.version++;
    }
    this.changed.clear();
  }

  /**
   * Ends the edit as one undo step. With `fitSky`, ground that went below the sky floor takes the floor along. Rock
   * faces on the changed ground are made again; with `rock`, the cliffs in an area all get them.
   */
  finish(label: string, opts: { fitSky?: boolean; painted?: boolean; rock?: { area: (p: Vector2) => boolean; material: string } } = {}): void {
    if (this.changed.size) {
      this.editor.history.group(label, () => {
        for (const d of this.changed) {
          d.solid.reload();
          this.read.get(d.solid)!.end();
        }
        if (opts.fitSky) lowerSkyFloor(this.editor);
        if (opts.painted) return;
        const boxes = [...this.changed].map((d) => d.bounds);
        fitCliffs(this.editor, opts.rock?.area ?? ((p) => boxes.some((b) => planDistance(b, p.x, p.y) < 64)), opts.rock?.material ?? null);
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
 * Ctrl does the opposite and Shift smooths. A ramp is dragged from one point to another, a hill is dragged out and
 * then pulled up (or down, into a crater), and levels are painted: the ground goes up or down a whole step, with cliffs
 * along the edge, which can get rock faces (cliffs.ts). Paint shows the second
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
  /** The hill being made: dragged out (`size`), then pulled up or down (`height`). Its preview is the ground itself. */
  private hill: { edit: TerrainEdit; centre: Vector3; stage: 'size' | 'height'; dir: number; seed: number; from: { y: number; height: number }; redraw: boolean; steps: number } | null = null;
  private level: { edit: TerrainEdit; mode: LevelMode; target: number; last: Vector3; points: Vector3[] } | null = null;
  private hillCount = 0;
  private active = false;
  mode: GroundMode = 'raise';
  radius = 128;
  /** Paint, Erase, Smooth and Flatten: how strong a dab is, 0..1. */
  strength = 0.35;
  /** Raise and Lower: units a second, at the centre. */
  speed = 96;
  /** How soft the brush's edge is (see `brushFalloff`). */
  edge = 1;
  /** Hill: its shape, size, and height (negative: a crater). */
  hillShape: HillShape = 'round';
  hillRadius = 384;
  hillHeight = 128;
  /** Level: up, down or along, and how high a level is. 128 makes cliffs nobody climbs, that hide what's on top. */
  levelMode: LevelMode = 'up';
  levelStep = 128;
  /** Level: the rock its cliffs get, or null for none. */
  rock: string | null = CLIFF_SETS[0].material;
  /** Hills and levels paint their steep sides with the ground's second texture. */
  dirt = true;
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
    editor.on('document', () => { this.stroke = this.ramp = this.hill = this.level = null; this.hideRings(); });
    // Undo (or any other command) while a hill is being made: the hill goes first.
    window.addEventListener('keydown', (e) => {
      if (!this.hill || !(e.ctrlKey || e.metaKey) || e.key === 'Control' || e.key === 'Meta') return;
      this.cancelHill();
      if (e.key.toLowerCase() !== 'z') return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    // Shift + wheel sets the radius (ahead of the camera's zoom). Browsers turn it into a sideways scroll.
    editor.renderer.domElement.addEventListener('wheel', (e) => {
      if (!this.active || !e.shiftKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.setRadius((this.mode === 'hill' ? this.hillRadius : this.radius) * ((e.deltaY || e.deltaX) < 0 ? 1.15 : 1 / 1.15));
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
    if (this.level) this.endLevel();
    this.cancelHill();
    this.hideRings();
  }

  /** Sets the radius, in steps of 16, and shows it in the panel. */
  setRadius(v: number): void {
    const to = Math.round(v / 16) * 16;
    const hill = this.mode === 'hill';
    const now = hill ? this.hillRadius : this.radius;
    // At a small radius 15% is less than a step.
    const next = to === now ? now + Math.sign(v - now) * 16 : to;
    if (hill) this.hillRadius = Math.max(HILL_RADIUS_MIN, Math.min(HILL_RADIUS_MAX, next));
    else this.radius = Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, next));
    if (this.hill) this.hill.redraw = true;
    this.editor.emit('ground');
  }

  key(e: KeyboardEvent): boolean {
    if (this.hill && (e.key === 'Enter' || e.key === 'Escape')) {
      if (e.key === 'Enter') this.placeHill(); else this.cancelHill();
      return true;
    }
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
    this.drape(this.ring, p, this.mode === 'hill' ? this.hillRadius : this.radius);
    if (this.mode === 'ramp' || this.mode === 'hill' || this.mode === 'level') this.inner.visible = false;
    else this.drape(this.inner, p, this.radius * (1 - this.edge * 0.46));
  }

  private status(): void {
    const u = this.under;
    const where = u ? ` · height ${Math.round(u.z)} · slope ${Math.round(u.slope)}°` : '';
    const what = this.mode === 'hill' ? `${this.hillHeight < 0 ? 'crater' : 'hill'}, ${this.hillRadius * 2} wide` : `${this.mode}, radius ${this.radius}`;
    this.editor.status = `Ground: ${what}${where}`;
  }

  hoverAt(ndc: Vector2): void {
    if (this.hill) {
      this.pullHill(ndc);
      return;
    }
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
    if (this.hill) {
      this.pullHill(ndc);
      this.placeHill();
      return;
    }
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
    if (this.mode === 'hill') {
      this.startHill(edit, p);
      return;
    }
    if (this.mode === 'level') {
      this.startLevel(edit, p, e.ctrlKey);
      return;
    }
    const mode = this.modeFor(e);
    this.stroke = { edit, mode, at: p, last: p, time: performance.now(), spent: 0, level: this.flattenTo ?? p.z };
    if (isPainting(mode)) this.paint(p);
  }

  move(e: PointerEvent, ndc: Vector2): void {
    if (this.hill) {
      this.sizeHill(ndc);
      return;
    }
    if (this.level) {
      const at = this.atLevel(ndc, this.level.last.z);
      if (at) { this.showRings(at); this.paintLevel(at); }
      return;
    }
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

  up(_e?: PointerEvent, ndc?: Vector2): void {
    if (this.ramp) this.buildRamp();
    if (this.hill) this.hillDragged(ndc);
    if (this.level) this.endLevel();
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
    if (this.hill) {
      // Another mode was picked, or an undo changed the ground below the preview.
      if (this.mode !== 'hill' || this.editor.history.position !== this.hill.steps) this.cancelHill();
      else if (this.hill.redraw) this.drawHill();
      return;
    }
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
    s.edit.finish(`Ground: ${s.mode}`, { painted: isPainting(s.mode) });
  }

  // ---- Hills and craters: dragged out to their size, then pulled up or down ----

  private startHill(edit: TerrainEdit, p: Vector3): void {
    const centre = nearestVertex(edit.near(p, 64), p).clone();
    this.hill = {
      edit, centre, stage: 'size', dir: 0, seed: ++this.hillCount * 7919, from: { y: 0, height: 0 }, redraw: true,
      steps: this.editor.history.position,
    };
  }

  /** Where the cursor is on the level of the ground a drag started on: what it makes rises under the cursor. */
  private atLevel(ndc: Vector2, z: number): Vector3 | null {
    const ray = this.editor.raycaster(ndc).ray;
    const t = (z - ray.origin.z) / ray.direction.z;
    return Number.isFinite(t) && t > 0 ? ray.at(t, new Vector3()) : null;
  }

  private sizeHill(ndc: Vector2): void {
    const h = this.hill!;
    if (h.stage !== 'size') return;
    const p = this.atLevel(ndc, h.centre.z);
    const r = p ? Math.hypot(p.x - h.centre.x, p.y - h.centre.y) : 0;
    // A shaky click isn't a drag.
    if (!p || r < HILL_RADIUS_MIN * 0.5) return;
    h.from.y = NaN;
    h.dir = Math.atan2(p.y - h.centre.y, p.x - h.centre.x);
    this.hillRadius = Math.max(HILL_RADIUS_MIN, Math.min(HILL_RADIUS_MAX, Math.round(r / 16) * 16));
    h.redraw = true;
  }

  /** The button came up: a click places the hill as it is, after a drag its height is next. */
  private hillDragged(ndc?: Vector2): void {
    const h = this.hill!;
    if (h.stage !== 'size') return;
    if (!Number.isNaN(h.from.y) || !ndc) {
      this.placeHill();
      return;
    }
    h.stage = 'height';
    h.from = { y: ndc.y, height: this.hillHeight };
    this.editor.emit('ground');
  }

  private pullHill(ndc: Vector2): void {
    const h = this.hill!;
    if (h.stage !== 'height') return;
    const cam = this.editor.activeCamera;
    // World units per unit of the view's height, at the hill.
    const full = cam instanceof PerspectiveCamera
      ? cam.position.distanceTo(h.centre) * Math.tan((cam.fov * Math.PI) / 360) : (cam.top - cam.bottom) / 2 / cam.zoom;
    // From far away (the whole map in the top view) a small move would be a mountain.
    const scale = Math.min(full, HILL_HEIGHT_MAX);
    const to = Math.round((h.from.height + (ndc.y - h.from.y) * scale) / 8) * 8;
    this.hillHeight = Math.max(-HILL_HEIGHT_MAX, Math.min(HILL_HEIGHT_MAX, to));
    h.redraw = true;
  }

  private drawHill(h = this.hill!): void {
    h.redraw = false;
    h.edit.restore();
    const disps = h.edit.near(h.centre, this.hillRadius);
    h.edit.touch(hillTerrain(disps, h.centre, { shape: this.hillShape, radius: this.hillRadius, height: this.hillHeight, dir: h.dir, seed: h.seed }));
    this.editor.changed(true);
    this.drape(this.ring, h.centre, this.hillRadius);
    this.editor.emit('ground');
    const deg = steepest(disps, h.centre, this.hillRadius);
    const size = this.hillHeight < 0 ? `${-this.hillHeight} deep` : `${this.hillHeight} high`;
    this.editor.status = `${this.hillHeight < 0 ? 'Crater' : 'Hill'}: ${this.hillRadius * 2} wide, ${size}, steepest ${Math.round(deg)}° · ${walkLabel(deg)}${h.stage === 'height' ? ' · click to place' : ''}${this.hill ? ' · Esc cancels' : ''}`;
  }

  private placeHill(): void {
    const h = this.hill!;
    this.hill = null;
    h.stage = 'size';
    this.drawHill(h);
    const reach = this.hillRadius + 64;
    if (this.dirt) h.edit.touch(paintSteep(h.edit.near(h.centre, reach), this.layer, (p) => Math.hypot(p.x - h.centre.x, p.y - h.centre.y) < reach));
    h.edit.finish(this.hillHeight < 0 ? 'Ground: crater' : 'Ground: hill', { fitSky: true });
    this.editor.emit('ground');
  }

  private cancelHill(): void {
    const h = this.hill;
    if (!h) return;
    this.hill = null;
    h.edit.restore();
    this.editor.changed(true);
    this.editor.status = '';
    this.editor.emit('ground');
  }

  // ---- Height levels: painted, with a cliff along their edge ----

  private startLevel(edit: TerrainEdit, p: Vector3, ctrl: boolean): void {
    const m = this.levelMode;
    const mode = ctrl && m !== 'same' ? (m === 'up' ? 'down' : 'up') : m;
    this.level = { edit, mode, target: levelTarget(edit.near(p, 64), p, this.levelStep, mode), last: p, points: [] };
    this.paintLevel(p);
  }

  private paintLevel(p: Vector3): void {
    const s = this.level!;
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - s.last.x, p.y - s.last.y) / 32));
    let any = false;
    for (let k = 1; k <= n; k++) {
      const at = s.last.clone().lerp(p, k / n);
      const disps = s.edit.near(at, this.radius);
      const changed = levelTerrain(disps, at, this.radius, s.target, s.mode);
      s.edit.touch(changed);
      s.points.push(at);
      any ||= changed.length > 0;
    }
    s.last = p;
    if (any) this.editor.changed(true);
    this.editor.status = `Level at ${Math.round(s.target)}`;
  }

  private endLevel(): void {
    const s = this.level!;
    this.level = null;
    if (this.dirt) {
      const reach = this.radius + 96;
      const disps = new Set(s.points.flatMap((p) => s.edit.near(p, reach)));
      // Rock has grass along its top: only its foot gets dirt.
      const foot = (z: number) => !this.rock || (s.mode === 'up' ? z < s.target - 1 : z < s.target + 1);
      s.edit.touch(paintSteep([...disps], this.layer, (v) => foot(v.z) && s.points.some((p) => Math.hypot(p.x - v.x, p.y - v.y) < reach)));
    }
    const near = this.radius + 72;
    const rock = this.rock ? { material: this.rock, area: (v: Vector2) => s.points.some((p) => Math.hypot(p.x - v.x, p.y - v.y) < near) } : undefined;
    s.edit.finish(`Ground: level ${s.mode}`, { fitSky: true, rock });
  }

  /** Paints the steep slopes of the selected terrain, or all of it, with the second texture. Returns how many patches changed. */
  paintSteepSlopes(): number {
    const edit = new TerrainEdit(this.editor);
    const changed = paintSteep(edit.all(), this.layer);
    edit.touch(changed);
    if (changed.length) edit.finish('Ground: paint steep slopes', { painted: true });
    return changed.length;
  }

  /** Gives every cliff on the map the rock picked, or takes all of it away. Returns how many walls there are. */
  rockEverywhere(): number {
    return allCliffs(this.editor, this.rock);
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
