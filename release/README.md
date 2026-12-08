# What the desktop app ships

`manifest.json` is the allow-list for the packaged app (`npm run electron:pack`). Nothing else goes in.
`npm run release:check` checks a packed app against it and fails when:

- a file in the package isn't listed (and isn't part of Electron itself);
- a listed file or pattern matches nothing;
- a part is over its size budget;
- a start-screen example map isn't listed.

| Key | Goes to | Notes |
|---|---|---|
| `app` | `resources/app.asar` | The built page (`dist/`), the bundled server, `main.mjs` and `preload.cjs`. Patterns, because Vite hashes the file names. |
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

## Uploading to Steam

The editor is Steam tool app **5800060** with one Windows depot, **5800061**. Its launch option starts
`simple-hammer-editor.exe`; `npm run electron:pack` builds the depot's contents in `out/Lambda Wars Level Editor`.

1. Get `steamcmd` from the Steamworks SDK (`tools/ContentBuilder/builder/steamcmd.exe`). Pass it with `--steamcmd <path>`,
   set `STEAMCMD`, or put it on `PATH`.
2. Commit everything. An upload from uncommitted changes is refused, so every build matches a commit.
3. Check first: `npm run steam:build -- --user <partner account> --preview`. It packs the app, and steamcmd lists what
   the build holds without uploading it.
4. Upload: `npm run steam:build -- --user <partner account>`. steamcmd asks for the password and, the first time, the
   Steam Guard code. The build's description is `<version> (build <n>) <commit>`.
5. Set it live on the [Builds tab](https://partner.steamgames.com/apps/builds/5800060). `--setlive <branch>` does it
   for a beta branch; Steam only lets you set `default` there by hand.

`--dry-run` writes the build file (`.steam-build/app_build_5800060.vdf`) and prints the steamcmd command without
running anything. steamcmd's logs go to `.steam-build/output/`.
