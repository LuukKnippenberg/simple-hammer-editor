import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { editorDirs, seedMaps } from '../server/config.ts';
import { localHost, startStandalone } from '../server/standalone.ts';
import { API_HEADER } from '../src/api.ts';

// The installed app: the editor's own files in a read-only folder, user files in two writable ones.
let tmp: string, root: string, user: string, maps: string, server: Server, port: number;

/** Every file under a folder, relative to it. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();

let rootBefore: string[];
/** When the bundled example was last changed (seconds): 1 March 2026. */
const EXAMPLE_TIME = Date.UTC(2026, 2, 1) / 1000;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'she-dirs-'));
  root = join(tmp, 'install', 'project');
  user = join(tmp, 'appdata');
  maps = join(tmp, 'documents', 'maps');
  mkdirSync(join(root, 'content', 'materials', 'she', 'blend'), { recursive: true });
  writeFileSync(join(root, 'content', 'materials', 'she', 'blend', 'bundled.vmt'), '"WorldVertexTransition" {}');
  mkdirSync(join(root, 'maps'));
  writeFileSync(join(root, 'maps', 'example.vmf'), 'versioninfo\n{\n}\n');
  writeFileSync(join(root, 'maps', 'example.sketch.json'), '{}');
  utimesSync(join(root, 'maps', 'example.vmf'), EXAMPLE_TIME, EXAMPLE_TIME);
  // No game folders: nothing is read or written outside the temp folder.
  mkdirSync(user);
  writeFileSync(join(user, 'editor.config.json'), JSON.stringify({ gameDirs: [], searchDirs: [], sdkBinDir: join(tmp, 'no-sdk') }));
  const dist = join(tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html>');
  rootBefore = files(root);
  ({ server, port } = await startStandalone({ dirs: { root, user, maps }, dist, port: 0 }));
});

afterAll(() => {
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

function call(method: string, path: string, opts: { host?: string; body?: string } = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const headers = { host: opts.host ?? `127.0.0.1:${port}`, ...(method === 'POST' ? { [API_HEADER]: '1' } : {}) };
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, text }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe('installed app: user files apart from the install', () => {
  it('copies the example maps into the empty maps folder on first start', async () => {
    expect(files(maps)).toEqual(['example.sketch.json', 'example.vmf']);
    const list = JSON.parse((await call('GET', '/api/maps')).text) as { id: string }[];
    expect(list.map((m) => m.id)).toContain('repo:example.vmf');
  });

  it('keeps the example maps’ own times, not the time of the first start', () => {
    expect(statSync(join(maps, 'example.vmf')).mtimeMs).toBe(EXAMPLE_TIME * 1000);
  });

  it('saves maps, sidecars and autosaves to the user folders', async () => {
    expect((await call('POST', '/api/map/save?name=mine.vmf', { body: 'versioninfo {}' })).status).toBe(200);
    expect((await call('POST', '/api/sketch?name=mine.sketch.json', { body: '{}' })).status).toBe(200);
    expect((await call('POST', '/api/autosave?name=mine.vmf', { body: 'versioninfo {}' })).status).toBe(200);
    expect(existsSync(join(maps, 'mine.vmf'))).toBe(true);
    expect(existsSync(join(maps, 'mine.sketch.json'))).toBe(true);
    expect(existsSync(join(user, '.autosave', 'mine.vmf'))).toBe(true);
    expect((await call('GET', '/api/map?id=repo:mine.vmf')).status).toBe(200);
  });

  it('keeps editor.config.json in the user folder', async () => {
    const sdk = join(tmp, 'sdk', 'bin');
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, 'vbsp.exe'), '');
    expect((await call('POST', '/api/setup/sdk', { body: JSON.stringify({ dir: sdk }) })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(user, 'editor.config.json'), 'utf8')).sdkBinDir).toBe(sdk.replace(/\\/g, '/'));
  });

  it('reads bundled blends, writes new ones to the user folder and leaves the bundled ones alone', async () => {
    expect((await call('GET', '/api/file?path=materials/she/blend/bundled.vmt')).status).toBe(200);
    const blend = (name: string) => JSON.stringify({ name, layers: [{ texture: 'nature/dirt01' }] });
    expect((await call('POST', '/api/blend?new=1', { body: blend('bundled') })).status).toBe(409);
    expect((await call('POST', '/api/blend', { body: blend('mine') })).status).toBe(200);
    expect(existsSync(join(user, 'content', 'materials', 'she', 'blend', 'mine.vmt'))).toBe(true);
    expect((await call('GET', '/api/file?path=materials/she/blend/mine.vmt')).status).toBe(200);
    const del = await call('POST', '/api/blend/delete', { body: JSON.stringify({ name: 'bundled' }) });
    expect(del.status).toBe(409);
    expect(del.text).toMatch(/comes with the editor/);
    expect((await call('POST', '/api/blend/rename', { body: JSON.stringify({ from: 'mine', to: 'bundled' }) })).status).toBe(409);
    expect((await call('POST', '/api/blend/delete', { body: JSON.stringify({ name: 'mine' }) })).status).toBe(200);
  });

  it('writes nothing into the install folder', () => {
    expect(files(root)).toEqual(rootBefore);
  });

  it('never seeds a maps folder that exists, even an emptied one', () => {
    const dirs = editorDirs({ root, user, maps });
    rmSync(join(maps, 'example.vmf'));
    seedMaps(dirs);
    expect(existsSync(join(maps, 'example.vmf'))).toBe(false);
  });

  it('defaults to the project folder for everything (a clone)', () => {
    expect(editorDirs('C:/repo')).toEqual({ root: 'C:/repo', user: 'C:/repo', maps: join('C:/repo', 'maps') });
  });
});

describe('installed app: host check', () => {
  it('only answers requests addressed to 127.0.0.1 or localhost on its port (DNS rebinding)', async () => {
    expect((await call('GET', '/api/config')).status).toBe(200);
    expect((await call('GET', '/api/config', { host: `localhost:${port}` })).status).toBe(200);
    for (const host of [`evil.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`]) {
      expect((await call('GET', '/api/config', { host })).status, host).toBe(421);
    }
    expect(localHost(undefined, port)).toBe(false);
  });
});
