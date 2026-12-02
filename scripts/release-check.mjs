// What the desktop app ships: release/manifest.json is the allow-list (see release/README.md). electron-pack.mjs
// stages from it; this script checks a packed app against it and lists what changed since the last release.
//   npm run release:check              check out/Lambda Wars Level Editor, print the change list
//   npm run release:check -- --update  also rewrite release/contents.txt (done in the release commit)
// Exits non-zero when the package holds a file the manifest doesn't list, a listed file is missing, a part is over
// its budget, or a start-screen example isn't shipped.
import { getRawHeader } from '@electron/asar';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The packed app. Its folder name is what Steam installs it as (the depot's root holds its contents). */
export const APP_DIR = join(root, 'out', 'Lambda Wars Level Editor');
/** Files of the Electron download, written by electron-pack.mjs when it unpacks Electron. */
export const RUNTIME_LIST = join(root, 'out', 'electron-runtime.json');
const CONTENTS = join(root, 'release', 'contents.txt');
const EXE = 'simple-hammer-editor.exe';
const MB = 1024 * 1024;

export const manifest = JSON.parse(readFileSync(join(root, 'release', 'manifest.json'), 'utf8'));

/** `*` matches inside one folder, `**` across folders. */
const globRe = (glob) => new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*') + '$');
const matcher = (globs) => globs.map((g) => ({ glob: g, re: globRe(g) }));

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

/**
 * The project files to ship (paths relative to the repo): tracked files matching `manifest.project`. Untracked or
 * ignored files never match, so local maps and editor.config.json stay out. `dirty` lists matches that differ from
 * the commit, `unmatched` the patterns that match no tracked file.
 */
export function projectFiles() {
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
  const pats = matcher(manifest.project);
  const files = tracked.filter((f) => pats.some((p) => p.re.test(f)));
  const unmatched = pats.filter((p) => !files.some((f) => p.re.test(f))).map((p) => p.glob);
  const dirty = files.length ? git('status', '--porcelain', '-z', '--', ...files).split('\0').filter(Boolean).map((l) => l.slice(3)) : [];
  return { files, unmatched, dirty };
}

/** Locale files Electron ships that the manifest drops. */
export const droppedLocale = (rel) => /^locales\/[^/]+\.pak$/.test(rel) && !manifest.electronLocales.includes(rel.slice(8, -4));

function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push({ path: relative(base, p).replace(/\\/g, '/'), size: statSync(p).size });
  }
  return out;
}

function asarFiles(archive) {
  const out = [];
  const visit = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (child.files) visit(child, `${prefix}${name}/`);
      else out.push({ path: prefix + name, size: child.size ?? 0 });
    }
  };
  visit(getRawHeader(archive).header, '');
  return out;
}

/** Hashed build names (index-C93ciHEe.js) as `*`, so the listing only changes when the contents do. */
const stable = (path) => path.replace(/-[\w-]{8}(\.(js|css))$/, '-*$1');

/** Checks the packed app. Returns { errors, listing } (listing: [{ path, size }] for contents.txt). */
export function checkRelease(appDir = APP_DIR) {
  const errors = [];
  if (!existsSync(appDir)) return { errors: [`no packed app at ${appDir}: run npm run electron:pack`], listing: [] };
  if (!existsSync(RUNTIME_LIST)) return { errors: [`no ${relative(root, RUNTIME_LIST)}: run npm run electron:pack`], listing: [] };
  const runtime = new Set(JSON.parse(readFileSync(RUNTIME_LIST, 'utf8')).map((f) => (f === 'electron.exe' ? EXE : f)));
  runtime.delete('resources/default_app.asar');
  const { files: project } = projectFiles();
  const projectSet = new Set(project);
  const licenses = new Set(Object.keys(manifest.licenses));
  const appPats = matcher(manifest.app);

  const listing = [];
  const sizes = { app: 0, project: 0, total: 0 };
  const seen = { project: new Set(), licenses: new Set(), app: new Set() };
  for (const f of walk(appDir)) {
    sizes.total += f.size;
    listing.push(f);
    if (f.path === 'resources/app.asar') {
      sizes.app = f.size;
      for (const a of asarFiles(join(appDir, f.path))) {
        listing.push({ path: `resources/app.asar/${a.path}`, size: a.size });
        const hit = appPats.find((p) => p.re.test(a.path));
        if (hit) seen.app.add(hit.glob);
        else errors.push(`not in the manifest (app): ${a.path}`);
      }
    } else if (f.path.startsWith('resources/project/')) {
      sizes.project += f.size;
      const rel = f.path.slice('resources/project/'.length);
      if (projectSet.has(rel)) seen.project.add(rel);
      else errors.push(`not in the manifest (project): ${rel}`);
    } else if (f.path.startsWith('resources/licenses/')) {
      const rel = f.path.slice('resources/licenses/'.length);
      if (licenses.has(rel)) seen.licenses.add(rel);
      else errors.push(`not in the manifest (licenses): ${rel}`);
    } else if (!runtime.has(f.path) || droppedLocale(f.path)) {
      errors.push(`not in the manifest or Electron: ${f.path}`);
    }
  }
  for (const g of manifest.app) if (!seen.app.has(g)) errors.push(`missing from the package (app): ${g}`);
  for (const p of project) if (!seen.project.has(p)) errors.push(`missing from the package (project): ${p}`);
  for (const l of licenses) if (!seen.licenses.has(l)) errors.push(`missing from the package (licenses): ${l}`);
  for (const p of projectFiles().unmatched) errors.push(`matches no tracked file (project): ${p}`);
  for (const [part, mb] of Object.entries(manifest.budgetMB)) {
    if (sizes[part] > mb * MB) errors.push(`over budget: ${part} is ${(sizes[part] / MB).toFixed(1)} MB, budget ${mb} MB`);
  }
  // The start screen offers these maps; an example missing from the release would just not show up.
  const startScreen = readFileSync(join(root, 'src', 'ui', 'startScreen.ts'), 'utf8');
  for (const [, name] of startScreen.matchAll(/id: 'repo:([\w\-. ]+\.vmf)'/g)) {
    if (!projectSet.has(`maps/${name}`)) errors.push(`start-screen example not shipped: maps/${name}`);
  }
  listing.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { errors, listing, sizes };
}

const toText = (listing) => listing.map((f) => `${f.size}\t${stable(f.path)}`).join('\n') + '\n';
// A Windows checkout may have turned the line ends into CRLF.
const fromText = (text) => new Map(text.split(/\r?\n/).filter(Boolean).map((l) => { const [s, p] = l.split('\t'); return [p, Number(s)]; }));

/** What changed against release/contents.txt: added, removed, and files whose size moved by more than 5%. */
export function contentsDiff(listing) {
  if (!existsSync(CONTENTS)) return ['(no release/contents.txt yet: run with --update)'];
  const before = fromText(readFileSync(CONTENTS, 'utf8'));
  const after = fromText(toText(listing));
  const lines = [];
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  for (const [p, s] of after) {
    if (!before.has(p)) lines.push(`+ ${p} (${kb(s)})`);
    else if (Math.abs(s - before.get(p)) > Math.max(4096, before.get(p) * 0.05)) lines.push(`~ ${p}: ${kb(before.get(p))} -> ${kb(s)}`);
  }
  for (const [p, s] of before) if (!after.has(p)) lines.push(`- ${p} (${kb(s)})`);
  const total = (m) => [...m].filter(([p]) => !p.startsWith('resources/app.asar/')).reduce((t, [, s]) => t + s, 0);
  lines.push(`total: ${(total(before) / MB).toFixed(1)} MB -> ${(total(after) / MB).toFixed(1)} MB`);
  return lines;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { errors, listing, sizes } = checkRelease();
  if (sizes) console.log(`package: ${(sizes.total / MB).toFixed(1)} MB (app.asar ${(sizes.app / MB).toFixed(1)} MB, project ${(sizes.project / MB).toFixed(1)} MB), ${listing.length} files`);
  if (listing.length) {
    console.log('changes since release/contents.txt:');
    for (const l of contentsDiff(listing)) console.log('  ' + l);
  }
  if (listing.length && process.argv.includes('--update')) {
    writeFileSync(CONTENTS, toText(listing));
    console.log('wrote release/contents.txt');
  }
  for (const e of errors) console.error('FAIL ' + e);
  console.log(errors.length ? `${errors.length} problem(s)` : 'ok: the package matches release/manifest.json');
  process.exit(errors.length ? 1 : 0);
}
