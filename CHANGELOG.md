# Changelog

## Unreleased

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
