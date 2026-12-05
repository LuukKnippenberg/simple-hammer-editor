// Packages the editor as a folder app (out/Lambda Wars Level Editor/) that runs without Vite.
// 1. vite build -> dist/ (the page). 2. the standalone server bundled into one ESM file (no node_modules needed).
// 3. stage main.mjs, preload.cjs + server + dist, 4. @electron/packager with the files release/manifest.json lists as
// resources/project (example maps, bundled blends) and resources/licenses. 5. release-check.mjs checks the result.
// resources/project is read only: the app writes to %APPDATA% and Documents (see electron/main.mjs).
// RELEASE=1 refuses listed files that differ from the commit (for builds that get uploaded).
import { build } from 'vite';
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { root } from './browser.mjs';
import { APP_DIR, RUNTIME_LIST, checkRelease, contentsDiff, droppedLocale, manifest, projectFiles } from './release-check.mjs';

// Check the manifest first: a listed file that is missing fails before the slow steps.
const { files, unmatched, dirty } = projectFiles();
if (unmatched.length) throw new Error(`release/manifest.json: no tracked file matches ${unmatched.join(', ')}`);
if (dirty.length) {
  const msg = `listed files differ from the commit: ${dirty.join(', ')}`;
  if (process.env.RELEASE) throw new Error(msg);
  console.warn(`warning: ${msg}`);
}

const stage = join(root, '.electron-app');
rmSync(stage, { recursive: true, force: true });
await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn', build: { outDir: join(stage, 'dist') } });
await build({
  // publicDir: false, or Vite copies public/ next to the server bundle as well.
  root, configFile: false, logLevel: 'warn', publicDir: false,
  ssr: { noExternal: true },
  build: { ssr: join(root, 'server', 'standalone.ts'), outDir: join(stage, 'server'), target: 'node22', emptyOutDir: true,
    rollupOptions: { output: { format: 'es', entryFileNames: 'standalone.mjs' } } },
});
cpSync(join(root, 'electron', 'main.mjs'), join(stage, 'main.mjs'));
cpSync(join(root, 'electron', 'preload.cjs'), join(stage, 'preload.cjs'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'simple-hammer-editor', version, type: 'module', main: 'main.mjs' }));

// The editor's own files, as the manifest lists them. Only files git tracks, so local maps and a developer's
// editor.config.json (with their paths) stay out of the build.
// Each file gets the time of the last commit that changed it: Recent shows a map's file time, and a checkout or a
// copy would make that the build's time. A file changed since its commit keeps its own time.
const committedAt = (rel) => Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', rel], { cwd: root, encoding: 'utf8' }).trim());
const extra = join(root, '.electron-project');
rmSync(extra, { recursive: true, force: true });
for (const rel of files) {
  const to = join(extra, 'project', rel);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(join(root, rel), to, { preserveTimestamps: true });
  if (!dirty.includes(rel)) utimesSync(to, committedAt(rel), committedAt(rel));
}
mkdirSync(join(extra, 'licenses'), { recursive: true });
for (const [name, from] of Object.entries(manifest.licenses)) cpSync(join(root, from), join(extra, 'licenses', name));

/** Lists the Electron download (for release-check) and drops the Chromium locales the manifest doesn't keep. */
const electronFiles = ({ buildPath }) => {
  const list = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else list.push(relative(buildPath, join(d, e.name)).split(sep).join('/'));
    }
  };
  walk(buildPath);
  mkdirSync(dirname(RUNTIME_LIST), { recursive: true });
  writeFileSync(RUNTIME_LIST, JSON.stringify(list, null, 1));
  for (const rel of list) if (droppedLocale(rel)) rmSync(join(buildPath, rel));
};

// The packager writes `<name>-win32-x64` into its own folder; the result is then moved to APP_DIR.
const packagerOut = join(root, 'out', '.packager');
rmSync(packagerOut, { recursive: true, force: true });
const [packed] = await packager({
  dir: stage, out: packagerOut, overwrite: true, asar: true, platform: 'win32', arch: 'x64',
  name: 'Simple Hammer Editor', executableName: 'simple-hammer-editor', prune: false,
  extraResource: [join(extra, 'project'), join(extra, 'licenses')], afterExtract: [electronFiles],
  electronVersion: (await import('electron/package.json', { with: { type: 'json' } })).default.version,
});
const out = APP_DIR;
rmSync(out, { recursive: true, force: true });
renameSync(packed, out);
rmSync(packagerOut, { recursive: true, force: true });
console.log(out);

const { errors, listing, sizes } = checkRelease(out);
console.log(`${(sizes.total / 1024 / 1024).toFixed(1)} MB; changes since release/contents.txt:`);
for (const l of contentsDiff(listing)) console.log('  ' + l);
for (const e of errors) console.error('FAIL ' + e);
if (errors.length) process.exit(1);
