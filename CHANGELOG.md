# Changelog

## Unreleased

### Added
- Added the license texts of the editor and the libraries it uses to the desktop app
- Added an upload script that puts the desktop app on Steam as a tool next to Lambda Wars

### Changed
- The packaged desktop app's folder is now called Lambda Wars Level Editor
- The desktop app ships only the Sofia and Garden District examples, so your maps folder no longer fills with test maps on first start
- The desktop app is about 110 MB smaller on disk
- The editor now opens in Quad view until you pick another view

### Fixed
- Fixed the example maps in the desktop app showing the time of the build or first start instead of when they were last changed

## 0.2.0 - 2026-12-02

### Added
- Added a desktop app build that runs without Node or a dev server:
  - your maps go to Documents\Simple Hammer Editor\maps, and settings, autosaves and blends to %APPDATA%\Simple Hammer Editor, so an update never touches them
  - settings, recent maps and thumbnails are kept between starts
  - starting it a second time brings the open window forward
