// Uploads the desktop app to Steam: tool app 5800060, depot 5800061 (Windows), with steamcmd.
//   npm run steam:build -- --user <account>           pack (RELEASE=1), then upload
//   npm run steam:build -- --user <account> --preview steamcmd checks the build and lists what it holds, uploads nothing
//   ... --no-pack            upload out/Lambda Wars Level Editor as it is (after release:check passes)
//   ... --setlive <branch>   set the build live on that beta branch; `default` only in Steamworks (Builds tab)
//   ... --dry-run            write the build file and print the steamcmd command, run nothing
//   ... --allow-dirty        upload from a working tree with uncommitted changes (normally refused)
// steamcmd comes from the Steamworks SDK (tools/ContentBuilder/builder/steamcmd.exe): --steamcmd <path>, STEAMCMD,
// or on PATH. The account is --user or STEAM_USER. steamcmd asks for the password and Steam Guard code itself; nothing
// is stored here. The build file and steamcmd's logs go to .steam-build/ (ignored by git).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { APP_DIR, checkRelease } from './release-check.mjs';
import { root } from './browser.mjs';

export const APP_ID = 5800060;
export const DEPOT_ID = 5800061;
const EXE = 'simple-hammer-editor.exe';

const { values: opt } = parseArgs({
  options: {
    user: { type: 'string' },
    steamcmd: { type: 'string' },
    setlive: { type: 'string' },
    preview: { type: 'boolean' },
    'no-pack': { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    'allow-dirty': { type: 'boolean' },
  },
});

const fail = (msg) => {
  console.error(`steam:build: ${msg}`);
  process.exit(1);
};
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const user = opt.user ?? process.env.STEAM_USER;
if (!user && !opt['dry-run']) fail('name the Steam partner account: --user <account> (or set STEAM_USER)');
if (opt.setlive === 'default') fail("Steam doesn't let a build script set the default branch live; do that on the Builds tab");
if (opt.setlive && !/^[\w-]+$/.test(opt.setlive)) fail(`not a branch name: ${opt.setlive}`);

// A build that players get has to come from a commit, so it can be rebuilt and its build number means something.
const dirty = git('status', '--porcelain', '--untracked-files=no');
const upload = !opt.preview && !opt['dry-run'];
if (dirty && upload && !opt['allow-dirty']) fail(`uncommitted changes; commit them first (or --allow-dirty):\n${dirty}`);

if (!opt['no-pack']) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'electron-pack.mjs')], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...(opt['allow-dirty'] ? {} : { RELEASE: '1' }) },
  });
  if (r.status !== 0) fail('packing failed');
} else {
  if (!existsSync(join(APP_DIR, EXE))) fail(`${APP_DIR} has no ${EXE}; run npm run electron:pack first`);
  const { errors } = checkRelease(APP_DIR);
  if (errors.length) fail(`release:check failed:\n  ${errors.join('\n  ')}`);
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const desc = `${version} (build ${git('rev-list', '--count', 'HEAD')}) ${git('rev-parse', '--short', 'HEAD')}${dirty ? ' dirty' : ''}`;

// Forward slashes: steamcmd reads the file as KeyValues, where a backslash can start an escape (\r in C:\repos).
const out = join(root, '.steam-build');
mkdirSync(out, { recursive: true });
const vdfPath = (p) => relative(out, p).split('\\').join('/');
const appBuild = join(out, `app_build_${APP_ID}.vdf`);
writeFileSync(appBuild, `"AppBuild"
{
\t"AppID" "${APP_ID}"
\t"Desc" "${desc}"
\t"Preview" "${opt.preview ? 1 : 0}"
${opt.setlive ? `\t"SetLive" "${opt.setlive}"\n` : ''}\t"ContentRoot" "${vdfPath(APP_DIR)}"
\t"BuildOutput" "output"
\t"Depots"
\t{
\t\t"${DEPOT_ID}"
\t\t{
\t\t\t"FileMapping"
\t\t\t{
\t\t\t\t"LocalPath" "*"
\t\t\t\t"DepotPath" "."
\t\t\t\t"Recursive" "1"
\t\t\t}
\t\t}
\t}
}
`);

const steamcmd = opt.steamcmd ?? process.env.STEAMCMD ?? 'steamcmd';
const args = ['+login', user ?? '<account>', '+run_app_build', appBuild, '+quit'];
console.log(`\nBuild ${desc}${opt.preview ? ' (preview: nothing is uploaded)' : ''}${opt.setlive ? `, live on ${opt.setlive}` : ''}`);
console.log(`  ${appBuild}`);
console.log(`  ${steamcmd} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
if (opt['dry-run']) process.exit(0);

const r = spawnSync(steamcmd, args, { stdio: 'inherit' });
if (r.error?.code === 'ENOENT') {
  fail(`steamcmd not found (${steamcmd}). It's in the Steamworks SDK: tools/ContentBuilder/builder/steamcmd.exe. ` +
    'Pass --steamcmd <path> or set STEAMCMD.');
}
if (r.status !== 0) fail(`steamcmd exited with ${r.status}; logs are in ${join(out, 'output')}`);
console.log(opt.preview ? '\nPreview done.' : `\nUploaded. Set it live on the Builds tab: https://partner.steamgames.com/apps/builds/${APP_ID}`);
