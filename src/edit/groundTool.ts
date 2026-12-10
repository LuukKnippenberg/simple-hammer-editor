import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineLoop, LineSegments, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import type { Editor } from '../editor.ts';
import type { MapSolid } from '../vmf/map.ts';
import type { Tool, ToolName } from './tools.ts';
import { pickSurface } from './tools.ts';
import {
  GROUND_SETS, WALK_ALL, WALK_MAX, brushRadius, dab, noiseFill, rampTerrain, readDisp, setGroundMaterial, slopeAngle, walkLabel,
  type BrushMode, type Disp, type GroundMode,
} from './terrain.ts';
import { hillTerrain, levelTarget, levelTerrain, nearestVertex, paintSteep, steepest, type HillPlace, type HillShape, type LevelMode } from './landforms.ts';
import { TerrainEdit } from './terrainEdit.ts';
import { GroundLock } from './footprints.ts';
import { Mirror, mapMiddle, type MirrorMode } from './mirror.ts';
import { terrainPatch } from '../gen/layout.ts';
import { solidBounds } from './brushes.ts';
import { CLIFF_SETS, allCliffs } from './cliffs.ts';
import { skyFloorUnder } from './skyFloor.ts';
import type { NoiseLayer } from './multiblend.ts';

const RING = 64;
/** The ring's colour, and the ramp's by who can walk it. */
const COLOR = 0xffd060, COLOR_ALL = 0x7fd68a, COLOR_SMALL = 0xf2c230, COLOR_NONE = 0xff5a48;
/** What Mirror does on the other side. */
const COLOR_COPY = 0x6fc3ff;
/** Brushes work this often while the button is held (seconds): often enough to look smooth. */
const TICK = 1 / 40;
/** A single click works as long as holding the button this many seconds. */
const CLICK = 0.12;
/** How many times a second the strength of Smooth and Flatten applies. */
const RATE = 20;
export const RADIUS_MIN = 64, RADIUS_MAX = 1024;
export const HILL_RADIUS_MIN = 96, HILL_RADIUS_MAX = 2048, HILL_HEIGHT_MAX = 768;

export const isPainting = (m: GroundMode): m is 'paint' | 'erase' => m === 'paint' || m === 'erase';

interface Stroke {
  edit: TerrainEdit;
  mode: BrushMode;
  /** Where the brush is, where it last worked, and when. */
  at: Vector3;
  last: Vector3;
  time: number;
  /** Seconds of work done. */
  spent: number;
  /** Flatten: the height here, and where it is mirrored. */
  levels: number[];
  /** The top of the sky floor below, looked up on the first dig. */
  floor?: number;
}

/**
 * Shapes and paints displacement terrain. Raise, lower, smooth and flatten work for as long as the button is held;
 * Ctrl does the opposite and Shift smooths. A ramp is dragged from one point to another, a hill is dragged out and
 * then pulled up (or down, into a crater), and levels are painted: the ground goes up or down a whole step, with cliffs
 * along the edge, which can get rock faces (cliffs.ts). Paint shows the second
 * texture of the ground set (with a MultiBlend set, the chosen layer), Erase brings back the first (the base);
 * painting with a different ground set switches the touched patches to it. What stands on the ground moves with it, and
 * the ground under roads and buildings is locked (terrainEdit.ts, footprints.ts); with Mirror on, all of it also happens
 * on the other side of the map. One undo step per drag.
 */
export class GroundTool implements Tool {
  name: ToolName = 'ground';
  private editor: Editor;
  private ring: LineLoop;
  private inner: LineLoop;
  /** With Mirror on: the ring of the copy, and where the map is mirrored. */
  private copy: LineLoop;
  private guide: LineSegments;
  private rampLines: LineSegments;
  private stroke: Stroke | null = null;
  private ramp: { from: Vector3; to: Vector3 } | null = null;
  /** The hill being made: dragged out (`size`), then pulled up or down (`height`). Its preview is the ground itself. */
  private hill: { edit: TerrainEdit; centre: Vector3; places: HillPlace[]; stage: 'size' | 'height'; dir: number; seed: number; from: { y: number; height: number }; redraw: boolean; steps: number } | null = null;
  /** `points`: where it was painted, as high as the level there. */
  private level: { edit: TerrainEdit; mode: LevelMode; targets: number[]; last: Vector3; points: Vector3[] } | null = null;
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
  /** The ground under roads and buildings stays where it is. */
  lock = true;
  /** What is done on one side of the map also happens on the other. */
  mirrorMode: MirrorMode = 'off';
  /** Where the map is mirrored; null: the middle of its boundary. */
  middle: { x: number; y: number } | null = null;
  /** The next click on the ground sets the middle. */
  pickingMiddle = false;
  /** What locks the ground under the brush, in a word. */
  locked: string | null = null;
  private lockNow: GroundLock | null = null;
  private middleNow: { x: number; y: number } | null = null;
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
    this.copy = loop(0.9);
    (this.copy.material as LineBasicMaterial).color.setHex(COLOR_COPY);
    const line = new BufferGeometry();
    line.setAttribute('position', new BufferAttribute(new Float32Array(4 * 3), 3));
    this.guide = new LineSegments(line, new LineBasicMaterial({ color: COLOR_COPY, depthTest: false, transparent: true, opacity: 0.6 }));
    this.guide.renderOrder = 12;
    this.guide.frustumCulled = false;
    this.guide.visible = false;
    editor.scene.add(this.guide);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(16 * 3), 3));
    this.rampLines = new LineSegments(g, new LineBasicMaterial({ color: COLOR_ALL, depthTest: false, transparent: true }));
    this.rampLines.renderOrder = 12;
    this.rampLines.frustumCulled = false;
    this.rampLines.visible = false;
    editor.scene.add(this.rampLines);
    editor.on('frame', () => this.tick());
    const changed = () => { this.lockNow = this.middleNow = null; };
    editor.on('change', changed);
    editor.on('document', () => { this.stroke = this.ramp = this.hill = this.level = this.middle = null; changed(); this.hideRings(); });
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
    this.active = this.guide.visible = false;
    this.picking = this.pickingMiddle = false;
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
    if (e.key !== 'Escape' || !(this.ramp || this.picking || this.pickingMiddle)) return false;
    this.ramp = null;
    this.picking = this.pickingMiddle = false;
    this.rampLines.visible = false;
    this.editor.emit('ground');
    return true;
  }

  private hideRings(): void {
    this.ring.visible = this.inner.visible = this.copy.visible = this.rampLines.visible = false;
    this.under = this.locked = null;
  }

  /** Where the map is mirrored. */
  get mirrorMiddle(): { x: number; y: number } {
    return this.middle ?? (this.middleNow ??= mapMiddle(this.editor));
  }

  private get mirror(): Mirror | null {
    return this.mirrorMode === 'off' ? null : new Mirror(this.mirrorMode, this.mirrorMiddle);
  }

  /** A place, and with Mirror on its mirrored one. */
  private both(p: Vector3): Vector3[] {
    const m = this.mirror;
    if (!m) return [p];
    const [x, y] = m.place(p.x, p.y);
    return [p, new Vector3(x, y, p.z)];
  }

  /** The same, the mirrored one on its own ground. */
  private bothOnGround(p: Vector3): Vector3[] {
    const at = this.both(p);
    if (at[1]) at[1].z = this.terrainAt(at[1].x, at[1].y)?.z ?? p.z;
    return at;
  }

  private nearAll(edit: TerrainEdit, at: Vector3[], radius: number): Disp[] {
    return at.length === 1 ? edit.near(at[0], radius) : [...new Set(at.flatMap((p) => edit.near(p, radius)))];
  }

  private get groundLock(): GroundLock | null {
    return this.lock ? (this.lockNow ??= new GroundLock(this.editor)) : null;
  }

  /** What locks the ground a brush is on, in a word. */
  private lockedBy(p: Vector3): string | null {
    return isPainting(this.mode) ? null : this.groundLock?.by(p.x, p.y)?.what ?? null;
  }

  /** The line or cross the map is mirrored by. */
  private showGuide(): void {
    this.guide.visible = this.active && this.mirrorMode !== 'off';
    if (!this.guide.visible) return;
    const { x, y } = this.mirrorMiddle, z = (this.terrainAt(x, y)?.z ?? 0) + 8;
    const [dx, dy] = this.mirrorMode === 'turn' ? [192, 192] : [this.mirrorMode === 'y' ? 16384 : 0, this.mirrorMode === 'x' ? 16384 : 0];
    const pos = this.guide.geometry.getAttribute('position') as BufferAttribute;
    [[x - dx, y], [x + dx, y], [x, y - dy], [x, y + dy]].forEach(([px, py], i) => pos.setXYZ(i, px, py, z));
    pos.needsUpdate = true;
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
    const radius = this.mode === 'hill' ? this.hillRadius : this.radius;
    this.locked = this.lockedBy(p);
    (this.ring.material as LineBasicMaterial).color.setHex(this.locked ? COLOR_NONE : COLOR);
    this.drape(this.ring, p, radius);
    const copy = this.both(p)[1];
    if (copy) this.drape(this.copy, copy, radius); else this.copy.visible = false;
    if (this.mode === 'ramp' || this.mode === 'hill' || this.mode === 'level') this.inner.visible = false;
    else this.drape(this.inner, p, this.radius * (1 - this.edge * 0.46));
  }

  private status(): void {
    const u = this.under;
    const locked = this.locked;
    const where = u ? ` · height ${Math.round(u.z)} · slope ${Math.round(u.slope)}°` : '';
    const what = this.mode === 'hill' ? `${this.hillHeight < 0 ? 'crater' : 'hill'}, ${this.hillRadius * 2} wide` : `${this.mode}, radius ${this.radius}`;
    this.editor.status = `Ground: ${what}${where}${locked ? ` · locked under a ${locked}` : ''}`;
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
    if (this.pickingMiddle) {
      this.middle = { x: Math.round(p.x / 16) * 16, y: Math.round(p.y / 16) * 16 };
      this.pickingMiddle = false;
      this.editor.emit('ground');
      return;
    }
    const edit = new TerrainEdit(this.editor, { paint: isPainting(this.mode), lock: this.groundLock });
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
    this.stroke = { edit, mode, at: p, last: p, time: performance.now(), spent: 0, levels: this.bothOnGround(p).map((q) => this.flattenTo ?? q.z) };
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
    const at = this.both(p);
    const disps = this.nearAll(s.edit, at, this.reach(s, at));
    const changed = dab(disps, at, { mode: s.mode, radius: this.radius, strength: this.strength, edge: this.edge, layer: mb ? this.layer : undefined });
    if (!changed.length) return;
    if (s.mode === 'paint') for (const d of changed) setGroundMaterial(d, this.set, mb);
    s.edit.touch(changed);
    this.editor.changed(true);
  }

  /** How far the brush reaches: a patch with few vertices widens it. */
  private reach(s: Stroke, at: Vector3[]): number {
    return Math.max(...at.map((p) => brushRadius(s.edit.near(p, 0), p, this.radius)));
  }

  // ---- Shaping: works for as long as the button is held ----

  private tick(): void {
    const painting = isPainting(this.mode);
    this.editor.world.setTerrainView({ walk: this.active && !painting && this.showWalk, contours: this.active && this.showContours });
    this.showGuide();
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
      const floor = (s.floor ??= skyFloorUnder(this.editor.doc, s.at.x, s.at.y, s.levels[0]) ?? -Infinity);
      if (u.z <= floor + 2) this.editor.status = `Below the sky floor (${Math.round(floor)}): units can't walk there. The checklist (F4) can lower it.`;
    }
  }

  /** `dt` seconds of shaping, spread along the way the brush came since the last time. */
  private work(s: Stroke, dt: number): void {
    const n = Math.max(1, Math.min(8, Math.ceil(Math.hypot(s.at.x - s.last.x, s.at.y - s.last.y) / (this.radius * 0.25))));
    const strength = 1 - (1 - Math.min(0.99, this.strength)) ** ((dt * RATE) / n);
    let any = false;
    for (let k = 1; k <= n; k++) {
      const p = s.last.clone().lerp(s.at, k / n);
      const at = this.both(p), disps = this.nearAll(s.edit, at, this.reach(s, at));
      const changed = s.edit.shape(disps, () => dab(disps, at, { mode: s.mode, radius: this.radius, strength, amount: (this.speed * dt) / n, edge: this.edge, level: s.levels }));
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

  // ---- Hills and craters: dragged out to their size, then pulled up or down ----

  private startHill(edit: TerrainEdit, p: Vector3): void {
    const centre = nearestVertex(edit.near(p, 64), p).clone();
    const m = this.mirror, places: HillPlace[] = [{ centre }];
    if (m) {
      const at = this.both(centre)[1];
      at.z = nearestVertex(edit.near(at, 64), at).z;
      places.push({ centre: at, turn: (dx, dy) => m.turn(dx, dy) });
    }
    this.hill = {
      edit, centre, places, stage: 'size', dir: 0, seed: ++this.hillCount * 7919, from: { y: 0, height: 0 }, redraw: true,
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
    const disps = this.nearAll(h.edit, h.places.map((p) => p.centre), this.hillRadius);
    h.edit.shape(disps, () => hillTerrain(disps, h.places, { shape: this.hillShape, radius: this.hillRadius, height: this.hillHeight, dir: h.dir, seed: h.seed }));
    this.editor.changed(true);
    this.drape(this.ring, h.centre, this.hillRadius);
    if (h.places[1]) this.drape(this.copy, h.places[1].centre, this.hillRadius);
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
    const at = h.places.map((p) => p.centre);
    if (this.dirt) h.edit.touch(paintSteep(this.nearAll(h.edit, at, reach), this.layer, (p) => at.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < reach)));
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
    this.level = { edit, mode, targets: this.bothOnGround(p).map((q) => levelTarget(edit.near(q, 64), q, this.levelStep, mode)), last: p, points: [] };
    this.paintLevel(p);
  }

  private paintLevel(p: Vector3): void {
    const s = this.level!;
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - s.last.x, p.y - s.last.y) / 32));
    let any = false;
    for (let k = 1; k <= n; k++) {
      const at = s.last.clone().lerp(p, k / n);
      this.both(at).forEach((q, side) => {
        // A mirror switched on during the drag has no level yet.
        const target = s.targets[side];
        if (target === undefined) return;
        const disps = s.edit.near(q, this.radius);
        const changed = s.edit.shape(disps, () => levelTerrain(disps, q, this.radius, target, s.mode), true);
        s.points.push(new Vector3(q.x, q.y, target));
        any ||= changed.length > 0;
      });
    }
    s.last = p;
    if (any) this.editor.changed(true);
    this.editor.status = `Level at ${Math.round(s.targets[0])}`;
  }

  private endLevel(): void {
    const s = this.level!;
    this.level = null;
    if (this.dirt) {
      const reach = this.radius + 96;
      const disps = new Set(s.points.flatMap((p) => s.edit.near(p, reach)));
      // Rock has grass along its top: only its foot gets dirt.
      const foot = (z: number, level: number) => !this.rock || (s.mode === 'up' ? z < level - 1 : z < level + 1);
      s.edit.touch(paintSteep([...disps], this.layer, (v) => s.points.some((p) => foot(v.z, p.z) && Math.hypot(p.x - v.x, p.y - v.y) < reach)));
    }
    const near = this.radius + 72;
    const rock = this.rock ? { material: this.rock, area: (v: Vector2) => s.points.some((p) => Math.hypot(p.x - v.x, p.y - v.y) < near) } : undefined;
    s.edit.finish(`Ground: level ${s.mode}`, { fitSky: true, rock });
  }

  /** Paints the steep slopes of the selected terrain, or all of it, with the second texture. Returns how many patches changed. */
  paintSteepSlopes(): number {
    const edit = new TerrainEdit(this.editor, { paint: true });
    const changed = paintSteep(edit.all(), this.layer);
    edit.touch(changed);
    if (changed.length) edit.finish('Ground: paint steep slopes');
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
    const up = new Vector3(0, 0, 6);
    const ends = this.bothOnGround(to);
    const pts = this.bothOnGround(from).flatMap((p, k) => {
      const a = p.clone().add(up), b = ends[k].clone().add(up);
      const side = new Vector3(a.y - b.y, b.x - a.x, 0).normalize().multiplyScalar(this.radius);
      return [a, b, a.clone().add(side), b.clone().add(side), a.clone().sub(side), b.clone().sub(side), b.clone().add(side), b.clone().sub(side)];
    });
    this.rampLines.geometry.setDrawRange(0, pts.length);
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
    const edit = new TerrainEdit(this.editor, { lock: this.groundLock });
    const margin = Math.max(64, this.radius * this.edge);
    const ends = this.bothOnGround(to);
    this.bothOnGround(from).forEach((a, k) => {
      const b = ends[k], disps = edit.near(a.clone().lerp(b, 0.5), run / 2 + this.radius + margin);
      edit.shape(disps, () => rampTerrain(disps, a, b, this.radius, margin));
    });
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
