# simple-hammer-editor

A browser-based level editor for **Lambda Wars** (Source Engine, Alien Swarm branch), built on three.js. It opens,
edits and writes Hammer `.vmf` maps, generates whole maps or parts of them (terrain, City 17 buildings, enterable
interiors, roads, points of interest, mission logic), compiles them with the Source SDK tools and the Lambda Wars
navmesh builder, and launches the game on the result. Maps stay plain VMF, so Hammer can still open them.

![The editor with a generated City 17 district: tool rail, 3D view with the lighting preview, and a selected block of buildings in the Selection panel](docs/screenshots/readme-editor.png)

## Requirements

- **Windows.** The compile tools, the navmesh builder and the game are Windows programs.
- **[Lambda Wars](https://store.steampowered.com/app/270370/)** (free on Steam), or a clone of the game repo. The
  editor reads the game's textures, models, entity definitions (FGD), sounds and unit data from your install; the
  repository doesn't ship them. The few game-derived files it does include are listed under [License](#license).
- **Alien Swarm - SDK** (free on Steam: Library › Tools), for the map compilers (`vbsp.exe`, `vvis.exe`, `vrad.exe`,
  `bspzip.exe` in `steamapps/common/Alien Swarm/bin`). Only needed for **Compile & test**; you can build and save maps
  without it.
- **[Node.js](https://nodejs.org/)** 20.19 or 22.12 and newer (24 LTS is what the editor is developed on). The
  command-line scripts under `scripts/` that import TypeScript need Node 22.7 or newer.
- A desktop browser with WebGL 2: Chrome, Edge or Firefox, in a window at least 1024 px wide. The browser test scripts drive the installed Chrome or Edge.

## Setup

```bash
git clone https://github.com/LuukKnippenberg/simple-hammer-editor.git
cd simple-hammer-editor
npm ci
npm run dev        # then open http://localhost:5190
```

The editor opens on a start screen whose **Setup** box checks the game install, the map compiler and the navmesh
builder. Each missing piece says how to get it; **Locate folder…** points the editor at the compilers and **Change
game…** picks another install.

The game and the SDK are found automatically in every Steam library (from Steam's own `libraryfolders.vdf`). If they
live somewhere else, copy `editor.config.example.json` to `editor.config.json` and set what differs. Every field is
optional, and the file is not tracked by git:

| Setting | Default | Used for |
|---|---|---|
| `install` | the Steam `Lambda Wars` install | the install maps are compiled against, copied to and launched from; its assets and entity definitions come first |
| `installs` | `lambdawars-game` and `Lambda Wars` in any Steam library | extra installs to choose from: paths, or `{ "name", "dir" }` |
| `gameDirs` | the active install, then the others | where textures and models are looked up |
| `sdkBinDir` | `Alien Swarm/bin` in any Steam library | the compile tools |
| `mod`, `searchDirs` | `lambdawars`; `lambdawars`, `swarm`, `swarm_base`, `platform` | the mod folder and its search paths (`GameInfo.txt` order); only for another Alien Swarm mod |

**File › Game** (or the Game install row in the Settings panel) switches between installs (for example the Steam install and a dev clone). It
saves the choice to `editor.config.json` and reloads, keeping unsaved work as an autosave.

### Where the editor writes

- `maps/` in this folder: saved maps and their `.sketch.json` and `.mission.json` files. The game's own `mapsrc/` is
  read, never written.
- `.autosave/` and `.compile/` in this folder: autosaves, and the compile's working copies and logs.
- `content/materials/she/blend/`: blend materials made in the material blender.
- The active game install, on **Compile & test**: the BSP, navmesh and mission list entry go into
  `lambdawars/maps/`, and the navmesh build writes `lambdawars/cfg/she_navbuild.cfg`.

## Known limits

- **It is a local tool, not a website.** The editor needs its dev server (`npm run dev`): it serves the game's files
  and runs the compilers. `npm run build` makes a bundle in `dist/`, but that bundle can't load maps, assets or
  compile on its own, because the server routes (`/api/…`) only exist in the dev server.
- The dev server listens on `localhost` only. Don't start it with `--host`: anyone who can reach it could write maps
  and run the compilers.
- Only one Lambda Wars can run at a time; close the game before **Compile & test** launches it again.
- Lambda Wars maps are HDR only, and vbsp has map-wide limits (t-junctions, vertices) that big generated cities can
  reach: see [compiling.md](docs/compiling.md#engine-limits-to-know).
- The frame stats box shows "∞" for triangles in some views.

## License

The editor's code is under the [MIT License](LICENSE). It covers this repository's own work only, not the game
content it reads or the files listed below. The npm dependencies are MIT
(three.js, three-mesh-bvh, Vite, Vitest) and Apache-2.0 (TypeScript, playwright-core). Lambda Wars, Half-Life 2
and Alien Swarm content belongs to its owners; the editor reads textures, models and sounds from your own install and
doesn't ship them. The repository does include the Lambda Wars wordmark (`public/lambdawars-wordmark.png`), the source of
`maps/hlw_City16.vmf` (made by the editor's author for the game, which ships it; used by the tests), unit and
ability tables generated from the game's Python (`src/lw/unitCatalog.ts`, `src/lw/gameAbilities.ts`), and
screenshots of the game and the editor in `docs/screenshots/`.

## Workflow

1. **Open or start a map.** The editor opens on a start screen: new map, examples (opened as a copy), recent maps
   from `maps/` and the game's `mapsrc/`, a setup check of the game and the compile tools, and an offer to recover
   autosaved work. **New** opens a four-step wizard: mode (*Annihilation*, *Overrun*, *Singleplayer mission* or
   *Empty*), size and ground, start from (template layout, sketch or empty ground) and the name.
2. **Lay it out.** Draw the map from above with **✎ Sketch** (height levels, surfaces, buildings, markers, points
   of interest, free streets and areas), or paint a coarse layout in **⚙ Generate map**. Both build a complete map
   you can keep editing, and the sketch is saved with the map so it can be redrawn and regenerated.
3. **Edit it.** Block out brushes, paint materials, place entities and props, sculpt and paint terrain. The
   **Generate** menu (G) adds buildings, building blocks, interior buildings, roads, powerlines, fences, points of
   interest and stairs, and keeps their settings so they can be changed and regenerated later.
4. **Script it.** Place Lambda Wars kits (capture points, starts, unit groups, attack waves), wire entity outputs,
   and build a mission as a flowchart of stages, objectives and conditions in the **Mission** panel. Add camera
   shots, flybys and atmosphere in the **Cinema** panel, soundscapes and local sounds with the Sound tool.
5. **Compile and play.** **▶ Compile & test** checks the map (and offers fixes), runs vbsp, vvis and vrad, builds
   the navmesh in a hidden dedicated server, installs the BSP into the game and launches Lambda Wars on it.
6. **Save** (Ctrl+S) writes to `maps/`. The game's own `mapsrc/` is never overwritten.

![The Sketch dialog: buildings, trees, markers and the map's options](docs/screenshots/readme-sketch.png)

## The screen

- **Top bar**: the **File** menu (new, open, recent maps, start screen, save, save as, download, Sketch, Generate
  map, the game install), the open map's name (a menu of recent and other maps), the map checklist chip, the View
  switch (3D, Top, Quad), **Show** (props, entities, decals, handles, tool and sky brushes, grid, wireframe), the
  lighting and audio previews and **Compile & test**. In narrower windows the labels shorten; every control stays.
- **Tool rail** (left): the tools below, the Generate menu, gizmo modes, grid size, undo, redo and the shortcut list.
- **Viewport**: the 3D or top view, with the tool's options in the top-left corner and frame stats in the top
  right. The status bar names what is under the cursor.
- **Panels** (right): Selection (the inspector, entity outputs and generator settings), Materials, Entities, POI,
  Mission, Cinema, Logic (the I/O graph), Map (document, history, lighting, outliner) and Settings (sky, sun, fog, exposure,
  colour correction and other map-wide settings). Panels follow the tool in use; the pin keeps one open.
- **Status bar** (bottom): the map name, a save reminder after 20 minutes of unsaved changes, the camera, grid and
  what is under the cursor.

| Tool | Key | Use |
|---|---|---|
| Select | 1 or Q | click, Shift+click and box select; move, rotate and resize with the gizmo |
| Block | 2 | drag on a surface to make a brush (box, cylinder, cone, dome) |
| Paint | 3 | click a face to apply the material; Shift: whole brush, Ctrl: pick the material |
| Entity | 4 | place the class chosen in the Entities panel |
| Lambda Wars kit | 5 | place the kit chosen in the Mission panel |
| Decal | 6 | place decals and overlays |
| Ground | 8 | hold to raise, lower, smooth or flatten terrain, place hills, paint height levels with rock cliffs, drag ramps, paint textures, mirrored if you like; Ctrl: opposite, Shift: smooth, Shift+wheel: radius |
| Sound | 0 | soundscape zones and local sounds |
| Cinema | C | camera paths, particles and screens |

## Keyboard and mouse

Press **?** in the editor for this list.

| Input | Action |
|---|---|
| Right drag | look around; while held, W A S D fly, E or Space up, Q down (Shift: faster) |
| Arrow keys | fly |
| Middle drag | pan |
| Alt + left drag | orbit round the point under the cursor |
| Wheel | zoom towards the cursor |
| T | top view on or off (right drag pans, wheel zooms) |
| F | frame the selection (the whole map when nothing is selected) |
| Click, Shift+click, drag on empty space | select, add to the selection, box select |
| Esc | clear the selection |
| Shift+1 to 4 | select objects, faces, edges or vertices |
| W, E, R | gizmo: move, rotate in steps (Shift: free), resize |
| Hold V + drag | snap move: drop a corner, edge or face of the selection onto another (Shift: one axis, Ctrl: keep height, Esc cancels) |
| X | in face mode: extrude the selected faces |
| Ctrl+C, Ctrl+V | copy, paste at the cursor |
| Ctrl+D, Delete | duplicate, delete |
| Ctrl+T | turn the selected brushes into a `trigger_once` |
| Ctrl+Z, Ctrl+Y (or Ctrl+Shift+Z) | undo, redo |
| H, U | hide the selection, unhide all (editor only) |
| [ and ] | grid size |
| , and . | rotate entities 15° (Shift: 90°); turn a selected POI or block of buildings a quarter turn |
| G | Generate menu: 1 to 8 pick a generator, Enter repeats the last, Esc or G closes |
| 7, 9, P | start a road, a powerline, a point of interest |
| Enter, Esc | while generating: done, one step back; drawing a road or powerline: build, cancel |
| Backspace | drawing a road, powerline or stairs: take back the last point |
| Shift + drag | placing a building, block or house: a square footprint |
| L | lighting preview on or off |
| M, PageUp, PageDown | mission objectives in the viewport, previous and next objective |
| Alt+1 to 9, Alt+P | open a panel (the open panel's key, or a click on its rail item, closes the panel column), pin the panel |
| Ctrl+S, Ctrl+Shift+S | save, save as |
| Ctrl+N, Ctrl+O | new map (desktop app), open a `.vmf` |
| F4 | map checklist |
| F9 | compile & test |
| ? | shortcut list |

## Documentation

Reference for every part of the editor is in [docs/](docs/README.md):

- [Editing maps](docs/editing.md): files, viewport, tools, panels, entity I/O, map settings, the Generate menu
- [Compiling and testing in game](docs/compiling.md): checks, the compile pipeline, navmesh, engine limits
- [Missions](docs/mission.md): kits, unit types, the mission flowchart
- [Ambient and local sound](docs/audio.md) and [cinematics](docs/cinematics.md)
- Generators: [whole maps (Sketch, Generate map)](docs/generators/maps.md),
  [buildings](docs/generators/buildings.md), [simple interior buildings](docs/generators/interior-buildings.md),
  [interior buildings with rooms](docs/generators/rooms.md),
  [roads and powerlines](docs/generators/roads-powerlines.md), [fences](docs/generators/fences.md),
  [points of interest](docs/generators/points-of-interest.md)
- [Example maps](docs/example-maps.md): the Sofia, Civil Protection and Garden District missions
- [Development](docs/development.md): tests, scripts, dev-server port, source layout
- [Contributing](CONTRIBUTING.md): branches, and how to get a change in

```bash
npm test             # unit tests
npm run typecheck
```
