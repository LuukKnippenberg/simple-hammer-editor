import type { Editor } from '../editor.ts';
import { VmfDocument } from '../vmf/map.ts';
import { h, toast } from './dom.ts';
import { mountNewMapDialog } from './newMapDialog.ts';
import { mountChecklistChip } from './checklist.ts';
import { dropdown, type MenuEntry, type MenuItem } from './menu.ts';
import { fetchInstalls, switchInstall } from './installPicker.ts';
import { audio } from '../audio/engine.ts';
import { pickVmf } from './openFile.ts';
import type { MeshLambertMaterial } from 'three';

export interface TopBar {
  /** Opens the New map dialog. */
  newMap(): void;
  /** Asks for a .vmf on disk and opens it. */
  openFile(): void;
  /** Opens a map by id (`repo:x.vmf`) and puts it in the page address, so a reload reopens it. */
  openMap(id: string): Promise<void>;
  /** Runs `fn` behind the loading overlay; an error becomes a toast. */
  busy(label: string, fn: () => Promise<void>): Promise<void>;
}

/** What the bar opens that lives elsewhere (main.ts mounts these dialogs after the bar). */
export interface TopBarHooks {
  showStart(): void;
  sketch(): void;
  generateMap(): void;
  compile(): void;
}

interface MapEntry { id: string; name: string }

const MAP_GROUPS: [prefix: string, label: string][] = [['repo', 'Editor maps/'], ['game', 'Game mapsrc/'], ['autosave', 'Autosaves']];
const RECENT_IN_MENU = 8;
const SHOW_TITLE = 'Show or hide props, entities, decals, handles, tool and sky brushes and the grid; wireframe';

const SVG = 'http://www.w3.org/2000/svg';
/** A 16 px stroke icon for the bar's icon buttons. */
function barIcon(d: string): SVGSVGElement {
  const el = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) el.setAttribute(k, String(v));
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  el.append(p);
  return el;
}
const SUN = 'M8 5a3 3 0 110 6 3 3 0 010-6zM8 1v2M8 13v2M1 8h2M13 8h2M3.1 3.1l1.4 1.4M11.5 11.5l1.4 1.4M3.1 12.9l1.4-1.4M11.5 4.5l1.4-1.4';
const SPEAKER = 'M2 6h3l4-3v10l-4-3H2z';
const SPEAKER_OFF = `${SPEAKER}M11 6l4 4M15 6l-4 4`;
const SPEAKER_ON = `${SPEAKER}M11 5.5a3.5 3.5 0 010 5M12.8 3.5a6 6 0 010 9`;

/**
 * Top bar, left to right: brand, File menu, the open map's name (a menu of recent and other maps), the map checklist
 * chip, then View, Show (what the view draws), Lighting, Audio and Compile & test. The labels shorten in narrower
 * windows (style.css), but every control stays on the bar.
 */
export function mountTopBar(editor: Editor, bar: HTMLElement, loading: HTMLElement, hooks: TopBarHooks): TopBar {
  const fileInput = h('input', { type: 'file', accept: '.vmf', style: { display: 'none' } });
  const busy = async (label: string, fn: () => Promise<void>) => {
    loading.textContent = label;
    loading.hidden = false;
    await new Promise((r) => setTimeout(r, 30));
    try {
      await fn();
    } catch (e) {
      toast(editor.container, (e as Error).message);
      console.error(e);
    } finally {
      loading.hidden = true;
    }
  };

  const openMap = (id: string) => {
    const url = new URL(location.href);
    url.searchParams.set('map', id);
    history.replaceState(null, '', url);
    return busy(`Loading ${id.split(':')[1]}…`, () => editor.loadMapById(id));
  };
  const loadText = (name: string, text: string) =>
    busy(`Loading ${name}…`, async () => editor.loadDocument(VmfDocument.parse(text), name, text));
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    fileInput.value = '';
    void f.text().then((text) => loadText(f.name, text));
  });
  // The desktop app's dialog starts in the maps folder; browsers remember the last folder (openFile.ts).
  const openFile = () => void pickVmf(() => fileInput.click()).then((picked) => {
    if (picked && picked !== 'fallback') void loadText(picked.name, picked.text);
  }).catch((e: Error) => toast(editor.container, `Open failed: ${e.message}`));

  // New asks what kind of map to start from (newMapDialog.ts).
  const newMap = mountNewMapDialog(editor, () => {}).open;
  const save = async (name?: string) => {
    try {
      const r = await editor.save(name);
      toast(editor.container, `Saved maps/${editor.mapName} (${(r.bytes / 1024).toFixed(0)} KB)`);
    } catch (e) {
      toast(editor.container, `Save failed: ${(e as Error).message}`);
    }
  };
  const saveAs = () => {
    const name = prompt('Save as (in maps/):', editor.mapName.replace(/\.vmf$/i, '') + '_copy.vmf');
    if (name) void save(name);
  };
  const download = () => {
    const blob = new Blob([editor.doc.serialize()], { type: 'text/plain' });
    const a = h('a', { href: URL.createObjectURL(blob), download: editor.mapName });
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // File shortcuts. Ctrl+N only reaches the page in the desktop app: browsers keep it for a new window.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); if (e.shiftKey) saveAs(); else void save(); }
    else if (k === 'o' && !e.shiftKey) { e.preventDefault(); openFile(); }
    else if (k === 'n' && !e.shiftKey) { e.preventDefault(); newMap(); }
  });
  const syncTitle = () => (document.title = `${editor.dirty ? '• ' : ''}${editor.mapName} – Simple Hammer Editor`);
  for (const ev of ['document', 'change', 'saved']) editor.on(ev, syncTitle);

  const fetchMaps = async (): Promise<MapEntry[]> => fetch('/api/maps').then((r) => r.json());
  const mapsIn = (maps: MapEntry[], prefix: string) => maps.filter((m) => (prefix === 'game' ? /^game\d*:/.test(m.id) : m.id.startsWith(`${prefix}:`)));
  const mapItems = (maps: MapEntry[]): MenuItem[] => maps.map((m) => ({ label: m.name, title: m.id, run: () => void openMap(m.id) }));
  const recentItems = async (): Promise<MenuEntry[]> => {
    const data: { recent: MapEntry[] } = await fetch('/api/recent').then((r) => r.json()).catch(() => ({ recent: [] }));
    const items = mapItems(data.recent.slice(0, RECENT_IN_MENU));
    return items.length ? items : [{ label: 'No recent maps', disabled: true }];
  };
  const groupItems = async (): Promise<MenuEntry[]> => {
    const maps = await fetchMaps().catch(() => []);
    return MAP_GROUPS.flatMap(([prefix, label]): MenuEntry[] => {
      const list = mapsIn(maps, prefix);
      return list.length ? [{ label, note: String(list.length), submenu: () => mapItems(list) }] : [];
    });
  };

  // File: making, opening and saving maps, the whole-map generators and the game install.
  const fileBtn = h('button.tb-menu', { title: 'New, open and save maps; the game install' }, 'File', h('span.tb-caret', {}, '▾'));
  let installName = '';
  const refreshInstall = () => void fetchInstalls().then((cfg) => {
    installName = cfg.installs.find((i) => i.dir === cfg.install)?.name ?? 'none found';
  }).catch(() => {});
  refreshInstall();
  window.addEventListener('focus', refreshInstall);
  dropdown(fileBtn, () => [
    { label: 'New map…', key: 'Ctrl+N', run: () => newMap(), title: 'Start a new map: a game mode template or an empty map' },
    { label: 'Open…', key: 'Ctrl+O', run: openFile, title: 'Open a .vmf from disk' },
    { label: 'Open recent', submenu: recentItems },
    { label: 'Start screen', run: () => hooks.showStart(), title: 'Recent maps, examples and the setup check' },
    'sep',
    { label: 'Save', key: 'Ctrl+S', run: () => void save(), title: 'Save to maps/' },
    { label: 'Save as…', key: 'Ctrl+Shift+S', run: saveAs, title: 'Save under a new name in maps/' },
    { label: 'Download .vmf', run: download },
    'sep',
    { head: 'Whole map' },
    { label: 'Sketch…', run: () => hooks.sketch(), title: 'Draw the map in 2D with height levels, then generate it' },
    { label: 'Generate map…', run: () => hooks.generateMap(), title: 'Generate a complete map from a painted layout' },
    'sep',
    { label: 'Game', note: installName, title: 'The Lambda Wars install: assets, compile and launch. Switching reloads the page.', submenu: async () => {
      const cfg = await fetchInstalls();
      if (!cfg.installs.length) return [{ label: 'No Lambda Wars install found', disabled: true }];
      return cfg.installs.map((i): MenuItem => ({
        label: i.name, title: i.dir, checked: () => i.dir === cfg.install,
        run: () => { if (i.dir !== cfg.install) void switchInstall(editor, i.dir); },
      }));
    } },
  ], { label: 'File' });

  // The open map: its name, a dot while it has unsaved changes, and a menu of recent and other maps.
  const nameEl = h('span.tb-map-name');
  const dirtyEl = h('span.tb-dirty');
  const mapBtn = h('button.tb-map', {}, nameEl, dirtyEl, h('span.tb-caret', {}, '▾'));
  const syncMap = () => {
    nameEl.textContent = editor.mapName;
    dirtyEl.hidden = !editor.dirty;
    mapBtn.title = `${editor.mapName}${editor.dirty ? ' · unsaved changes (Ctrl+S saves)' : ''} · click for recent and other maps`;
  };
  for (const ev of ['document', 'change', 'saved']) editor.on(ev, syncMap);
  syncMap();
  dropdown(mapBtn, async () => [
    { head: 'Recent' },
    ...(await recentItems()),
    'sep',
    ...(await groupItems()),
    'sep',
    { label: 'Open…', key: 'Ctrl+O', run: openFile },
  ], { label: 'Maps' });

  // Show: what the view draws. Ticking leaves the menu open; the dot on the button says something is hidden.
  const wr = editor.world;
  const kinds: { label: string; title: string; get(): boolean; set(v: boolean): void }[] = [
    { label: 'Props', title: 'Prop models', get: () => editor.entities.showProps, set: (v) => editor.entities.setVisibility(v, editor.entities.showMarkers) },
    { label: 'Entities', title: 'Point entity markers', get: () => editor.entities.showMarkers, set: (v) => editor.entities.setVisibility(editor.entities.showProps, v) },
    { label: 'Decals', title: 'Decals and overlays', get: () => editor.decals.visible, set: (v) => editor.decals.setVisible(v) },
    { label: 'Handles', title: 'Generator handles: the boxes that select, move and resize points of interest, blocks of buildings and stairs, and the pins on the points of selected stairs (hide them to pick single props and brushes)', get: () => wr.visibleKinds.handle, set: (v) => { wr.visibleKinds.handle = v; wr.applyVisibility(); } },
    { label: 'Tool brushes', title: 'Clip, trigger, nodraw and other tool brushes', get: () => wr.visibleKinds.tool, set: (v) => { wr.visibleKinds.tool = v; wr.applyVisibility(); } },
    { label: 'Sky brushes', title: 'Skybox brushes', get: () => wr.visibleKinds.sky, set: (v) => { wr.visibleKinds.sky = v; wr.applyVisibility(); } },
    { label: 'Grid', title: 'The ground grid', get: () => editor.gridHelper.visible, set: (v) => (editor.gridHelper.visible = v) },
  ];
  const wireframe = {
    get: () => !!(editor.materials.all()[0]?.material as MeshLambertMaterial | undefined)?.wireframe,
    set: (v: boolean) => { for (const m of editor.materials.all()) (m.material as MeshLambertMaterial).wireframe = v; },
  };
  // What the editor starts with (tool and sky brushes start hidden): the dot only marks changes from it.
  const defaults = kinds.map((k) => k.get());
  const showDot = h('span.tb-dot', { hidden: true });
  const showBtn = h('button.tb-menu', { title: SHOW_TITLE }, 'Show', showDot, h('span.tb-caret', {}, '▾'));
  const syncShow = () => {
    const changed = kinds.filter((k, i) => k.get() !== defaults[i]).map((k) => `${k.label.toLowerCase()} ${k.get() ? 'shown' : 'hidden'}`);
    showDot.hidden = !changed.length;
    showBtn.title = changed.length ? `Changed: ${changed.join(', ')}. ${SHOW_TITLE}` : SHOW_TITLE;
  };
  dropdown(showBtn, () => [
    { head: 'Show in the view' },
    ...kinds.map((k): MenuItem => ({ label: k.label, title: k.title, checked: k.get, run: () => { k.set(!k.get()); syncShow(); } })),
    'sep',
    { label: 'Wireframe', title: 'Draw brushes as wireframe', checked: wireframe.get, run: () => wireframe.set(!wireframe.get()) },
    'sep',
    { label: 'Show all', run: () => { for (const k of kinds) k.set(true); syncShow(); } },
    { label: 'Back to the defaults', run: () => { kinds.forEach((k, i) => k.set(defaults[i])); syncShow(); } },
  ], { align: 'right', label: 'Show' });
  editor.on('document', syncShow);
  syncShow();

  // Lighting and Audio: icon buttons, labelled in wide windows.
  const iconToggle = (d: string, label: string, title: string) =>
    h('button.tb-icon', { title }, barIcon(d), h('span.tb-label', {}, label));
  const lightBtn = iconToggle(SUN, 'Lighting', 'Lighting preview: sun with shadows, ambient and light entities (L)');
  const syncLight = () => lightBtn.classList.toggle('active', !!window.__editor?.lighting?.enabled);
  lightBtn.addEventListener('click', () => { window.__editor.lighting.setEnabled(!window.__editor.lighting.enabled); editor.emit('lighting'); });
  editor.on('lighting', syncLight);
  syncLight();

  const audioBtn = iconToggle(SPEAKER_OFF, 'Audio', 'Hear the map: soundscapes where the camera looks, and local sounds');
  const syncAudio = () => {
    audioBtn.classList.toggle('active', audio.enabled);
    audioBtn.querySelector('svg')!.replaceWith(barIcon(audio.enabled ? SPEAKER_ON : SPEAKER_OFF));
  };
  audioBtn.addEventListener('click', async () => { await audio.setEnabled(!audio.enabled); syncAudio(); });
  document.addEventListener('she-audio', syncAudio);

  const compileBtn = h('button.primary.tb-compile', { onclick: () => hooks.compile(), title: 'Compile the map and run it in Lambda Wars (F9)' }, '▶ Compile & test');

  bar.append(
    h('div.brand', { title: 'Simple Hammer Editor' }, h('span.brand-mark', {}, h('img', { src: '/lambdawars-wordmark.png', alt: 'Lambda Wars', width: 123, height: 22 })), h('span.brand-sub', {}, 'Map editor')),
    fileBtn,
    fileInput,
    mapBtn,
    mountChecklistChip(editor),
    h('div.spacer'),
    viewSwitch(editor),
    showBtn,
    lightBtn,
    audioBtn,
    compileBtn,
  );

  // A map in the address opens straight away; without one the editor starts on the start screen, unless scripts
  // skip it (start=skip), which opens the first map in maps/.
  const params = new URL(location.href).searchParams;
  const wanted = params.get('map');
  if (wanted) void openMap(wanted);
  else if (params.get('start') === 'skip') {
    void fetchMaps().then((maps) => {
      const first = maps.find((m) => m.id.startsWith('repo:'))?.id;
      if (first) void openMap(first);
    });
  }
  return { newMap, openFile, openMap, busy };
}

/** View: 3D · Top · Quad. T still switches between 3D and Top; Quad is remembered (prefs.ts). */
function viewSwitch(editor: Editor): HTMLElement {
  const modes = [['3d', '3D', 'Perspective 3D view (T switches to Top)'], ['top', 'Top', 'Orthographic top-down view (T)'],
    ['quad', 'Quad', 'Camera, Top, Front and Side at once, as in Hammer (Shift+Z maximises the pane under the mouse)']] as const;
  const buttons = modes.map(([mode, label, title]) => {
    const b = h('button', { title }, label);
    b.dataset.layout = mode;
    b.addEventListener('click', () => editor.setLayout(mode));
    return b;
  });
  const sync = () => buttons.forEach((b) => b.classList.toggle('active', b.dataset.layout === editor.layout));
  editor.on('view', sync);
  sync();
  return h('div.view-seg', {}, h('span.view-seg-label', {}, 'View'), ...buttons);
}
