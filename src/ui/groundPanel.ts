import type { Editor } from '../editor.ts';
import { HILL_HEIGHT_MAX, HILL_RADIUS_MAX, HILL_RADIUS_MIN, RADIUS_MAX, RADIUS_MIN, isPainting, makeTerrain, type GroundTool } from '../edit/groundTool.ts';
import { GROUND_SETS, WALK_ALL, WALK_MAX, walkLabel, type GroundMode } from '../edit/terrain.ts';
import { CLIFF_SETS, isCliff } from '../edit/cliffs.ts';
import type { HillShape, LevelMode } from '../edit/landforms.ts';
import type { MirrorMode } from '../edit/mirror.ts';
import { BLEND_FOLDER } from '../edit/multiblend.ts';
import { loadVmt } from '../assets/vmt.ts';
import { materialThumbnail, textureThumbnail } from '../assets/thumbnails.ts';
import { openBlender } from './blender.ts';
import { h, toast } from './dom.ts';
import { getPref, setPref } from './prefs.ts';
import './groundPanel.css';

const HINTS: Record<GroundMode, string> = {
  paint: 'Drag on terrain to paint the selected layer.',
  erase: 'Drag to bring back the base.',
  raise: 'Hold or drag to raise the ground.',
  lower: 'Hold or drag to lower the ground.',
  smooth: 'Hold or drag to even out bumps.',
  flatten: 'Hold or drag to level the ground.',
  ramp: 'Drag from one end of the ramp to the other.',
  hill: 'Click to place it, or drag out its size, move up or down for the height, and click.',
  level: 'Drag to move the ground a whole level. The edges become cliffs.',
};
const TEXTURE_MODES: [GroundMode, string][] = [['paint', 'Paint'], ['erase', 'Erase']];
const SHAPE_MODES: [GroundMode, string][] = [['raise', 'Raise'], ['lower', 'Lower'], ['smooth', 'Smooth'], ['flatten', 'Flatten']];
const FORM_MODES: [GroundMode, string][] = [['hill', 'Hill'], ['level', 'Levels'], ['ramp', 'Ramp']];
const HILL_SHAPES: [HillShape, string, string][] = [
  ['round', 'Round', 'A smooth hill'], ['plateau', 'Plateau', 'Flat on top, to build on'],
  ['bluff', 'Bluff', 'Flat on top, with a gentle side in the direction you drag and steep sides elsewhere'], ['rough', 'Rough', 'An uneven hill, different every time'],
];
const LEVEL_MODES: [LevelMode, string, string][] = [
  ['up', 'Up', 'One level above the ground where the drag starts'], ['same', 'Along', 'The same level as the ground where the drag starts'],
  ['down', 'Down', 'One level below the ground where the drag starts'],
];
const MIRRORS: [MirrorMode, string, string][] = [
  ['off', 'Off', 'Only where you work'], ['turn', 'Turn', 'Also half a turn round the middle: for bases in opposite corners'],
  ['x', '↔', 'Also on the other side, left and right'], ['y', '↕', 'Also on the other side, top and bottom'],
];
/** How high a level can be: from 96 on, its cliffs are too steep for everyone, and from 128 on they hide what's on top. */
const LEVEL_STEPS = [96, 128, 192, 256];
const KEYS: Partial<Record<GroundMode, string>> = {
  ramp: 'Shift + wheel: width · Esc: cancel', hill: 'Shift + wheel: width · Esc: cancel',
  level: 'Ctrl: down instead of up · Shift + wheel: radius · Ramp: a way up',
};
/** The shape mode the Shape tab goes back to. */
let lastShape: GroundMode = 'raise';

const short = (path: string) => path.split('/').pop() ?? path;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 'es'}`;

/** Selected displacement patches: what the brush and the noise fill are limited to. */
const selectedPatches = (editor: Editor) => [...editor.selection.solids].filter((s) => s.isDisplacement && !isCliff(s));

/** The Ground tool's hint line: what a drag does in this mode, and that a selection limits it. */
export function groundHint(editor: Editor): string {
  const tool = editor.tools.tools.ground as GroundTool;
  restore(tool);
  const n = selectedPatches(editor).length;
  return (tool.pickingMiddle ? 'Click the middle of the map.' : tool.picking ? 'Click the ground at the height you want.' : HINTS[tool.mode]) + (n ? ` Only the ${n === 1 ? 'selected patch changes' : `${n} selected patches change`}.` : '');
}

/** A two-texture set's textures: the first (Erase brings it back) and the second (Paint shows it). */
const twoTextures = new Map<string, Promise<string[]>>();
function setTextures(material: string): Promise<string[]> {
  let p = twoTextures.get(material);
  if (!p) {
    p = loadVmt(material).then((v) => ['$basetexture', '$basetexture2'].map((k) => v?.params.get(k)?.toLowerCase() ?? ''));
    twoTextures.set(material, p);
  }
  return p;
}

/** An image filled in once the texture's thumbnail is ready. */
function thumb(texture: string | Promise<string>, size = 128): HTMLImageElement {
  const img = h('img', { alt: '' }) as HTMLImageElement;
  void Promise.resolve(texture).then((t) => (t ? textureThumbnail(t, size) : null)).then((u) => (u ? (img.src = u) : img.classList.add('missing')));
  return img;
}

type Slider = { label: string; min: number; max: number; step: number; value: number; fmt: (v: number) => string; set: (v: number) => void; title?: string };

function slider(o: Slider): HTMLElement {
  const out = h('span.gp-val', {}, o.fmt(o.value));
  const range = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: o.value, 'aria-label': o.label }) as HTMLInputElement;
  range.addEventListener('input', () => { o.set(Number(range.value)); out.textContent = o.fmt(Number(range.value)); });
  return h('div.row', { title: o.title ?? '' }, h('label', {}, o.label), range, out);
}

const radiusSlider = (tool: GroundTool) => slider({
  label: 'Radius', min: RADIUS_MIN, max: RADIUS_MAX, step: 16, value: tool.radius, fmt: String, set: (v) => (tool.radius = v),
  title: 'Shift + mouse wheel changes it too',
});
const strengthSlider = (tool: GroundTool) => slider({
  label: 'Strength', min: 0.05, max: 1, step: 0.05, value: tool.strength, fmt: (v) => v.toFixed(2), set: (v) => (tool.strength = v),
});
const edgeSlider = (tool: GroundTool) => slider({
  label: 'Edge', min: 0.1, max: 1, step: 0.1, value: tool.edge, fmt: (v) => (v > 0.75 ? 'soft' : v > 0.35 ? 'medium' : 'hard'), set: (v) => (tool.edge = v),
});

function modeButtons(tool: GroundTool, modes: [GroundMode, string][], render: () => void): HTMLElement {
  return h('div.seg.gp-modes', {}, ...modes.map(([m, l]) => {
    const b = h(tool.mode === m ? 'button.active' : 'button', { onclick: () => { tool.mode = m; tool.picking = tool.pickingMiddle = false; render(); } }, l);
    b.dataset.mode = m;
    return b;
  }));
}

/** A row of buttons of which one is chosen. */
function choice<T extends string | number>(options: [T, string, string][], value: T, set: (v: T) => void): HTMLElement {
  return h('div.seg.gp-choice', {}, ...options.map(([v, label, title]) => {
    const b = h(v === value ? 'button.active' : 'button', { title, 'aria-pressed': String(v === value), onclick: () => set(v) }, label);
    b.dataset.value = String(v);
    return b;
  }));
}

/** The Ground tool's options: a Shape and a Paint tab, and Turn into terrain for a selected floor. */
export function groundRows(editor: Editor, tool: GroundTool, render: () => void): HTMLElement[] {
  restore(tool);
  const painting = isPainting(tool.mode);
  if (!painting) lastShape = tool.mode;
  const tab = (id: 'shape' | 'paint', label: string) => {
    const on = (id === 'paint') === painting;
    const b = h(on ? 'button.on' : 'button', {
      role: 'tab', 'aria-selected': String(on),
      onclick: () => {
        if (on) return;
        tool.mode = id === 'paint' ? 'paint' : lastShape;
        tool.picking = tool.pickingMiddle = false;
        setPref('groundTab', id);
        render();
      },
    }, label);
    b.dataset.tab = id;
    return b;
  };
  const rows = [
    h('div.gp-tabs', { role: 'tablist' }, tab('shape', 'Shape'), tab('paint', 'Paint')),
    ...(painting ? paintRows(editor, tool, render) : shapeRows(editor, tool, render)),
  ];
  const floors = [...editor.selection.solids].filter((s) => !s.entity && !s.isDisplacement);
  if (floors.length) {
    rows.push(h('button.gp-wide', {
      title: 'Replace the selected floor brushes with displacement terrain in this blend',
      onclick: () => { const n = makeTerrain(editor, floors, tool.set); render(); toast(editor.container, `Made ${n} terrain patches`); },
    }, `Turn ${floors.length} selected floor${floors.length > 1 ? 's' : ''} into terrain`));
  } else if (!painting || !(selectedPatches(editor).length && editor.materials.get(tool.set).multiblend)) {
    rows.push(h('div.gp-note', {}, painting && editor.materials.get(tool.set).multiblend ? 'Select terrain patches to noise-fill them. A selected floor brush shows ' : 'A selected floor brush shows ',
      h('b', {}, 'Turn into terrain'), ' here instead.'));
  }
  return rows;
}

let restored = false;

/** The tab used last and what was shown on the ground; the first time the tool starts in Shape. */
function restore(tool: GroundTool): void {
  if (restored) return;
  restored = true;
  if (getPref('groundTab') === 'paint') tool.mode = 'paint';
  tool.showWalk = getPref('groundWalk') ?? tool.showWalk;
  tool.showContours = getPref('groundContours') ?? tool.showContours;
  tool.dirt = getPref('groundDirt') ?? tool.dirt;
  const rock = getPref('groundRock');
  if (rock !== undefined) tool.rock = CLIFF_SETS.find((c) => c.material === rock)?.material ?? null;
}

/** The Shape tab: modes, brush, the height to flatten to, and what is shown on the ground. */
function shapeRows(editor: Editor, tool: GroundTool, render: () => void): HTMLElement[] {
  const rows: HTMLElement[] = [modeButtons(tool, SHAPE_MODES, render), modeButtons(tool, FORM_MODES, render)];
  if (tool.mode === 'flatten') {
    const height = h('input', { type: 'number', step: '8', value: tool.flattenTo === null ? '' : String(tool.flattenTo), placeholder: 'where I start', 'aria-label': 'Height to flatten to', title: 'Empty: the height where the drag starts' }) as HTMLInputElement;
    height.addEventListener('change', () => {
      tool.flattenTo = height.value.trim() === '' || Number.isNaN(Number(height.value)) ? null : Number(height.value);
      height.blur();
      render();
    });
    const pick = h(tool.picking ? 'button.active' : 'button', { title: 'Then click the ground: its height becomes the height to flatten to', onclick: () => { tool.picking = !tool.picking; render(); } }, 'Pick');
    const clear = h('button', { title: 'Back to the height where the drag starts', disabled: tool.flattenTo === null, onclick: () => { tool.flattenTo = null; render(); } }, '✕');
    rows.push(h('div.row.gp-height', {}, h('label', {}, 'Height'), height, pick, clear));
  }
  if (tool.mode === 'hill') {
    rows.push(choice(HILL_SHAPES, tool.hillShape, (v) => { tool.hillShape = v; render(); }),
      slider({ label: 'Width', min: HILL_RADIUS_MIN * 2, max: HILL_RADIUS_MAX * 2, step: 32, value: tool.hillRadius * 2, fmt: String, set: (v) => (tool.hillRadius = v / 2), title: 'Shift + mouse wheel changes it too' }),
      slider({ label: 'Height', min: -HILL_HEIGHT_MAX, max: HILL_HEIGHT_MAX, step: 8, value: tool.hillHeight, fmt: String, set: (v) => (tool.hillHeight = v), title: 'Below zero it is a crater' }));
  } else if (tool.mode === 'level') {
    rows.push(choice(LEVEL_MODES, tool.levelMode, (v) => { tool.levelMode = v; render(); }),
      h('div.row.gp-steps', {}, h('label', {}, 'Level'), choice(LEVEL_STEPS.map((n) => [n, String(n), `${n} units high`]), tool.levelStep, (v) => { tool.levelStep = v; render(); })),
      radiusSlider(tool), ...cliffRows(editor, tool, render));
  } else if (tool.mode === 'ramp') {
    rows.push(slider({ label: 'Width', min: RADIUS_MIN * 2, max: RADIUS_MAX, step: 32, value: tool.radius * 2, fmt: String, set: (v) => (tool.radius = v / 2) }), edgeSlider(tool));
  } else {
    rows.push(radiusSlider(tool),
      tool.mode === 'raise' || tool.mode === 'lower'
        ? slider({ label: 'Speed', min: 16, max: 512, step: 16, value: tool.speed, fmt: (v) => `${v} /s`, set: (v) => (tool.speed = v), title: 'Units a second while you hold the button' })
        : strengthSlider(tool),
      edgeSlider(tool));
  }
  rows.push(...mirrorRows(tool, render));
  const check = (label: string, on: boolean, title: string, set: (v: boolean) => void) => {
    const box = h('input', { type: 'checkbox', checked: on }) as HTMLInputElement;
    box.addEventListener('change', () => { set(box.checked); box.blur(); render(); });
    return h('label.check', { title }, box, ` ${label}`);
  };
  rows.push(h('div.gp-checks', {},
    ...(tool.mode === 'hill' || tool.mode === 'level' ? [check('Dirt on steep sides', tool.dirt, 'Paints them with the second texture of the ground\'s own blend', (v) => { tool.dirt = v; setPref('groundDirt', v); })] : []),
    check('Lock ground under buildings', tool.lock, 'The ground under roads, buildings, points of interest and other brushes stays as it is', (v) => { tool.lock = v; }),
    check('Show where units can walk', tool.showWalk, 'Colours the slopes while you shape', (v) => { tool.showWalk = v; setPref('groundWalk', v); }),
    ...(tool.showWalk ? [h('div.gp-key', {},
      h('span.all', {}, `to ${WALK_ALL}° everyone`), h('span.small', {}, `to ${WALK_MAX}° small units`), h('span.none', {}, 'steeper: nobody'))] : []),
    check('Contour lines', tool.showContours, 'A line every 32 units of height, and shading', (v) => { tool.showContours = v; setPref('groundContours', v); })));
  const under = h('div.gp-under', {});
  const show = () => {
    if (!under.isConnected) return;
    const u = tool.under;
    const text = u ? `Height ${Math.round(u.z)} · slope ${Math.round(u.slope)}°${tool.locked ? ` · locked under a ${tool.locked}` : u.slope >= 2 ? ` · ${walkLabel(u.slope)}` : ''}` : 'Point at the ground to see its height';
    if (under.textContent !== text) under.textContent = text;
  };
  watchUnder = show;
  under.textContent = 'Point at the ground to see its height';
  rows.push(under, h('div.hint.gp-keys', {}, KEYS[tool.mode] ?? 'Ctrl: opposite · Shift: smooth · Shift + wheel: radius'));
  return rows;
}

/** Mirror, and where its middle is. */
function mirrorRows(tool: GroundTool, render: () => void): HTMLElement[] {
  const rows = [h('div.row.gp-steps.gp-mirror', { title: 'What you do on one side of the map also happens on the other' }, h('label', {}, 'Mirror'),
    choice(MIRRORS, tool.mirrorMode, (v) => { tool.mirrorMode = v; tool.pickingMiddle = false; render(); }))];
  if (tool.mirrorMode === 'off') return rows;
  const middle = tool.mirrorMiddle;
  const field = (axis: 'x' | 'y') => {
    const input = h('input', { type: 'number', step: '16', value: String(middle[axis]), 'aria-label': `Middle ${axis}`, title: `Middle of the map, ${axis}` }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (input.value.trim() !== '' && Number.isFinite(v)) tool.middle = { ...middle, [axis]: v };
      input.blur();
      render();
    });
    return input;
  };
  rows.push(h('div.row.gp-height.gp-middle', {}, h('label', {}, 'Middle'), field('x'), field('y'),
    h(tool.pickingMiddle ? 'button.active' : 'button', { title: 'Then click the ground: the map is mirrored there', onclick: () => { tool.pickingMiddle = !tool.pickingMiddle; render(); } }, 'Set'),
    h('button', { title: 'Back to the middle of the map boundary', disabled: tool.middle === null, onclick: () => { tool.middle = null; render(); } }, '✕')));
  return rows;
}

/** The rock on the cliffs of levels, and all cliffs at once. */
function cliffRows(editor: Editor, tool: GroundTool, render: () => void): HTMLElement[] {
  const pick = (rock: string | null) => { tool.rock = rock; setPref('groundRock', rock ?? ''); render(); };
  const tile = (rock: string | null, label: string, title: string) => {
    const img = h('img', { alt: '' }) as HTMLImageElement;
    if (rock) void materialThumbnail(rock, 128).then((u) => (u ? (img.src = u) : img.classList.add('missing')));
    const b = h(`button.gp-rock${tool.rock === rock ? '.on' : ''}` as 'button', { title, 'aria-pressed': String(tool.rock === rock), onclick: () => pick(rock) }, rock ? img : h('span.gp-bare', {}), label);
    b.dataset.rock = rock ?? '';
    return b;
  };
  const rock = CLIFF_SETS.find((c) => c.material === tool.rock);
  return [
    h('div.gp-sh', {}, h('h3', {}, 'Cliffs'), h('span', {}, rock ? 'get rock faces' : 'stay bare ground')),
    h('div.gp-rocks', {}, tile(null, 'None', 'Only the ground itself'), ...CLIFF_SETS.map((c) => tile(c.material, c.label, c.title))),
    h('button.gp-wide.gp-allrock', {
      title: rock ? 'Gives every cliff on the map these rock faces (one undo step)' : 'Takes the rock faces off every cliff on the map (one undo step)',
      onclick: () => {
        const had = editor.doc.worldEntity.solids.some(isCliff);
        const n = tool.rockEverywhere();
        toast(editor.container, !rock ? (had ? 'Removed all rock faces · one undo step' : 'There are no rock faces') : n ? 'Rock faces on all cliffs · one undo step' : 'No cliffs found: paint a level first');
      },
    }, rock ? 'Use on all cliffs' : 'Remove all rock faces'),
  ];
}

/** Refreshes the line with the height under the cursor; called every frame. */
let watchUnder: () => void = () => {};
export const groundFrame = (): void => watchUnder();

/**
 * The Paint tab: the modes, the blend card (Change… opens the material blender), the layers as texture tiles, the
 * brush, and the noise fill for selected patches.
 */
function paintRows(editor: Editor, tool: GroundTool, render: () => void): HTMLElement[] {
  const info = editor.materials.get(tool.set);
  // The layers depend on the material's VMT: draw again once it is read.
  if (!info.loaded) void editor.materials.ready(tool.set).then(render);
  const def = info.multiblend;
  const set = GROUND_SETS.find((g) => g.material === tool.set.toUpperCase());
  const textures: (string | Promise<string>)[] = def ? def.layers.map((l) => l.texture) : [0, 1].map((i) => setTextures(tool.set).then((t) => t[i]));
  const kinds = def ? def.layers.map((_, i) => (i ? `Layer ${i}` : 'Base')) : ['First', 'Second'];
  if (def) tool.layer = Math.max(1, Math.min(tool.layer, def.layers.length - 1));

  const name = set?.label ?? short(tool.set).toLowerCase();
  const sub = set ? 'Two-texture set · 2 textures'
    : def ? `${tool.set.toLowerCase().startsWith(BLEND_FOLDER + '/') ? 'My blend' : 'Lambda Wars blend'} · ${def.layers.length} layers` : 'loading…';
  const card = h('div.gp-card', {},
    h('span.gp-swatch', {}, ...textures.map((t) => thumb(t, 64))),
    h('span.gp-name', {}, h('b', {}, name), h('span', {}, sub)),
    h('button.gp-change', { title: 'Open the material blender on this blend: pick another one or edit it', onclick: () => void openBlender(editor, { material: tool.set, layer: tool.layer, from: 'Ground › Change' }) }, 'Change…'));

  const rows: HTMLElement[] = [
    modeButtons(tool, TEXTURE_MODES, render),
    h('div.gp-sh', {}, h('h3', {}, 'Blend'), h('span', {}, 'the material on this terrain')),
    card,
  ];

  const tiles = textures.map((t, i) => {
    // Layers 1–3 (or the second texture) paint; the base (or the first) is what Erase brings back.
    const on = i === 0 ? tool.mode === 'erase' : tool.mode === 'paint' && (def ? tool.layer === i : true);
    const tile = h(`button.gp-tile${on ? '.on' : ''}${tool.mode === 'erase' && i > 0 ? '.dim' : ''}` as 'button', {
      title: typeof t === 'string' ? t : undefined,
      onclick: () => {
        if (i === 0) tool.mode = 'erase';
        else { tool.mode = 'paint'; tool.layer = i; }
        render();
      },
    }, thumb(t), h('span.gp-k', {}, kinds[i]), h('span.gp-tex', {}, typeof t === 'string' ? short(t) : ''));
    if (typeof t !== 'string') void t.then((x) => { tile.title = x; tile.querySelector('.gp-tex')!.textContent = short(x); });
    tile.dataset.layer = String(i);
    return tile;
  });
  rows.push(def
    ? h('div.gp-sh', {}, h('h3', {}, 'Layer'), h('span', {}, tool.mode === 'erase' ? 'Erase paints the base back' : 'click a tile to paint with it'))
    : h('div.gp-sh', {}, h('h3', {}, 'Textures')));
  if (!def) rows.push(h('div.hint', {}, 'Paint shows the second, Erase brings back the first.'));
  rows.push(h('div.gp-tiles', {}, ...tiles));
  rows.push(h('div.gp-sh', {}, h('h3', {}, 'Brush')), radiusSlider(tool), strengthSlider(tool), edgeSlider(tool), ...mirrorRows(tool, render),
    h('button.gp-wide', {
      title: 'Paints slopes too steep to walk with the second texture of the ground\'s own blend (one undo step)',
      onclick: () => {
        const n = tool.paintSteepSlopes();
        toast(editor.container, n ? `Painted the steep slopes of ${plural(n, 'patch')} · one undo step` : 'No steep slopes left to paint');
      },
    }, selectedPatches(editor).length ? 'Dirt on the selection\'s steep slopes' : 'Dirt on all steep slopes'));

  const patches = selectedPatches(editor);
  const floors = [...editor.selection.solids].some((s) => !s.entity && !s.isDisplacement);
  if (!floors && patches.length && def) rows.push(...noiseRows(editor, tool, patches.length, def.layers.map((l) => l.texture)));
  return rows;
}

/** Noise fill for the selected patches: per layer its swatch, coverage and patch size; one undo step. */
function noiseRows(editor: Editor, tool: GroundTool, n: number, textures: string[]): HTMLElement[] {
  const rows = textures.slice(1).map((t, k) => {
    const noise = tool.noise[k];
    const cov = h('input', { type: 'range', min: 0, max: 0.8, step: 0.05, value: noise.coverage, title: `Share of the ground covered by ${short(t)}`, 'aria-label': `Coverage of layer ${k + 1}` }) as HTMLInputElement;
    cov.addEventListener('input', () => (noise.coverage = Number(cov.value)));
    const size = h('input', { type: 'number', value: String(noise.scale), min: '64', step: '64', title: 'Patch size in units', 'aria-label': `Patch size of layer ${k + 1}` }) as HTMLInputElement;
    size.addEventListener('change', () => { noise.scale = Math.max(64, Number(size.value) || 512); size.blur(); });
    return h('div.gp-noise', { title: t }, h('span.gp-nsw', {}, thumb(t, 64)), cov, size);
  });
  return [
    h('div.gp-sh', {}, h('h3', {}, 'Noise fill'), h('span', {}, plural(n, 'selected patch'))),
    h('div.hint', {}, 'Coverage and patch size per layer; the base fills the rest.'),
    ...rows,
    h('button.primary.gp-wide', {
      title: 'Fill the layer weights of the selected patches from noise, so large areas stop repeating (one undo step)',
      onclick: () => {
        const count = tool.noiseFill(tool.noise.slice(0, textures.length - 1));
        toast(editor.container, count ? `Noise-filled ${plural(count, 'patch')} · one undo step` : 'Select terrain patches first');
      },
    }, `Noise-fill ${plural(n, 'selected patch')}`),
  ];
}
