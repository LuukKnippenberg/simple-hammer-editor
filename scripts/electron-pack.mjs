// Spike: packages the editor as a folder app (out/Simple Hammer Editor-win32-x64/) that runs without Vite.
// 1. vite build -> dist/ (the page). 2. the standalone server bundled into one ESM file (no node_modules needed).
// 3. stage main.mjs + server + dist, 4. @electron/packager with content/ and the example maps as resources/project.
// resources/project is read only: the app writes to %APPDATA% and Documents (see electron/main.mjs).
import { build } from 'vite';
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { root } from './browser.mjs';

const stage = join(root, '.electron-app');
rmSync(stage, { recursive: true, force: true });
await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn', build: { outDir: join(stage, 'dist') } });
await build({
  root, configFile: false, logLevel: 'warn',
  ssr: { noExternal: true },
  build: { ssr: join(root, 'server', 'standalone.ts'), outDir: join(stage, 'server'), target: 'node22', emptyOutDir: true,
    rollupOptions: { output: { format: 'es', entryFileNames: 'standalone.mjs' } } },
});
cpSync(join(root, 'electron', 'main.mjs'), join(stage, 'main.mjs'));
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'simple-hammer-editor', version: '0.1.0', type: 'module', main: 'main.mjs' }));

// The editor's own files: the bundled blends and the example maps. Only files git tracks, so local maps and a
// developer's editor.config.json (with their paths) stay out of the build.
const project = join(root, '.electron-project', 'project');
rmSync(project, { recursive: true, force: true });
mkdirSync(project, { recursive: true });
const tracked = execFileSync('git', ['ls-files', '-z', 'content', 'maps'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
for (const rel of tracked) {
  mkdirSync(dirname(join(project, rel)), { recursive: true });
  cpSync(join(root, rel), join(project, rel));
}

const [out] = await packager({
  dir: stage, out: join(root, 'out'), overwrite: true, asar: true, platform: 'win32', arch: 'x64',
  name: 'Simple Hammer Editor', executableName: 'simple-hammer-editor', extraResource: [project], prune: false,
  electronVersion: (await import('electron/package.json', { with: { type: 'json' } })).default.version,
});
console.log(out);
