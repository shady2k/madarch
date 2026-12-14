import { browserSession } from './browser-session.js';
import { collectStartup } from './startup-trace-collector.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { seedStarterSet } from '../src/knowledge/seed.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

async function freePort(): Promise<number> {
  return await new Promise((answer) => {
    const listener = createServer();
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      if (typeof address !== 'object' || address === null) throw new Error('the listener answered no port');
      listener.close(() => answer(address.port));
    });
  });
}

test('madarch start refuses invalid manifests before its wiki listens, printing every full path and line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-manifest-start-')); roots.push(root);
  const home = join(root, 'products');
  const product = join(home, 'sample'); mkdirSync(product, { recursive: true });
  writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: sample\nname: sample\n');
  seedStarterSet(product);
  const kinds = join(product, 'madarch', 'catalog.yaml');
  const workflows = join(product, 'madarch', 'workflows.yaml');
  writeFileSync(kinds, 'groups: [\n');
  writeFileSync(workflows, 'workflows: [\n');
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' };
  for (const args of [['init', '--quiet'], ['add', '.'], ['commit', '--quiet', '-m', 'fixture']]) {
    const result = Bun.spawnSync(['git', ...args], { cwd: product, env: gitEnv });
    expect(result.exitCode).toBe(0);
  }
  const app = join(root, 'app'); mkdirSync(join(app, 'dist'), { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { build: 'true' } }));
  writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>Fixture wiki</title>');
  const port = await freePort();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'scripts', 'madarch.ts'), 'start', '--home', home, '--port', String(port)], {
    env: { ...process.env, MADARCH_HOME: root, MADARCH_APP: app }, stdout: 'pipe', stderr: 'pipe',
  });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(code).not.toBe(0);
  const said = out + err;
  expect(said).toMatch(new RegExp(kinds.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\d+:'));
  expect(said).toMatch(new RegExp(workflows.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\d+:'));
  await expect(fetch(`http://127.0.0.1:${port}/products/sample/api/status`)).rejects.toThrow();
}, 120_000);


test('daemon publishes and refreshes a never-filled catalogue while content remains unfilled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-manifest-live-')); roots.push(root);
  const home = join(root, 'products');
  const product = join(home, 'sample'); mkdirSync(join(product, 'madarch'), { recursive: true });
  writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: sample\nname: sample\n');
  const kinds = join(product, 'madarch', 'catalog.yaml');
  writeFileSync(kinds, '{}\n');
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' };
  for (const args of [['init', '--quiet'], ['add', '.'], ['commit', '--quiet', '-m', 'fixture']]) {
    expect(Bun.spawnSync(['git', ...args], { cwd: product, env: gitEnv }).exitCode).toBe(0);
  }
  const app = join(root, 'app'); mkdirSync(app); writeFileSync(join(app, 'index.html'), '<!doctype html><title>Fixture</title>');
  const lockPath = join(home, '.madarch', 'knowledge', 'sample', 'graph', 'pgdata.lock');
  const lock = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures', 'startup-trace-lock.ts'), lockPath], { env: { ...process.env }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const lockReader = lock.stdout.getReader();
  expect(new TextDecoder().decode((await lockReader.read()).value)).toContain('locked');
  let released = false;
  async function releaseLock(): Promise<void> {
    if (released) return; released = true; lock.stdin.write('release\n'); lock.stdin.end();
    expect(await lock.exited).toBe(0);
  }
  const port = await freePort();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'scripts', 'madarch.ts'), 'daemon-serve', '--home', home, '--port', String(port)], {
    env: { ...process.env, MADARCH_HOME: root, MADARCH_APP_DIST: app, MADARCH_STARTUP_TIMING: '1', MADARCH_TRACE: 'on' }, stdout: 'pipe', stderr: 'pipe',
  });
  let diagnostics = '';
  const errors = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) diagnostics += decoder.decode(chunk, { stream: true });
    return diagnostics;
  })();
  const output = new Response(child.stdout).text();
  const origin = `http://127.0.0.1:${port}`;
  const base = '/products/sample/api';
  async function until(read: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try { if (await read()) return; } catch { /* listener or next publication not ready */ }
      if (child.exitCode !== null) throw new Error(await errors);
      await Bun.sleep(100);
    }
    throw new Error(`daemon catalogue did not reach the expected publication: ${diagnostics}`);
  }
  try {
    await until(async () => (await fetch(origin + '/healthz')).status === 204);
    const read = await browserSession(origin, home);
    expect((await read(`${base}/product`)).status).toBe(200);
    // The public listener precedes store preparation and publication, not validation.
    await until(async () => collectStartup(diagnostics).records.some(r => r.phase === 'listener' && r.edge === 'terminal'));
    expect(collectStartup(diagnostics).records.some(r => r.phase === 'manifest.validate' && r.edge === 'terminal')).toBe(true);
    const publishing = await read(`${base}/status`);
    expect(publishing.status).toBe(200);
    expect(await publishing.json()).toMatchObject({ publication: 'pending' });
    await releaseLock();
    await until(async () => (await (await read(`${base}/status`)).json()).publication !== 'pending');
    await until(async () => collectStartup(diagnostics).records.some(r => r.phase === 'catalogue.publish' && r.edge === 'terminal'));
    const records = collectStartup(diagnostics).records;
    const validation = records.find(r => r.phase === 'manifest.validate' && r.edge === 'terminal')!;
    const bindBegin = records.find(r => r.phase === 'listener' && r.edge === 'begin')!;
    const bindEnd = records.find(r => r.phase === 'listener' && r.edge === 'terminal')!;
    const publication = records.find(r => r.phase === 'catalogue.publish' && r.edge === 'terminal')!;
    // The listener, the catalogue transaction and the schema preparation write records only: a plain-text `startup ...`
    // timing line, the kind S1 replaced with records, is what this guards against. A product message is not a timing
    // line and is left alone (madarch-64o5.74).
    const legacy = diagnostics.split('\n').filter(line => line.startsWith('startup '));
    expect(legacy, 'the startup switch writes versioned records, not plain-text timing lines').toEqual([]);
    expect(validation.pid).toBe(bindBegin.pid);
    expect(BigInt(validation.ns)).toBeLessThanOrEqual(BigInt(bindBegin.ns));
    expect(BigInt(bindEnd.ns)).toBeLessThanOrEqual(BigInt(publication.ns));
    const initial = await (await read(`${base}/status`)).json() as { manifest: string; filled: boolean; kinds: { kind: string }[] };
    expect(initial).toMatchObject({ manifest: 'not-filled', filled: false });
    // Prime the reader cache before the valid edit; the manifest journal must invalidate it.
    expect(initial.kinds).toEqual([]);
    writeFolderManifest(product, 'kinds:\n  term:\n    source: document\n    \n    terms: ["docs/*.md"]\n');
    await until(async () => ((await (await read(`${base}/status`)).json()) as { kinds: { kind: string }[] }).kinds.some((one) => one.kind === 'term'));
    expect(await (await read(`${base}/status`)).json()).toMatchObject({ manifest: 'not-filled', filled: false });
    writeFileSync(kinds, 'groups: [\n');
    await until(async () => diagnostics.includes(`${kinds}:`));
    expect(((await (await read(`${base}/status`)).json()) as { kinds: { kind: string }[] }).kinds.map((one) => one.kind)).toEqual(['term']);
    expect(diagnostics).toMatch(new RegExp(kinds.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\d+:'));
  } finally {
    await releaseLock();
    if (child.exitCode === null) { child.kill('SIGKILL'); await child.exited; }
    await output; await errors;
  }
}, 120_000);
