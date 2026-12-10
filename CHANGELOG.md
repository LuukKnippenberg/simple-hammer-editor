# Changelog

## Unreleased

## 0.4.0 - 2026-12-10

### Added
- Added hills and craters to the Ground tool: round, plateau, bluff or rough, dragged out to the size you want
- Added height levels: paint ground a whole level up or down, with cliffs that units can't climb
- Added rock faces for cliffs, like the forest maps have: four kinds of rock that follow the cliff's edge, and are fitted again when you change the ground
- Added dirt on steep slopes, for new hills and cliffs or all at once
- Added a checklist warning when units can't walk to a start, requisition point or scrap pile
- Added a checklist warning when the game's camera would end up inside a hill, with a button that fixes it
- Added mirroring to the Ground tool: what you shape or paint on one side of the map also happens on the other
- Added a Fit ground button for roads, buildings, fences and blocks: it cuts and fills the ground to them
- Added a Fit to ground switch to the road box: the ground is cut and filled to the road, again after every change
- Added ramps to the Ground tool: drag from one point to another
- Added flattening ground to a height you type or pick
- Added colours that show where units can walk while shaping ground, and contour lines
- Added a checklist warning for ground dug below the sky floor, with a button that fixes it

### Changed
- Raise, Lower, Smooth and Flatten now work for as long as you hold the mouse button, at a speed you set
- The Ground tool now has Shape and Paint tabs, a soft or hard edge, and shows height and slope under the cursor
- In the Ground tool, Ctrl does the opposite, Shift smooths and Shift + mouse wheel changes the radius
- Props, start points, powerlines, fences and other things on the ground now move along when you shape it
- The ground under roads and buildings now stays as it is while you shape, unless you turn that off
- Shaping ground is much faster on big maps

### Fixed
- Fixed roads on gentle slopes being built flat, so they sank into the ground
- Fixed holes tearing open when raising tall hills

## 0.3.0 - 2026-12-08

### Added
- Added the license texts of the editor and the libraries it uses to the desktop app
- Added an upload script that puts the desktop app on Steam as a tool next to Lambda Wars
- Added a File menu to the top bar: new, open, recent maps, save, save as, download, Sketch, Generate map and the game install
- Added a Show menu to the top bar for props, entities, decals, handles, tool and sky brushes, the grid and wireframe
- Added shortcuts: Ctrl+N new map, Ctrl+O open, Ctrl+Shift+S save as, F4 map checklist, F9 compile & test
- Added folding away the tool options card in the view
- Added closing the side panel by clicking its rail item again, to give the view the whole width

### Changed
- The packaged desktop app's folder is now called Lambda Wars Level Editor
- The desktop app ships only the Sofia and Garden District examples, so your maps folder no longer fills with test maps on first start
- The desktop app is about 110 MB smaller on disk
- The editor now opens in Quad view until you pick another view
- The top bar now fits windows down to 1024 px wide: labels get shorter, but no button disappears
- The map's name in the top bar shows unsaved changes and opens a list of recent maps
- The game install is now picked in File › Game, the Settings panel or the compile dialog
- The desktop app opens maximized the first time, then remembers its size and place
- In smaller windows the status bar, side panel and frame stats take less room
- The desktop app's Open dialog now starts in the game's map sources, or in your own maps folder when the game has none; in the browser it starts in the folder you last opened a map from

### Fixed
- Fixed top bar buttons being cut off, and out of reach, when the window was smaller than about 2500 px
- Fixed the asset finder button dropping off the status bar in narrower windows
- Fixed the example maps in the desktop app showing the time of the build or first start instead of when they were last changed

## 0.2.0 - 2026-12-02

### Added
- Added a desktop app build that runs without Node or a dev server:
  - your maps go to Documents\Simple Hammer Editor\maps, and settings, autosaves and blends to %APPDATA%\Simple Hammer Editor, so an update never touches them
  - settings, recent maps and thumbnails are kept between starts
  - starting it a second time brings the open window forward
