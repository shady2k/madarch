#!/usr/bin/env bun
/**
 * Assembles one release binary of the madarch command (madarch-lfhu): the
 * wiki app's built folder and the release's version are laid the way the
 * compiled binary reads them (`Bun.main`'s directory), then `bun build
 * --compile` embeds and bundles the entry. The store's PostgreSQL server is not
 * carried: it is installed into the home on first use (decision 0024's
 * amendment). The wiki app's
 * dist is freshly built here for every release
 * (`src/product-wiki/app.ts` ensureBuilt: the same build the checkout's own
 * `madarch` runs, with any old dist removed first), so a fresh binary always carries the current app; the
 * release workflow and a local run both call this script, so the layout
 * the binary reads is checked here and not in the workflow's steps.
 *
 *   bun scripts/build-binary.ts --version 1.2.3 [--os linux|darwin|windows] [--arch x64] [--out dist]
 *
 * --version is what `madarch version` answers and the name `madarch
 * upgrade` matches against the release tag (`v` and what the file holds).
 * --os and --arch name the artifact (`madarch-<os>-<arch>`, `.exe` on
 * Windows); the defaults are this machine's own. The script smoke-runs the
 * binary from outside the checkout, as an installed one runs: it asks its
 * `version`, then runs `init`, reads the address it printed, verifies the
 * served product API (which opens LadybugDB), draws one archify diagram from
 * the draft's catalogue entity (the renderer the binary must carry,
 * madarch-64o5.97), lists the graph-backed draft, and stops the background
 * server `init` started before it reports done — pass or fail, so no madarch
 * process outlives the build.
 *
 * Exit 0 built, 1 when a step of the build fails, 2 when an argument, the
 * running bun (which must match the pins of package.json and the plugin
 * manifests) or the input (the wiki app's dist) cannot be used; every refusal
 * names what is wrong.
 */
import { exchangeLocalSignIn, localSignInUrl } from './local-sign-in.js';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ensureBuilt } from '../src/product-wiki/app.js';
import { createHash } from 'node:crypto';
import { byCodePoint } from '../src/model/order.js';

const USAGE = 'usage: bun scripts/build-binary.ts --version <x.y.z> [--os linux|darwin|windows] [--arch x64|arm64] [--out <folder>] [--help]';

interface BuildOptions {
  version: string;
  os: string;
  arch: string;
  out: string;
}

/** The repo's own checkout root, where the built wiki app and the entry stand. */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Canonicalize the owned scratch root once; derived-store symlink guards stay strict below it. */
export function createBuildScratch(temporaryBase: string = tmpdir()): string {
  return realpathSync(mkdtempSync(join(temporaryBase, 'madarch-build-binary-')));
}

/** One bun version a release binary must be built with, and the file that requires it. */
export interface BunPin {
  readonly version: string;
  readonly source: string;
}

/**
 * The bun pins the release carries: `package.json#packageManager` names the
 * release's interpreter, and every plugin manifest under `plugins/` pins the
 * same one in its `runtime.version`. A binary compiled by another bun answers its own
 * version as `hostRuntimeVersion` (`src/plugin/closure.ts`), so every plugin it
 * ships refuses to run under it with `interpreter-pin`; the build therefore
 * checks the running interpreter against these pins before it compiles.
 */
export function bunPinsOf(repoRoot: string = REPO_ROOT): BunPin[] {
  const packageFile = join(repoRoot, 'package.json');
  const packageJson = JSON.parse(readFileSync(packageFile, 'utf8')) as { packageManager?: unknown };
  const manager = typeof packageJson.packageManager === 'string' ? /^bun@([0-9]+\.[0-9]+\.[0-9]+)$/.exec(packageJson.packageManager) : null;
  if (manager === null) throw new Error(`${packageFile}:1: packageManager must pin bun as "bun@x.y.z", and it reads ${JSON.stringify(packageJson.packageManager)}`);
  const pins: BunPin[] = [{ version: manager[1]!, source: 'package.json#packageManager' }];
  const pluginsFolder = join(repoRoot, 'plugins');
  const folders = existsSync(pluginsFolder)
    ? readdirSync(pluginsFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(byCodePoint)
    : [];
  for (const folder of folders) {
    const file = join(pluginsFolder, folder, 'plugin.json');
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { runtime?: { version?: unknown } };
    const version = manifest.runtime?.version;
    if (typeof version !== 'string' || version === '') {
      throw new Error(`${file}:1: runtime.version must name the bun version the plugin is pinned to, and it reads ${JSON.stringify(version)}`);
    }
    pins.push({ version, source: `plugins/${folder}/plugin.json` });
  }
  return pins;
}

/** The refusal of a build run by another bun than the one the release pins, or undefined when every pin matches. */
export function bunVersionRefusal(runtimeVersion: string, pins: readonly BunPin[]): string | undefined {
  const mismatched = pins.filter((pin) => pin.version !== runtimeVersion);
  if (mismatched.length === 0) return undefined;
  const required = [...new Set(mismatched.map((pin) => pin.version))].sort(byCodePoint).join(' or ');
  const sources = mismatched.map((pin) => `${pin.source} requires bun ${pin.version}`).join('; ');
  return `cannot build the binary with bun ${runtimeVersion}: ${sources}. Run this build under bun ${required}`;
}

function buildOptions(argv: readonly string[]): BuildOptions | number {
  const parsed: BuildOptions = { version: '', os: '', arch: '', out: 'dist' };
  const { tokens } = parseArgs({
    args: [...argv],
    options: { version: { type: 'string' }, os: { type: 'string' }, arch: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  for (const token of tokens) {
    if (token.kind === 'option' && token.name === 'help') {
      console.log(USAGE);
      return 0;
    }
    if (token.kind === 'option' && ['version', 'os', 'arch', 'out'].includes(token.name)) {
      // A flag with no word after it names the empty value, which the checks below refuse: `--version` alone is no
      // release version, and `--out` alone is the checkout's own folder.
      parsed[token.name as 'version' | 'os' | 'arch' | 'out'] = typeof token.value === 'string' ? token.value : '';
      continue;
    }
    const word = token.kind === 'positional' ? token.value : token.kind === 'option-terminator' ? '--' : token.inlineValue === true ? `${token.rawName}=${typeof token.value === 'string' ? token.value : ''}` : token.rawName;
    console.error(`unknown option ${JSON.stringify(word)}`);
    console.error(USAGE);
    return 2;
  }
  if (parsed.os === '') parsed.os = process.platform === 'win32' ? 'windows' : process.platform;
  if (parsed.arch === '') parsed.arch = process.arch;
  if (parsed.os !== 'linux' && parsed.os !== 'darwin' && parsed.os !== 'windows') {
    console.error(`--os ${JSON.stringify(parsed.os)} names no released platform: the release builds linux, darwin and windows`);
    return 2;
  }
  if (parsed.os === 'windows' && parsed.arch === 'arm64') {
    console.error('Windows arm64 is not supported: this release does not include a Windows arm64 binary');
    return 2;
  }
  if (parsed.arch !== 'x64' && parsed.arch !== 'arm64') {
    console.error(`--arch ${JSON.stringify(parsed.arch)} names no released architecture: the release builds x64 and arm64`);
    return 2;
  }
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(parsed.version)) {
    console.error(`--version ${JSON.stringify(parsed.version)} is no release version: the file the binary embeds answers read as "x.y.z" text`);
    return 2;
  }
  return parsed;
}

/** Lays the embed tree the binary reads: `wiki-app` (the dist, its stamp out) and `version` (the text). */
function stageAssets(stage: string, options: BuildOptions): { ok: true } | { ok: false; message: string } {
  // Build the embedded app here, so callers do not need a separate app-build step.
  const appFolder = join(REPO_ROOT, 'wiki', 'app');
  // A release never trusts a pre-existing dist (including one built by hand without a source stamp). Build it here
  // so the bundled renderer assets and the app always come from the same source tree as the binary.
  rmSync(join(appFolder, 'dist'), { recursive: true, force: true });
  const built = ensureBuilt({ appFolder, env: process.env }, (line) => console.log(line));
  if (!built.ok) return { ok: false, message: built.message };
  const sourceDist = join(appFolder, 'dist');
  if (!existsSync(join(sourceDist, 'index.html'))) {
    return { ok: false, message: `the wiki app's built files are not at ${join(sourceDist, 'index.html')} after the build in ${appFolder}` };
  }
  const wikiApp = join(stage, 'wiki-app');
  cpSync(sourceDist, join(wikiApp, 'dist'), { recursive: true });
  // Archify's text metrics are bundled into the read worker. Its locale module
  // resolves ../../locales from the compiled worker at src/graph/read-worker.js.
  cpSync(join(sourceDist, 'archify', 'vendor', 'archify', 'locales'), join(stage, 'locales'), { recursive: true });
  console.log(`embedded wiki index sha256 ${createHash('sha256').update(readFileSync(join(sourceDist, 'index.html'))).digest('hex')}`);
  // The dist of a working checkout carries the app-folder stamp its own
  // sources hash; inside the binary there are no sources to compare with,
  // so the stamp would make every start want a rebuild. The embedded dist
  // ships without it: a dist with no stamp record is served as it stands.
  const stamp = join(wikiApp, 'dist', '.sources-hash');
  if (existsSync(stamp)) rmSync(stamp);
  rmSync(join(wikiApp, 'dist', 'node_modules'), { recursive: true, force: true });
  writeFileSync(join(stage, 'version'), `${options.version}\n`);
  return { ok: true };
}

/** One port nothing on this machine holds right now: the free port the smoke names for the server; undefined when none can be found. */
async function freePort(): Promise<number | undefined> {
  return await new Promise((answer) => {
    const listener = netServer();
    listener.once('error', () => answer(undefined));
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      listener.close(() => answer(port > 0 ? port : undefined));
    });
  });
}

/** A folder outside the checkout to run the built binary from: the draft's own home. */
function resideElsewhere(products: string): string {
  return dirname(products);
}

/** The state file and the log the background server keeps in a products home (`src/product/daemon.ts`). */
const DAEMON_STATE = '.madarch-daemon.json';
const DAEMON_LOG = '.madarch-daemon.log';

/** The tail of a text file, for a failure that must carry what a child said; empty where it cannot be read. */
function tailOf(path: string, limit = 4000): string {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return text.slice(Math.max(0, text.length - limit));
  } catch { return ''; }
}

/** Whether a process id still names a live process (a permission-denied one does). */
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The process id the products home's server recorded, or undefined where it recorded none. */
function recordedServerPid(products: string): number | undefined {
  try {
    const state = JSON.parse(readFileSync(join(products, DAEMON_STATE), 'utf8')) as { pid?: number };
    return Number.isInteger(state.pid) ? state.pid! : undefined;
  } catch { return undefined; }
}

/** The server's own log, carried into a failure so the build log says why it did not come up. */
function daemonLog(products: string): string {
  const log = tailOf(join(products, DAEMON_LOG));
  return log === '' ? '' : `\nthe server's log at ${join(products, DAEMON_LOG)} said:\n${log}`;
}

/** What `new --json` prints of a run that started the home's server. */
interface NewFacts { folder?: string; url?: string; port?: number; reused?: boolean }

/**
 * The smoke's own run: `new --json` creates a draft in the scratch home on a
 * free port of the smoke's own and lets the home's background server serve it.
 * The address is the one the command printed — never one the smoke guessed —
 * and the product's API is asked for the draft (which opens the graph store);
 * the home is listed, and the server is stopped again whatever happened.
 * Answers the failure, whole and naming what to read, or undefined when the
 * smoke passed and no server process of it is left.
 */
async function smokeServing(outfile: string, home: string): Promise<string | undefined> {
  const products = join(home, 'products');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Madarch Build Smoke', GIT_AUTHOR_EMAIL: 'build@example.invalid',
    GIT_COMMITTER_NAME: 'Madarch Build Smoke', GIT_COMMITTER_EMAIL: 'build@example.invalid',
    // madarch's own wiki is installed in the madarch home: the smoke's, never the machine's.
    MADARCH_HOME: home,
    // The build smoke runs on shared CI runners, where the first graph read can pass the product's 30 s default.
    // This budget is only for the daemon `init` starts here: its environment carries it through, and ordinary
    // servers keep the product's default.
    MADARCH_READ_DEADLINE_MS: '120000',
  };
  // A port of the smoke's own, found free on the machine: the facts the
  // command prints must name it, so a server that took another port — or
  // ignored the flag and kept 4180 — fails the smoke.
  const port = await freePort();
  if (port === undefined) return 'the smoke could not find a free port on 127.0.0.1 to start the server on';
  let failure: string | undefined;
  try {
    failure = await createsAndServes(outfile, products, port, env);
    if (failure === undefined) failure = listsTheDraft(outfile, products);
  } finally {
    const stopped = stopsTheServer(outfile, products);
    if (stopped !== undefined) failure = failure === undefined ? stopped : `${failure}\n${stopped}`;
  }
  return failure;
}

/** Exercise the installed binary's local sign-in without retaining or logging its credentials. */
async function signInToSmokeWiki(outfile: string, products: string, env: NodeJS.ProcessEnv, address: string): Promise<Record<string, string>> {
  const origin = new URL(address).origin;
  const login = spawnSync(outfile, ['login', '--home', products, '--no-open'], {
    encoding: 'utf8', timeout: 30_000, env, cwd: resideElsewhere(products),
  });
  if (login.status !== 0) throw new Error('The built binary did not issue a local sign-in link.');
  const link = localSignInUrl(login.stdout, origin);
  const page = await fetch(origin + '/login', { redirect: 'error' });
  if (!page.ok || !(await page.text()).includes('<div id="root"')) throw new Error(`The sign-in page answered HTTP ${page.status}.`);
  return await exchangeLocalSignIn(link);
}

/** Runs `init` in the scratch home on the port it was given, and waits for its product's API to answer with the draft's id. */
export async function createsAndServes(outfile: string, products: string, port: number, env: NodeJS.ProcessEnv, timeout = 120_000): Promise<string | undefined> {
  // Every run stands outside the checkout, the way an installed binary does:
  // a server the binary could only start with the repository beside it would
  // be no release.
  let logOffset = 0;
  try { logOffset = readFileSync(join(products, DAEMON_LOG)).length; } catch { /* A new home has no log yet. */ }
  const created = spawnSync(outfile, ['init', '--home', products, '--port', String(port), '--template', 'everything', '--json', '--no-open'], { encoding: 'utf8', timeout, env, cwd: resideElsewhere(products) });
  const said = `${created.stdout ?? ''}${created.stderr ?? ''}`.trim();
  if (created.status !== 0) {
    const details: string[] = [];
    if (created.error !== undefined) {
      const code = (created.error as NodeJS.ErrnoException).code;
      details.push(`error ${code ?? 'unknown'}`);
      if (code === 'ETIMEDOUT') details.push('build smoke exhausted its init wait budget');
    }
    if (created.signal !== null) details.push(`init signal ${created.signal}`);
    if (typeof created.status === 'number') details.push(`exit ${created.status}`);
    if (details.length === 0) details.push('unknown failure');
    let phase = 'phase not recorded';
    try {
      const log = readFileSync(join(products, DAEMON_LOG)).subarray(logOffset).toString('utf8');
      const lines = log.split('\n');
      lines.pop();
      for (const line of lines) {
        const match = /^madarch-start-phase: (sandbox|databases|manifests|browser-authorization|listener)$/.exec(line);
        if (match !== null) phase = `last start phase: ${match[1]}`;
      }
    } catch { /* Log may not have been created. */ }
    return `the built binary could not create a draft, open the graph store and serve it (${details.join(', ')}; ${phase}): ${said}${daemonLog(products)}`;
  }
  const line = (created.stdout ?? '').trim().split('\n').filter((part) => part !== '').at(-1) ?? '';
  let facts: NewFacts;
  try { facts = JSON.parse(line) as NewFacts; } catch {
    return `the built binary created a draft but printed no facts to read its address from: ${said}`;
  }
  if (typeof facts.url !== 'string' || !facts.url.startsWith('http://127.0.0.1:') || !facts.url.endsWith('/')) {
    return `the built binary printed no wiki address for the draft it created (--json printed ${line}): ${said}`;
  }
  // The port it was given is the port the server took: the address the
  // command prints is the one the smoke reads it in.
  if (facts.port !== port) {
    return `the built binary served the draft on port ${String(facts.port)} though it was started on the free port ${port} it was given (--json printed ${line})`;
  }
  if (!facts.url.includes(`:${facts.port}/`)) {
    return `the built binary's wiki address ${facts.url} does not name the port its own facts record (${facts.port})`;
  }
  if (facts.reused !== false) {
    return `the built binary reused a server in a products home it had just made (--json printed ${line})`;
  }
  const anonymous = await fetch(`${facts.url}api/product`, { redirect: 'error' });
  if (anonymous.status !== 401) return `The built wiki answered an anonymous product request with HTTP ${anonymous.status}.`;
  let headers: Record<string, string>;
  try { headers = await signInToSmokeWiki(outfile, products, env, facts.url); }
  catch (error) { return error instanceof Error ? error.message : String(error); }
  // First use provisions PostgreSQL and publishes the catalogue of the everything draft. The listener answers while
  // publication is still pending, so the smoke gives the graph its own bounded wait after startup.
  const catalogueReadyMs = 180_000;
  const deadline = Date.now() + catalogueReadyMs;
  let lastStatus = '';
  while (Date.now() < deadline) {
    try {
      // The wiki the binary carries is the knowledge wiki: its status answers for the draft, and the app's entry page loads.
      const answer = await fetch(`${facts.url}api/product`, { headers });
      if (answer.ok && (await answer.text()).includes('"id"')) {
        // Nothing was filled: the draft's manifest stands in its repository and the graph holds none of it, so the
        // status reads `not-filled` and the fill is idle. The smoke presses nothing.
        const status = await fetch(`${facts.url}api/status`, { headers });
        const body = await status.text();
        lastStatus = `api/status answered HTTP ${status.status}: ${body}`;
        if (status.ok) {
          const state = JSON.parse(body) as { manifest?: string; fill?: { state?: string } };
          if (state.manifest !== 'not-filled') return `the built binary's draft reads "${String(state.manifest)}", and nothing was filled: it must read "not-filled" until a person presses Fill${daemonLog(products)}`;
          if (state.fill?.state !== 'idle') return `the built binary's draft fill is "${String(state.fill?.state)}", and the smoke pressed nothing${daemonLog(products)}`;
          const page = await fetch(facts.url, { headers });
          if (!page.ok || !(await page.text()).includes('<div id="root"')) return `the built binary did not serve the embedded wiki app's entry page at ${facts.url} (HTTP ${page.status})`;
          // The binary carries the vendored archify renderer inside its embedded wiki app (madarch-64o5.97): a fresh
          // draft's catalogue entity is enough to draw one, and the answer is the renderer's own page, never JSON.
          const asked = await fetch(`${facts.url}graphql`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ catalogueEntity(name: "code.file") { id } }' }) });
          if (asked.ok) {
            const found = await asked.json().catch(() => undefined) as { data?: { catalogueEntity?: { id?: string } } } | undefined;
            const entity = found?.data?.catalogueEntity?.id;
            if (typeof entity !== 'string') return `the built binary's wiki answered no catalogue entity for code.file (GET /graphql answered ${String(asked.status)}): the diagram smoke cannot ask for a picture${daemonLog(products)}`;
            const diagram = await fetch(`${facts.url}render/diagram?entity=${encodeURIComponent(entity)}&format=archify&lang=ru`, { headers });
            const drawn = await diagram.text();
            if (!diagram.ok || !drawn.toLowerCase().includes('<!doctype html') || !drawn.includes('data-node-id')) {
              return `the built binary did not draw an archify diagram (HTTP ${String(diagram.status)}, ${String(drawn.length)} bytes): the vendored renderer is not carried, or it failed${daemonLog(products)}`;
            }
            // The wiki reads the graph through `/graphql`; there is no server-rendered frame to smoke any more.
            return undefined;
          }
          // The draft's catalogue is still being published: the diagram waits for it, as every page does.
          lastStatus = `POST /graphql answered HTTP ${String(asked.status)} while the draft's catalogue was being published`;
        }
      }
    } catch { /* the product's API is still coming up, or its store is opening */ }
    await new Promise((done) => setTimeout(done, 200));
  }
  return `the built binary created a draft but its graph at ${facts.url}graphql did not become ready within ${catalogueReadyMs / 1000} s: ${said}${lastStatus === '' ? '' : `\n${lastStatus}`}${daemonLog(products)}`;
}

/** Lists the scratch home: the draft the graph store holds is the one the list names. */
function listsTheDraft(outfile: string, products: string): string | undefined {
  const list = spawnSync(outfile, ['list', '--home', products], { encoding: 'utf8', timeout: 60_000, cwd: resideElsewhere(products) });
  if (list.status !== 0 || !(list.stdout ?? '').includes('idea-')) {
    return `the built binary could not list the graph-backed draft (exit ${String(list.status)}): ${(list.stderr ?? '').trim()}`;
  }
  return undefined;
}

/**
 * Stops the server this smoke started and proves nothing of it is left: the
 * process it recorded is gone and the home reports no server. Answers the
 * failure, or undefined when the home is quiet again.
 */
function stopsTheServer(outfile: string, products: string): string | undefined {
  const pid = recordedServerPid(products);
  const stop = spawnSync(outfile, ['stop', '--home', products], { encoding: 'utf8', timeout: 60_000, cwd: resideElsewhere(products) });
  const problems: string[] = [];
  if (stop.status !== 0) problems.push(`the smoke could not stop the server it started (madarch stop exit ${String(stop.status)}): ${(stop.stderr ?? '').trim()}`);
  const status = spawnSync(outfile, ['status', '--home', products], { encoding: 'utf8', timeout: 60_000, cwd: resideElsewhere(products) });
  if (status.status !== 0 || (status.stdout ?? '').trim() !== 'not running') {
    problems.push(`the products home still reports its server after the smoke stopped it (madarch status exit ${String(status.status)}): ${((status.stdout ?? '') + (status.stderr ?? '')).trim()}`);
  }
  if (pid !== undefined && processAlive(pid)) problems.push(`the server the smoke started (pid ${pid}) is still running after madarch stop${daemonLog(products)}`);
  return problems.length === 0 ? undefined : problems.join('\n');
}

async function main(argv: readonly string[]): Promise<number> {
  const options = buildOptions(argv);
  if (typeof options === 'number') return options;
  const versionRefusal = bunVersionRefusal(Bun.version, bunPinsOf());
  if (versionRefusal !== undefined) {
    console.error(versionRefusal);
    return 2;
  }
  const stage = createBuildScratch();
  try {
    const staged = stageAssets(stage, options);
    if (!staged.ok) {
      console.error(staged.message);
      return 2;
    }
    const artifact = `madarch-${options.os}-${options.arch}${options.os === 'windows' ? '.exe' : ''}`;
    const outfile = resolve(options.out, artifact);
    const target = options.os === 'darwin' ? `bun-darwin-${options.arch}` : options.os === 'windows' ? `bun-windows-${options.arch}` : `bun-linux-${options.arch}`;
    // Compile with the interpreter this process runs on, the one the check above proved matches the pins: a `bun` on
    // PATH could be another version, and the binary answers Bun.version of the interpreter that compiled it.
    const run = spawnSync(process.execPath, [
      'build', '--compile', '--compile-autoload-package-json', join(REPO_ROOT, 'scripts', 'madarch.ts'), join(REPO_ROOT, 'src', 'graph', 'read-worker.ts'),
      '--asset', join(stage, 'wiki-app'), '--asset', join(stage, 'version'),
      '--asset', join(stage, 'locales'),
      '--target', target, '--outfile', outfile,
    ], { encoding: 'utf8' });
    const said = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim();
    if (run.status !== 0 || !existsSync(outfile) || statSync(outfile).size === 0) {
      console.error(`the binary could not be built for ${options.os}/${options.arch} (exit ${String(run.status)})${said === '' ? '' : ':\n' + said}`);
      return 1;
    }
    // A binary of another operating system or architecture cannot run on this box: the build is what this command owes
    // there, and it says so rather than failing the smoke with an exec error (`--os windows` on a Linux checkout, which
    // is how a cross target is checked without its runner).
    if (options.os !== process.platform || options.arch !== process.arch) {
      console.log(`built ${outfile} (version ${options.version}, cross target ${options.os}/${options.arch}: the smoke cannot run it on ${process.platform}/${process.arch})`);
      return 0;
    }
    // Smoke: the binary answers its version; the scratch home's draft, served
    // by the background server, runs the graph through, and the smoke stops
    // that server again whatever happens below.
    const version = spawnSync(outfile, ['version'], { encoding: 'utf8', cwd: stage });
    const saidVersion = (version.stdout ?? '').trim() || (version.stderr ?? '').trim();
    if (version.status !== 0 || (version.stdout ?? '').trim() !== `version: ${options.version}`) {
      console.error(`the built binary answered no version (exit ${String(version.status)}): ${saidVersion}`);
      return 1;
    }
    const smoke = await smokeServing(outfile, mkdtempSync(join(stage, 'home-')));
    if (smoke !== undefined) {
      console.error(smoke);
      return 1;
    }
    console.log(`built ${outfile} (version ${options.version}, graph-store smoke ok)`);
    return 0;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
