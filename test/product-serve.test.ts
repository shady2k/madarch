import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, mkdirSync, readdirSync, symlinkSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { stopDaemon } from '../src/product/daemon.js';
import { homeOfCommand, noStrayDrafts, sealedHome } from './scratch-home.js';
import { seedStarterSet } from '../src/knowledge/seed.js';
import type { StarterTemplate } from '../src/knowledge/starter-templates.js';
import { parseDocument } from 'yaml';
import { readFileSync } from 'node:fs';
import { readKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { prepareTestProduct } from './prepared-server.js';


/** A port the machine holds free right now, for a daemon the test stops again. */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolvePort) => { const listener = createServer(); listener.listen(0, '127.0.0.1', () => { const address = listener.address(); const port = typeof address === 'object' && address ? address.port : 0; listener.close(() => resolvePort(port)); }); });
}

/**
 * The `madarch` command's serve step (docs/changes/draft-product/
 * capabilities/product-wiki.md, requirements `serve`, `app` and `result`):
 * `init` creates the draft and serves its wiki in one command; `serve`
 * serves the product of the given or the current folder; the app's built
 * files are built once on first use, through an injectable builder, and
 * the address is printed before the machine's opener — an injectable
 * opener — is asked to open it. An existing directory without a manifest
 * serves a temporary empty home with no product id or writes. A run that
 * cannot serve exits 2 naming what is wrong: an unknown argument, a path
 * that is not a directory, a present unreadable manifest, a port already
 * in use, or an app build that cannot be used. 1 is the exit of a failed step.
 *
 * Every test runs the command as a child process the way a person runs
 * it. A serving run ends only when the test ends it, so none hangs. The
 * opener the tests give never launches a browser; the only network is a
 * localhost fetch to the command's own server. The app folder and the
 * build step are injected through the command's own seams (MADARCH_APP
 * and MADARCH_APP_BUILD), so no test runs bun's real build or a registry.
 */
const CLI = fileURLToPath(new URL('../scripts/madarch.ts', import.meta.url));

/** The contract's set-made example product folder (examples/contract). */
const SET_MADE_FIXTURE = fileURLToPath(new URL('../examples/contract/set-made-product', import.meta.url));

const SEALED_GIT = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Product CLI',
  GIT_AUTHOR_EMAIL: 'product-cli@example.com',
  GIT_COMMITTER_NAME: 'Product CLI',
  GIT_COMMITTER_EMAIL: 'product-cli@example.com',
};
const scratchFolders: string[] = [];
const runningChildren: { kill(): void }[] = [];

function scratchFolder(prefix = 'madarch-serve-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchFolders.push(dir);
  return dir;
}

/** The daemons a command this file started runs in the background, stopped here pass or fail. */
const startedHomes: string[] = [];

function stopAll(): void {
  for (const home of startedHomes.splice(0)) try { stopDaemon({ home }); } catch { /* no daemon of this home */ }
  for (const proc of runningChildren.splice(0)) try { proc.kill(); } catch { /* already gone */ }
}

const preparationOwners: (() => Promise<void>)[] = [];
afterEach(async () => {
  stopAll();
  for (const close of preparationOwners.splice(0)) await close();
  for (const dir of scratchFolders.splice(0)) rmSync(dir, { recursive: true, force: true });
  const strays = noStrayDrafts();
  if (strays.newEntries.length) throw new Error(`the real products home gained entries while the tests ran (named, left in place): ${strays.newEntries.join(', ')}`);
});
process.on('exit', stopAll);

/** Runs the command to its own end: for the exits that terminate by themselves. */
function runCommand(args: string[], overrides: Record<string, string> = {}, cwd?: string):
  { status: number | null; stdout: string; stderr: string } {
  const env = { ...process.env, ...SEALED_GIT, ...sealedHome(overrides), ...overrides };
  if (args[0] === 'init' || args[0] === 'list') homeOfCommand(args, env);
  const run = spawnSync('bun', [CLI, ...args], {
    encoding: 'utf8',
    env,
    timeout: 120_000, // a serving run never ends by itself: a run that serves instead of ending is stopped here, the suite never hangs
    cwd: cwd ?? (args[0] === 'init' ? scratchFolder('madarch-init-work-') : process.cwd()),
  });
  return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

/** One live child of a serve run: its stdout is watched; the test decides when it ends. */
interface LiveServe {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly address: string | undefined;
  finish(): Promise<{ status: number | null; stdout: string; stderr: string }>;
}
/** The address line's URL, once the run printed it. */
function addressOf(stdout: string): string | undefined {
  return stdout.split("\n").find((line) => line.startsWith('The wiki is running at ') || line.startsWith('Wiki: '))?.match(/(https?:\/\/\S+)/)?.[1];
}

/** Starts the command live, watching its stdout, until the test closes it through `finish`. */
function serveLive(args: string[], overrides: Record<string, string>, cwd?: string): LiveServe & { raw: Bun.Subprocess } {
  const env = { ...process.env, ...SEALED_GIT, ...sealedHome(overrides), ...overrides };
  if (args[0] === 'init') {
    homeOfCommand(args, env);
    const home = homeOfCommand(args, env);
    if (home !== '') startedHomes.push(home);
  }
  const proc = Bun.spawn(['bun', CLI, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env,
    cwd: cwd ?? (args[0] === 'init' ? scratchFolder('madarch-init-work-') : process.cwd()),
  });
  runningChildren.push(proc);
  // stdout is read incrementally: a serving child never ends its stream while
  // it runs, so the address has to be seen chunk by chunk as it arrives.
  let stdoutText = '';
  const whenStdout = (async () => {
    const reader = (proc.stdout as ReadableStream).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      stdoutText += new TextDecoder().decode(value);
    }
    return stdoutText;
  })();
  let stderrText = '';
  const whenStderr = (async () => {
    const reader = (proc.stderr as ReadableStream).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      stderrText += new TextDecoder().decode(value);
    }
    return stderrText;
  })();
  return {
    raw: proc,
    get stdout() { return stdoutText; },
    get stderr() { return stderrText; },
    get exitCode() { return proc.exitCode; },
    get address() { return addressOf(stdoutText); },
    finish: async () => {
      // The command serves until it is stopped and does not watch its
      // stdin, so a serving child is stopped the way a reader stops a
      // server: killed, then waited for. The exit is the signal's code
      // (143 for SIGTERM).
      proc.kill();
      const [status, stdout, stderr] = await Promise.all([proc.exited, whenStdout, whenStderr]);
      return { status, stdout, stderr };
    },
  } as LiveServe & { raw: Bun.Subprocess };
}

/** Waits until the run has printed its address and its server answers one path over HTTP. */
async function whenServing(serve: LiveServe & { raw: Bun.Subprocess }, urlPath = '/api/products'): Promise<string> {
  const start = Date.now();
  for (;;) {
    if (serve.address !== undefined) {
      try {
        const answer = await fetch(`${serve.address}${urlPath}`);
        if (answer.ok) return serve.address;
      } catch { /* the server is not listening yet */ }
    }
    if (Date.now() - start > 20_000) {
      const parts = [`the command never served; stdout was: ${serve.stdout}`, `stderr was: ${serve.stderr}`];
      if (serve.raw.exitCode !== null) parts.push(`exit status was: ${serve.raw.exitCode}`);
      throw new Error(parts.join('\n'));
    }
    await Bun.sleep(100);
  }
}


/** A folder that is its own Git checkout, as every product folder is: the files producer reads it. */
function gitCheckout(folder: string): void {
  const git = (args: string[]): void => { const result = spawnSync('git', args, { cwd: folder, env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } }); if (result.status !== 0) throw new Error(new TextDecoder().decode(result.stderr)); };
  git(['init', '--quiet', '--initial-branch=main']); git(['add', '-A']); git(['commit', '--quiet', '-m', 'the product']);
}

/** The serve tests supply document opinions explicitly; they do not run the unrelated plugin pipeline. */
async function prepareDocuments(folder: string, home: string): Promise<void> {
  const path = join(folder, 'madarch/kinds/documentation/document/document.yaml');
  const manifest = parseDocument(readFileSync(path, 'utf8'));
  const declaration = manifest.contents as { toJSON(): Record<string, unknown> };
  manifest.setIn([], {
    ...declaration.toJSON(), source: 'graph', origin: 'person', key: ['title'], 'key-edges': [], title: 'title',
    fields: [...['title', 'repository', 'path', 'markdown', 'content', 'source_text'].map((name) => ({ name, type: 'text', nullable: name === 'repository', producers: ['fixture'] })),
      { name: 'anchors', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false }, producers: ['fixture'] },
      { name: 'links', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'object', properties: { href: { type: 'string' }, text: { type: 'string' } }, required: ['href', 'text'], additionalProperties: false } }, producers: ['fixture'] },
    ],
  });
  writeFileSync(path, manifest.toString());
  // These serving fixtures declare independent documents, not repository children: no repository kind is
  // declared, and the relaxed declaration above names no such edge.
  const committed = spawnSync('git', ['commit', '-am', 'Declare fixture documents'], { cwd: folder, env: { ...process.env, ...SEALED_GIT } });
  if (committed.status !== 0) throw new Error(new TextDecoder().decode(committed.stderr));
  preparationOwners.push(await prepareTestProduct(folder, home));
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture document declaration is absent');
  const contract = graphContractOf(read.manifest);
  const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))), connectOnly: true });
  try {
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      for (const entry of readdirSync(join(folder, 'docs'), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const file = join(entry.parentPath, entry.name);
        const markdown = readFileSync(file, 'utf8');
        const title = /^# (.+)$/m.exec(markdown)?.[1];
        if (title === undefined) throw new Error(`the fixture document ${file} has no title`);
        await publishGraphDrafts(tx, contract, { vertices: [{ ...{ kind: 'document', key: { title } }, producer: 'fixture', producerVersion: '1', values: { repository: null, path: file.slice(folder.length + 1).split('\\').join('/'), markdown, content: markdown, source_text: markdown, anchors: {}, links: [] } }], removals: [] });
      }
    });
  } finally { await owner.close(); }
}

/**
 * The kinds the two serving cases below declare: the document kind they read and the product it
 * derives from, and nothing else, so a first `/graphql` publishes only these.
 */
const SERVED_KINDS: StarterTemplate = {
  id: 'served-kinds',
  title: { en: 'Served kinds', ru: 'Отдаваемые виды' },
  description: { en: 'The document kind and the product it derives from.', ru: 'Вид документа и продукт, от которого он зависит.' },
  kinds: ['document', 'product'],
};

/** A product folder to serve: its manifest plus docs. A `template` replaces the starter set's default kinds. */
function product(base: string, name = 'demo', template?: StarterTemplate): string {
  const folder = join(base, 'demo');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), "schemaVersion: 1\nid: demo-id\nname: " + name + "\n");
  writeFileSync(join(folder, 'docs', 'vision.md'), '# Vision\n\nWhat it is for.\n');
  // A hand-made folder stands as `madarch init` would leave it: its own copy of the starter set.
  seedStarterSet(folder, template?.id, template === undefined ? undefined : [template]);
  gitCheckout(folder);
  return folder;
}

/**
 * A product whose two kind files each hold one fault, the way the O1 acceptance met them (madarch-64o5.197): the
 * manifest reads far enough to collect every finding, so a test adds one more file beside them.
 */
function brokenKindsProduct(id: string): string {
  const folder = join(scratchFolder(), id);
  mkdirSync(join(folder, 'madarch/kinds/fixture/fixture'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), `schemaVersion: 1\nid: ${id}\nname: Broken kinds\n`);
  writeFileSync(join(folder, 'madarch/catalog.yaml'), 'groups:\n  fixture:\n    en: Fixture\n    ru: Пример\n  fixture.fixture:\n    en: Fixture\n    ru: Пример\n    parent: fixture\n');
  // One fault per kind file, the way the O1 acceptance met them.
  writeFileSync(join(folder, 'madarch/kinds/fixture/fixture/broken.one.yaml'), 'source: nonsense\nfolder: docs/one\nkey: [slug]\nfields:\n  - { name: slug, type: text }\n');
  writeFileSync(join(folder, 'madarch/kinds/fixture/fixture/broken.two.yaml'), 'source: markdown\nfolder: docs/two\ntemplate-policy: nope\nkey: [slug]\nfields:\n  - { name: slug, type: text }\n');
  return folder;
}

/** The refusal is the command's own: no machine path, no compiled source excerpt, no runtime stack. */
function expectCleanDiagnostic(run: { readonly stderr: string }, folder: string): void {
  expect(run.stderr).not.toContain(folder);
  expect(run.stderr).not.toContain('$bunfs');
  expect(run.stderr).not.toMatch(/^ +at /m);
  expect(run.stderr).not.toContain('Bun v');
}

/** An app folder the command builds in when MADARCH_APP points it there: its build is a no-op script. */
function freshApp(base: string): string {
  const app = join(base, 'wiki-app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', private: true, scripts: { build: 'true' } }, null, 2));
  writeFileSync(join(app, 'bun.lock'), 'lock');
  return app;
}

/** An app whose dist is already there: no build may run while it stands. */
function builtApp(base: string): string {
  const app = freshApp(base);
  mkdirSync(join(app, 'dist', 'assets'), { recursive: true });
  writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>built</title>');
  writeFileSync(join(app, 'dist', 'assets', 'app.js'), 'export const x = 1;');
  return app;
}

/**
 * The builder the tests inject at MADARCH_APP_BUILD: a script acting as
 * the build, recording that it was called, failing or laying no dist as
 * told, and otherwise laying the tiny dist the server then serves.
 */
type BuilderMode = 'ok' | 'install-fails' | 'build-fails' | 'empty';

function injectableBuilder(app: string, mode: BuilderMode): { command: string; callsFile: string } {
  const folder = scratchFolder('madarch-serve-builder-');
  const callsFile = join(folder, 'calls.log');
  const lines: string[] = ["#!/bin/sh", "echo called >> " + JSON.stringify(callsFile)];
  const failure: Record<BuilderMode, string> = {
    ok: '',
    'install-fails': 'echo "no registry here" >&2\nexit 7',
    'build-fails': 'echo "the build failed" >&2\nexit 9',
    empty: 'echo "the build finished without dist" >&2\nexit 0',
  };
  if (failure[mode] !== '') lines.push(failure[mode]);
  lines.push(
    'mkdir -p ' + JSON.stringify(join(app, 'dist', 'assets')),
    "echo '<!doctype html><title>built</title>' > " + JSON.stringify(join(app, 'dist', 'index.html')),
    "echo 'export const x = 1;' > " + JSON.stringify(join(app, 'dist', 'assets', 'app.js')),
    'exit 0',
    '',
  );
  const command = join(folder, 'build');
  writeFileSync(command, lines.join('\n'));
  chmodSync(command, 0o755);
  return { command, callsFile };
}

/** The opener the tests inject at MADARCH_BROWSER: it records every URL it is given. */
function injectableOpener(mode: 'ok' | 'fail'): string {
  const folder = scratchFolder('madarch-serve-opener-');
  const openFile = join(folder, 'open.log');
  const lines = ["#!/bin/sh", "echo $1 >> " + JSON.stringify(openFile), mode === 'ok' ? 'exit 0' : 'echo "the stub opener failed" >&2\nexit 3', ''];
  const command = join(folder, 'march-open');
  writeFileSync(command, lines.join('\n'));
  chmodSync(command, 0o755);
  return command;
}

describe('madarch serve: an existing product served', () => {
  test('madarch serve in a folder that is no product serves the one app, which names the file it lacks, and writes nothing', async () => {
    const base = scratchFolder();
    const folder = join(base, 'empty-home');
    mkdirSync(folder);
    const app = builtApp(scratchFolder('madarch-serve-app-'));
    const before = readdirSync(folder);
    const live = serveLive(['serve', '--port', '0', '--no-open'], { MADARCH_HOME: base, MADARCH_APP: app }, folder);
    await whenServing(live);
    const status = await fetch(`${live.address}/api/status`);
    expect(status.status).toBe(500);
    expect(JSON.stringify(await status.json())).toContain('workspace.yaml');
    expect(readdirSync(folder)).toEqual(before);
    await live.finish();
  }, 30_000);

  test('serve --product serves an existing directory without a manifest the same way', async () => {
    const base = scratchFolder();
    const folder = join(base, 'no-manifest');
    mkdirSync(folder);
    writeFileSync(join(folder, 'notes.txt'), 'not a wiki page');
    const app = builtApp(scratchFolder('madarch-serve-app-'));
    const before = readdirSync(folder);
    const live = serveLive(['serve', '--product', folder, '--port', '0', '--no-open'], { MADARCH_HOME: base, MADARCH_APP: app }, base);
    await whenServing(live);
    expect((await fetch(`${live.address}/api/status`)).status).toBe(500);
    expect(readdirSync(folder)).toEqual(before);
    await live.finish();
  }, 30_000);

  test('a missing product path remains refused', () => {
    const base = scratchFolder();
    const missing = join(base, 'missing');
    const run = runCommand(['serve', '--product', missing], { MADARCH_HOME: base }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(missing);
    expect(run.stderr).toContain('no workspace.yaml');
  });

  test('a non-directory product path remains refused', () => {
    const base = scratchFolder();
    const file = join(base, 'not-a-directory');
    writeFileSync(file, 'file');
    const run = runCommand(['serve', '--product', file], { MADARCH_HOME: base }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(file);
  });

  test('an invalid manifest remains refused instead of using the fallback', () => {
    const base = scratchFolder();
    const folder = join(base, 'invalid');
    mkdirSync(folder);
    writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 999\n');
    const run = runCommand(['serve', '--product', folder], { MADARCH_HOME: base }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('workspace.yaml');
    expect(run.stderr).toContain('schema version');
  });

  test('a dangling manifest symlink remains refused instead of using the fallback', () => {
    const base = scratchFolder();
    const folder = join(base, 'dangling');
    mkdirSync(folder);
    symlinkSync(join(folder, 'missing-target.yaml'), join(folder, 'workspace.yaml'));
    const run = runCommand(['serve', '--product', folder], { MADARCH_HOME: base }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('workspace.yaml');
  });

  test('an unknown option to serve is refused, naming what is accepted', () => {
    const run = runCommand(['serve', '--nope'], {});
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--nope');
    expect(run.stderr).toContain('--product');
  });

  test('--port without a value, and a --port that is no port number, are refused', () => {
    const noValue = runCommand(['serve', '--port'], {});
    expect(noValue.status).toBe(2);
    expect(noValue.stderr).toContain('--port');
    const notANumber = runCommand(['serve', '--port', 'not-a-port'], {});
    expect(notANumber.status).toBe(2);
    expect(notANumber.stderr).toContain('--port');
    expect(notANumber.stderr).toContain('not-a-port');
  });

  test('--product without a value is refused', () => {
    const run = runCommand(['serve', '--product'], {});
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--product');
  });

  test('the app build failing stops the command with exit 2, printing what the builder said and serving nothing', () => {
    const base = scratchFolder();
    const built = freshApp(base);
    const builder = injectableBuilder(built, 'build-fails');
    const run = runCommand(['serve', '--product', product(base), '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_APP_BUILD: builder.command }, base);
    expect(run.status).toBe(2);
    expect(run.stdout).toContain(`building the wiki app in ${built}`);
    expect(run.stderr).toContain('the build failed');
    expect(run.stderr).toContain(builder.command);
  }, 60_000); // Standalone serve prepares its store before the API role can refuse the app build.

  test('the install step failing behaves the same: exit 2 with what the builder said', () => {
    const base = scratchFolder();
    const built = freshApp(base);
    const builder = injectableBuilder(built, 'install-fails');
    const run = runCommand(['serve', '--product', product(base), '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_APP_BUILD: builder.command }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('no registry here');
  }, 60_000);

  test('a build that succeeds with no dist refuses: the app cannot be served then', () => {
    const base = scratchFolder();
    const built = freshApp(base);
    const builder = injectableBuilder(built, 'empty');
    const run = runCommand(['serve', '--product', product(base), '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_APP_BUILD: builder.command }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('dist');
    expect(run.stderr).toContain('index.html');
  }, 60_000);

  test('a served product answers its home and one page over HTTP; the build runs once and the opener is not reached with --no-open', async () => {
    const base = scratchFolder();
    const built = freshApp(base);
    const builder = injectableBuilder(built, 'ok');
    const opener = injectableOpener('ok');
    const folder = product(base, 'named', SERVED_KINDS);
    await prepareDocuments(folder, base);
    const serve = serveLive(['serve', '--product', folder, '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_APP_BUILD: builder.command, MADARCH_BROWSER: opener });
    const address = await whenServing(serve);
    const body = (await (await fetch(`${address}/api/product`)).json()) as { id: string; name: string; folder: string };
    expect(body).toEqual({ id: 'demo-id', name: 'named', folder });
    // A document is a graph entity, read through the one read API (decision 0036, section 8).
    const vision = await fetch(`${address}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ allDocument(first: 20) { edges { node { label markdown } } } }' }) });
    expect(vision.status).toBe(200);
    const visionBody = await vision.json() as { data: { allDocument: { edges: { node: { label: string; markdown: string } }[] } } };
    expect(visionBody.data.allDocument.edges.map((edge) => edge.node)).toContainEqual({ label: 'Vision', markdown: '# Vision\n\nWhat it is for.\n' });
    // The app's files come from the built app, and the page route answers through index.html.
    const home = await (await fetch(`${address}/`)).text();
    expect(home).toContain('<!doctype html>');
    const asset = await (await fetch(`${address}/assets/app.js`)).text();
    expect(asset).toContain('export const x = 1;');
    // The app's own routes answer through index.html (decision 0036, section 7); a page layer's route is no route any more.
    const templateRoute = await (await fetch(`${address}/p/product-settings`)).text();
    expect(templateRoute).toContain('<!doctype html>');
    expect((await fetch(`${address}/docs`)).status).toBe(404);
    await Bun.sleep(500);
    // --no-open never reaches the opener.
    expect(existsSync(opener.replace('march-open', 'open.log'))).toBe(false);
    await serve.finish();
    // The build ran exactly once for this serving.
    const calls = await Bun.file(builder.callsFile).text();
    expect(calls.split('\n').filter((line) => line !== '')).toHaveLength(1);
  }, 30_000);

  test('a folder the set made serves the same way: its identity and its pages come from its manifest and docs', async () => {
    // The contract's set-made example product folder (decision 0021:
    // madarch serves a set-made, a madarch-made and a hand-made folder alike).
    const base = scratchFolder();
    const built = builtApp(base);
    const setMade = join(base, 'leftover-listings');
    cpSync(SET_MADE_FIXTURE, setMade, { recursive: true });
    // The declared code repositories are not checked out in this copy: the product's own documents are what it serves.
    const manifest = join(setMade, 'workspace.yaml');
    const text = await Bun.file(manifest).text();
    writeFileSync(manifest, text.slice(0, text.indexOf('\nrepos:')) + '\n');
    // The example folder stands as the set leaves a product now: it holds its own copy of the starter set.
    seedStarterSet(setMade, SERVED_KINDS.id, [SERVED_KINDS]);
    gitCheckout(setMade);
    await prepareDocuments(setMade, base);
    const serve = serveLive(['serve', '--product', setMade, '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built });
    const address = await whenServing(serve);
    const body = (await (await fetch(`${address}/api/product`)).json()) as { id: string; name: string; folder: string };
    expect(body.id).toBe('8f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f');
    expect(body.name).toBe('leftover-listings');
    const documents = await fetch(`${address}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ allDocument(first: 200) { edges { node { path } } } }' }) });
    expect(documents.status).toBe(200);
    const paths = ((await documents.json()) as { data: { allDocument: { edges: { node: { path: string } }[] } } }).data.allDocument.edges.map((edge) => edge.node.path);
    expect(paths).toContain('docs/vision.md');
    expect(paths).toContain('docs/requirements/FR-001-list-in-a-minute.md');
    await serve.finish();
  }, 30_000);

  test('a step that fails exits 1: the server could not take the port it was given', () => {
    // The start itself failing — a port the user may not listen on, not an
    // address already in use — is a failed step, exit 1, whole words added.
    // The case needs a port the environment refuses: the test binds one
    // itself, and where that succeeds (root, capable containers), the
    // failing start cannot be reached this way and the test says so.
    let mayListen = false;
    let probe: Bun.TCPSocketListener | undefined;
    try {
      probe = Bun.listen({ hostname: '127.0.0.1', port: 1, socket: { open(_socket) {}, data(_socket, _data) {}, close() {}, end() {}, error(_socket, _error) {} } });
      mayListen = true;
    } catch {
      mayListen = false; // the binding the run below needs for failing
    } finally {
      if (probe) probe.stop(true);
    }
    if (mayListen) return; // this environment can serve there; the exit-1 path needs a port the system refuses.
    const base = scratchFolder();
    const built = builtApp(base);
    const folder = product(base);
    const run = runCommand(['serve', '--product', folder, '--port', '1', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built }, folder);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('port 1');
    expect(run.stderr).toContain('the server could not be started');
    // The port is answered before the startup work: the store the start would prepare is not there, so the
    // case fails on a serve that waits for the whole preparation before it takes its address (madarch-64o5.68).
    expect(existsSync(join(base, '.madarch', 'knowledge', 'demo-id', 'graph', 'pgdata'))).toBe(false);
  }); // root or a capable environment may listen on the port and serve: the case is not a failure there

  test('a second serve while the dist stands builds nothing', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const builder = injectableBuilder(built, 'ok');
    const folder = product(base);
    const serve = serveLive(['serve', '--product', folder, '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_APP_BUILD: builder.command });
    await whenServing(serve);
    await serve.finish();
    expect(existsSync(builder.callsFile)).toBe(false);
  }, 30_000);

  test('a port already in use is refused with exit 2, naming --port; the holder keeps serving', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const folder = product(base);
    const holder = serveLive(['serve', '--port', '0'], { MADARCH_HOME: base, MADARCH_APP: built }, folder);
    const url = await whenServing(holder);
    const port = url.split(':').pop() ?? '???';
    const over = runCommand(['serve', '--port', port], { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_PLUGIN_CGROUP: join(base, 'missing-cgroup') }, folder);
    expect(over.status).toBe(2);
    expect(over.stderr).toContain('--port');
    expect(over.stderr).toContain(port);
    expect(over.stderr).not.toContain('missing-cgroup');
    expect(over.stderr).not.toContain('$bunfs');
    await holder.finish();
  }, 30_000);

  test('serve opens the browser it was told (MADARCH_BROWSER) after printing the address; a failing opener only warns, holding the address', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const folder = product(base);
    const opener = injectableOpener('fail');
    const serve = serveLive(['serve', '--product', folder, '--port', '0'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_BROWSER: opener });
    const address = await whenServing(serve);
    await Bun.sleep(1000);
    // The opener was given the address; the server still stands for the person.
    expect(await Bun.file(opener.replace('march-open', 'open.log')).text().catch(() => '')).toContain(address);
    const finished = await serve.finish();
    expect(finished.stdout).toContain(`browser was not opened:`);
    expect(finished.stdout).not.toContain(`${address} (browser was not opened`);
    expect(finished.stdout.match(new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))).toHaveLength(1);
    expect(finished.stderr).not.toContain('could not open the browser');
  }, 30_000);

  test('a slow opener does not block the server: the address answers while the opener runs', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const folder = product(base);
    const opener = scratchFolder('madarch-serve-opener-');
    const openerCommand = join(opener, 'march-open');
    writeFileSync(openerCommand, '#!/bin/sh\nsleep 15\n');
    chmodSync(openerCommand, 0o755);
    const serve = serveLive(['serve', '--product', folder, '--port', '0'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_BROWSER: openerCommand });
    // The whole wait is the point: the server must answer while the opener is alive.
    const address = await whenServing(serve);
    const answer = await fetch(`${address}/api/products`);
    expect(answer.ok).toBeTrue();
    await serve.finish();
  }, 30_000);

  test('a malformed workspace manifest is refused by its place in the product, its line and the reason', () => {
    const base = scratchFolder();
    const folder = join(base, 'bad');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    // An unclosed flow sequence on the second line (madarch-64o5.197).
    writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: [unclosed\n');
    const run = runCommand(['serve', '--product', folder, '--no-open'], { MADARCH_HOME: base, MADARCH_PLUGIN_CGROUP: join(base, 'missing-cgroup') }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).not.toContain('missing-cgroup');
    expect(run.stderr).not.toContain('$bunfs');
    const lines = run.stderr.split('\n');
    expect(lines.some((line) => line.startsWith('workspace.yaml:2: ') && line.length > 'workspace.yaml:2: '.length)).toBeTrue();
    // The workspace manifest takes the same product-relative diagnostic as the kinds and the lock.
    expectCleanDiagnostic(run, folder);
  });

  test('a malformed kind file is refused naming its relative file, line and reason, without a runtime stack', () => {
    const folder = brokenKindsProduct('broken-kinds');
    const run = runCommand(['serve', '--product', folder, '--port', '0', '--no-open'], { MADARCH_HOME: dirname(folder) }, dirname(folder));
    // A manifest that cannot be used is the command's refusal (2), reported whole on standard error.
    expect(run.status).toBe(2);
    const lines = run.stderr.split('\n');
    expect(lines).toContain('madarch/kinds/fixture/fixture/broken.one.yaml:1: kind "broken.one": "source" is "graph", "markdown" or "document", got "nonsense"');
    expect(lines).toContain('madarch/kinds/fixture/fixture/broken.two.yaml:3: kind "broken.two": "template-policy" is a field of the entity catalog, and the manifest declares no "catalog"');
    expectCleanDiagnostic(run, folder);
  });

  test('a plugin lock holding an unexpected field is reported once, by its place in the product and its line', () => {
    const folder = brokenKindsProduct('broken-lock');
    writeFileSync(join(folder, 'madarch/plugins.lock'), `plugins:\n  - { id: alpha, version: 1.0.0, closure: ${'a'.repeat(64)}, path: plugins/alpha, unexpected: true }\n`);
    const run = runCommand(['serve', '--product', folder, '--port', '0', '--no-open'], { MADARCH_HOME: dirname(folder) }, dirname(folder));
    expect(run.status).toBe(2);
    const findings = run.stderr.split('\n').filter((line) => line.startsWith('madarch/plugins.lock:'));
    // The two lock readers see one finding: its place once, its reason without the machine's path.
    expect(findings).toEqual(['madarch/plugins.lock:2: "unexpected" is not a field of a plugin lock entry: the fields are id, version, closure and path']);
    expect(run.stderr).toContain('madarch/kinds/fixture/fixture/broken.one.yaml:1:');
    expectCleanDiagnostic(run, folder);
  });

  test('an unresolved YAML alias in the plugin lock is a finding beside the malformed kind, not a thrown conversion', () => {
    const folder = brokenKindsProduct('broken-alias');
    writeFileSync(join(folder, 'madarch/plugins.lock'), 'plugins: *missing\n');
    const run = runCommand(['serve', '--product', folder, '--port', '0', '--no-open'], { MADARCH_HOME: dirname(folder) }, dirname(folder));
    expect(run.status).toBe(2);
    const lines = run.stderr.split('\n');
    expect(lines).toContain('madarch/plugins.lock:1: the alias *missing names no anchor of the document: an anchor is set before the alias that uses it');
    // The malformed kind beside it is still reported: one unreadable file hides no other finding.
    expect(lines).toContain('madarch/kinds/fixture/fixture/broken.one.yaml:1: kind "broken.one": "source" is "graph", "markdown" or "document", got "nonsense"');
    expectCleanDiagnostic(run, folder);
  });

  test.skipIf(typeof process.getuid !== 'function' || process.getuid() === 0)('an unreadable template is a finding at its first line, and the findings already collected stand', () => {
    const folder = brokenKindsProduct('broken-template');
    mkdirSync(join(folder, 'templates'), { recursive: true });
    const template = join(folder, 'templates/unreadable.yaml');
    writeFileSync(template, 'template: [unclosed\n');
    chmodSync(template, 0o000);
    // The ordinary user is the one who cannot read it; a run that may read everything cannot make this case.
    let readable = true;
    try { readFileSync(template); } catch { readable = false; }
    expect(readable).toBeFalse();
    const run = runCommand(['serve', '--product', folder, '--port', '0', '--no-open'], { MADARCH_HOME: dirname(folder) }, dirname(folder));
    expect(run.status).toBe(2);
    const lines = run.stderr.split('\n');
    expect(lines).toContain('templates/unreadable.yaml:1: the template file cannot be read');
    // The malformed kind beside it is still reported: the failed read ends neither the run's answer nor the list.
    expect(lines).toContain('madarch/kinds/fixture/fixture/broken.one.yaml:1: kind "broken.one": "source" is "graph", "markdown" or "document", got "nonsense"');
    expectCleanDiagnostic(run, folder);
  });

  test('a builder that cannot be launched names the cause, not just exit null', () => {
    const base = scratchFolder();
    const app = join(base, 'app-folder-never-created');
    const run = runCommand(['serve', '--product', product(base), '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: app, MADARCH_APP_BUILD: 'true' }, base);
    expect(run.status).toBe(2);
    expect(run.stderr).not.toContain('exit null');
    expect(run.stderr).toMatch(/no such file|ENOENT/i);
  }, 60_000);

  test('serve --no-open opens nothing, not even through MADARCH_BROWSER', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const folder = product(base);
    const opener = injectableOpener('ok');
    const serve = serveLive(['serve', '--product', folder, '--port', '0', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_BROWSER: opener });
    await whenServing(serve);
    await Bun.sleep(1000);
    expect(existsSync(opener.replace('march-open', 'open.log'))).toBe(false);
    await serve.finish();
  }, 30_000);
});

describe('madarch init serving the draft it just created', () => {
  test('init creates the draft, starts the shared server, prints the address, and returns with the wiki answering over HTTP', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const opener = injectableOpener('ok');
    const port = await freePort();
    const serve = serveLive(['init', '--home', base, '--port', String(port), '--template', 'everything', '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built, MADARCH_BROWSER: opener });
    // The command returns at once where serve would keep running.
    await Promise.race([serve.raw.exited, Bun.sleep(20_000).then(() => { throw new Error('init did not return at once'); })]);
    // The draft's facts come first, one per line, then the address.
    const lines = serve.stdout.split('\n').filter((line) => line !== '');
    expect(lines[0]).toContain('✓ Created the product');
    // The newcomer bar names the template the product was made from, and the next step offers the fill.
    expect(lines.some((line) => line.startsWith('✓ Template "Everything":'))).toBeTrue();
    expect(lines.some((line) => line.startsWith('Next:'))).toBeTrue();
    const url = lines.find((line) => line.startsWith('The wiki is running at '))!.match(/(https?:\/\/\S+)/)![1];
    expect(url).toBe(`http://127.0.0.1:${port}/products/${basename(lines[0]!.match(/ in (.+)$/)?.[1]!)}/`);
    const body = (await (await fetch(`${url}api/product`)).json()) as { name: string };
    expect(body.name).toStartWith('idea-');
    expect(stopDaemon({ home: base })).toBe(0);
  }, 30_000);

  test('init with no terminal and no --template leaves the manifest to the wiki', async () => {
    const base = scratchFolder();
    const built = builtApp(base);
    const port = await freePort();
    const serve = serveLive(['init', '--home', base, '--port', String(port), '--no-open'],
      { MADARCH_HOME: base, MADARCH_APP: built });
    await Promise.race([serve.raw.exited, Bun.sleep(20_000).then(() => { throw new Error('init did not return at once'); })]);
    expect(serve.exitCode).toBe(0);
    expect(serve.stdout).not.toContain('Which template');
    expect(serve.stdout).toContain('no manifest was copied');
    const folder = serve.stdout.match(/ in (.+)\n/)?.[1];
    expect(folder).toBeDefined();
    expect(existsSync(join(folder!, 'madarch', 'kinds.yaml'))).toBeFalse();
    const url = serve.stdout.match(/The wiki is running at (http:\/\/\S+)/)?.[1];
    expect(url).toBeDefined();
    const status = await (await fetch(`${url}api/status`)).json() as { manifest: string };
    expect(status.manifest).toBe('no-manifest');
    expect(stopDaemon({ home: base })).toBe(0);
  }, 30_000);

  test('init refuses a template no entry declares, naming the ids, and makes no product', () => {
    const base = scratchFolder();
    const run = runCommand(['init', '--home', base, '--template', 'nope', '--no-open'], { MADARCH_HOME: base });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('nope');
    for (const id of ['everything', 'none']) expect(run.stderr).toContain(id);
    const products = join(base, 'products');
    expect(existsSync(products) ? readdirSync(products) : []).toEqual([]);
  }, 30_000);

  test('init keeps refusing an unknown option with exit 2, before any draft is created', () => {
    const base = scratchFolder();
    const run = runCommand(['init', '--nope'], { MADARCH_HOME: base });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--nope');
  });

  test('init keeps refusing a --port with no value and a --port that is no port number', () => {
    const base = scratchFolder();
    const portOnly = runCommand(['init', '--port'], { MADARCH_HOME: base });
    expect(portOnly.status).toBe(2);
    expect(portOnly.stderr).toContain('--port');
    const portNotANumber = runCommand(['init', '--port', 'not-a-port'], { MADARCH_HOME: base });
    expect(portNotANumber.status).toBe(2);
    expect(portNotANumber.stderr).toContain('not-a-port');
  });

  test('init keeps refusing an option where the --home value was meant', () => {
    const base = scratchFolder();
    const homeValue = runCommand(['init', '--home', '--no-open'], { MADARCH_HOME: base });
    expect(homeValue.status).toBe(2);
    expect(homeValue.stderr).toContain('--home');
    expect(homeValue.stderr).toContain('--no-open');
  });
});

describe('the help the command gives', () => {
  test('--help names init and serve with every option, and a usage line in the shape scripts/serve.ts uses', () => {
    const run = runCommand(['--help'], {});
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('init');
    expect(run.stdout).toContain('serve');
    expect(run.stdout).not.toContain('--home');
    expect(run.stdout).toContain('madarch <command> --help');
    expect(run.stdout).not.toContain('--product');
    expect(run.stdout).not.toContain('--port');
    expect(run.stdout).not.toContain('--no-open');
    const detail = runCommand(['serve', '--help'], {});
    expect(detail.stdout).toContain('usage: madarch serve');
    expect(detail.stdout).toContain('--product');
    expect(detail.stdout).toContain('--host');
  });
});
