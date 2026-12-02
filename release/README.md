# What the desktop app ships

`manifest.json` is the allow-list for the packaged app (`npm run electron:pack`). Nothing else goes in.
`npm run release:check` checks a packed app against it and fails when:

- a file in the package isn't listed (and isn't part of Electron itself);
- a listed file or pattern matches nothing;
- a part is over its size budget;
- a start-screen example map isn't listed.

| Key | Goes to | Notes |
|---|---|---|
| `app` | `resources/app.asar` | The built page (`dist/`), the bundled server and `main.mjs`. Patterns, because Vite hashes the file names. |
| `project` | `resources/project` (read only) | Example maps and bundled blends. **Only files git tracks**, so local maps and `editor.config.json` can't slip in. On first start the app copies `maps/` to `Documents\Simple Hammer Editor\maps`. |
| `licenses` | `resources/licenses/<name>` | License texts for the editor and the libraries bundled into `dist/`. |
| `electronLocales` | `locales/` | Chromium UI languages kept; the other 54 (about 50 MB) are dropped. |
| `budgetMB` | | Size limits for `app`, `project` and the whole folder. |

## Adding something to the release

- **A new example map:** add it to `EXAMPLES` in `src/ui/startScreen.ts`, list the `.vmf` and its `.sketch.json` and
  `.mission.json` here, and give it a `!maps/<name>.*` line in `.gitignore`.
- **A test or demo map:** commit it as usual (`.gitignore` whitelist). Don't list it here; it stays in the repo for
  tests, scripts and docs.
- **A new kind of built file** (an image or font Vite emits): `release:check` names it; add a pattern under `app`.

## Contents listing

`contents.txt` is the package's file list with sizes, as of the last release (hashed file names shown as `*`).
`npm run release:check` prints what changed since then. The release commit runs `npm run release:check -- --update`,
so the diff of `contents.txt` in that commit shows what changed in the package.
