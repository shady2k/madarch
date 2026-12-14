#!/usr/bin/env bun
import { exchangeLocalSignIn } from '../src/product-wiki/browser-session.js';
import { localSignInUrl } from './local-sign-in.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { prepareStoreAcceptanceFixture } from './clean-install-fixture.js';
import { authorizationStoreOf } from '../src/adapters/browser-authorization.js';
import { clusterPaths } from '../src/adapters/postgres-cluster.js';
import { postgresInstallFolder, postgresProgram } from '../src/adapters/postgres-builds.js';
import { stopChildWithin } from '../src/product/child-stop.js';

// The very first statement: a walk that never gets further says so, and CI shows this line or none at all.
process.stderr.write('walk: start\n');

interface Options { binary: string; os: string; arch: string; cleanStart: boolean; browser: boolean }
function args(argv: string[]): Options {
  const result: Options = { binary: '', os: process.platform, arch: process.arch, cleanStart: false, browser: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--clean-start') { result.cleanStart = true; continue; }
    if (key === '--browser') { result.browser = true; continue; }
    if (key === '--binary' || key === '--os' || key === '--arch') {
      const value = argv[++i] ?? '';
      if (key === '--binary') result.binary = value;
      else if (key === '--os') result.os = value;
      else result.arch = value;
      continue;
    }
    throw new Error(`unknown option ${key}`);
  }
  if (!result.binary) throw new Error('give --binary <built release binary>');
  if (result.browser && (!result.cleanStart || result.os !== 'linux' || process.platform !== 'linux')) {
    throw new Error('--browser requires --clean-start on Linux');
  }
  return result;
}
const options = args(process.argv.slice(2));
const platform = options.os === 'windows' ? 'win32' : options.os;
const platformKey = `${platform}-${options.arch}`;
const work = mkdtempSync(join(tmpdir(), 'madarch clean install-'));
const packages = join(work, 'packages');
const platformPackage = join(packages, `@madarch-${platformKey}`);
const packagedBinary = join(platformPackage, 'bin', platform === 'win32' ? 'madarch.exe' : 'madarch');
const install = join(work, 'install');
const binary = resolve(options.binary);
const packageBuilder = resolve('scripts/build-npm-package.ts');
// cmd.exe does not quote an argument array when shell=true (npm/npx are .cmd launchers).
const shellParameters = (parameters: string[]): string[] => process.platform === 'win32'
  ? parameters.map((value) => `"${value}"`)
  : parameters;
/**
 * Every step's own bound: a walk may fail, but a step of it never waits without end. A step that outlives its bound has
 * its whole process tree ended and printed, so a stuck command names itself instead of holding the job for an hour.
 */
const STEP_TIMEOUT_MS = 240_000;
const STATUS_TIMEOUT_MS = 60_000;

/** The processes of one pid's tree, for a step that ran past its bound: pid, parent and command line. */
function treeOf(pid: number): string {
  const rows: string[] = [];
  const tree = new Set<number>([pid]);
  if (process.platform === 'win32') {
    const query = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
    const answer = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', timeout: 30_000 });
    try {
      const value = JSON.parse(answer.stdout) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine?: string } | { ProcessId: number; ParentProcessId: number; Name: string; CommandLine?: string }[];
      const all = Array.isArray(value) ? value : [value];
      for (let grew = true; grew;) { grew = false; for (const row of all) if (tree.has(row.ParentProcessId) && !tree.has(row.ProcessId)) { tree.add(row.ProcessId); grew = true; } }
      for (const row of all) if (tree.has(row.ProcessId)) rows.push(`${String(row.ProcessId)} ${String(row.ParentProcessId)} ${row.Name} ${(row.CommandLine ?? '').slice(0, 140)}`);
    } catch { rows.push(`${String(pid)} (the tree could not be read)`); }
    return rows.join('\n');
  }
  try {
    const all: { pid: number; ppid: number; cmd: string }[] = [];
    for (const id of readdirSync('/proc')) {
      if (!/^\d+$/.test(id)) continue;
      try {
        const stat = readFileSync(`/proc/${id}/stat`, 'utf8');
        const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        all.push({ pid: Number(id), ppid: Number(after[1]), cmd: readFileSync(`/proc/${id}/cmdline`, 'utf8').split('\0').join(' ').slice(0, 140) });
      } catch { /* gone */ }
    }
    for (let grew = true; grew;) { grew = false; for (const row of all) if (tree.has(row.ppid) && !tree.has(row.pid)) { tree.add(row.pid); grew = true; } }
    for (const row of all) if (tree.has(row.pid)) rows.push(`${String(row.pid)} ${String(row.ppid)} ${row.cmd}`);
  } catch { rows.push(`${String(pid)} (the tree could not be read)`); }
  return rows.join('\n');
}

/** Ends a step's whole tree: its process group on POSIX, `taskkill /T` on Windows. */
function endTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') { spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { encoding: 'utf8', timeout: 10_000 }); return; }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

/** Runs one step: says so first on stderr, streams what it prints, and ends its tree when it outlives its bound. */
async function runStep(label: string, command: string, parameters: string[], cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env, timeoutMs: number = STEP_TIMEOUT_MS, echoStdout = true): Promise<{ status: number; stdout: string; stderr: string }> {
  // stderr, so CI shows where a walk is the moment it is there: stdout of a step is its own, and it is asked for later.
  process.stderr.write(`walk: ${label}\n`);
  const shell = process.platform === 'win32' && command.toLowerCase().endsWith('.cmd');
  const child = spawn(command, shell ? shellParameters(parameters) : parameters, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', shell });
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8').on('data', (part: string) => { stdout += part; if (echoStdout) process.stdout.write(part); });
  child.stderr?.setEncoding('utf8').on('data', (part: string) => { stderr += part; process.stderr.write(part); });
  const ended = new Promise<number | null>((answer) => {
    child.once('error', (error) => {
      const message = `${label}: ${error.message}\n`;
      stderr += message;
      process.stderr.write(message);
      answer(null);
    });
    child.once('close', (code) => answer(code));
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((answer) => { timer = setTimeout(() => answer('timeout'), timeoutMs); });
  const outcome = await Promise.race([ended, timedOut]);
  if (timer !== undefined) clearTimeout(timer);
  if (outcome === 'timeout') {
    process.stderr.write(`walk: ${label} did not end within ${String(timeoutMs)} ms; ending its process tree:\n${treeOf(child.pid ?? 0)}\n`);
    endTree(child.pid);
    return { status: 1, stdout, stderr };
  }
  return { status: outcome ?? 1, stdout, stderr };
}

function stepDiagnostics(step: { stderr: string }): string {
  const diagnostic = step.stderr.trim();
  return diagnostic === '' ? '' : `\n${diagnostic}`;
}

const buildPlatform = (await runStep('build the platform package', 'bun', [packageBuilder, '--version', '0.0.1', '--os', platform, '--arch', options.arch, '--packages-dir', packages, '--binary', binary])).status;
if (buildPlatform !== 0) process.exit(buildPlatform);
const buildWrapper = (await runStep('build the wrapper package', 'bun', [packageBuilder, '--version', '0.0.1', '--wrapper', '--local-walk', '--local-platform', platformKey, '--packages-dir', packages])).status;
if (buildWrapper !== 0) process.exit(buildWrapper);
const installCode = (await runStep('install the packages', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--install-links', '--no-save', '--prefix', install, join(packages, 'madarch'), platformPackage])).status;
if (installCode !== 0) process.exit(installCode);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npxArgs = ['--yes', 'madarch'];
const home = join(work, 'products');
const env = { ...process.env, MADARCH_HOME: work, GIT_AUTHOR_NAME: 'Madarch Clean Walk', GIT_AUTHOR_EMAIL: 'walk@example.invalid', GIT_COMMITTER_NAME: 'Madarch Clean Walk', GIT_COMMITTER_EMAIL: 'walk@example.invalid' };
function requireAuthorizationStopped(productsHome: string): void {
  const pidFile = join(clusterPaths(authorizationStoreOf(productsHome)).dataDir, 'postmaster.pid');
  if (existsSync(pidFile)) throw new Error(`${pidFile}:1: authorization PostgreSQL is still recorded after madarch stop`);
}
async function removeWork(): Promise<void> {
  for (const productsHome of [home, join(work, 'clean-start', 'products')]) {
    if (!existsSync(productsHome)) continue;
    // npm packaging makes the binary executable even when the downloaded artifact has lost its mode bits.
    const stopped = await runStep('madarch stop before removing the walk folder', packagedBinary, ['stop', '--home', productsHome], process.cwd(), env);
    if (stopped.status !== 0) throw new Error(`could not stop the walk's server at ${productsHome} (exit ${stopped.status})${stepDiagnostics(stopped)}`);
    requireAuthorizationStopped(productsHome);
  }
  rmSync(work, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 20 : 0, retryDelay: 100 });
}
/** One port nothing on this machine holds right now: the port the walk's own server is named on, never 4180. */
async function freePort(): Promise<number> {
  return await new Promise((answer) => {
    const listener = createServer();
    listener.once('error', () => answer(0));
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      listener.close(() => answer(port === 4180 ? 0 : port));
    });
  });
}

/** Live Windows ownership proof: verifies `endWindowsProcesses` refuses a mismatched creation time and kills an exact match. */
async function verifyWindowsProcessOwnership(): Promise<void> {
  const { listWindowsProcesses, endWindowsProcesses } = await import('../src/adapters/windows-processes.js');
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  const exited = new Promise<void>((done) => { sleeper.once('close', () => done()); sleeper.once('error', () => done()); });
  const isRunning = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
  };
  try {
    const pid = sleeper.pid;
    if (pid === undefined) throw new Error('Windows ownership check could not spawn a sleeper process');
    const listed = listWindowsProcesses();
    if (listed === undefined) throw new Error('Windows ownership check could not list Windows processes');
    const row = listed.find((one) => one.pid === pid);
    if (row === undefined || row.created === undefined) throw new Error(`Windows ownership check could not read created timestamp for sleeper pid ${pid}`);
    const wrong = endWindowsProcesses([{ pid, created: row.created - 1_000_000 }]);
    if (wrong === undefined) throw new Error('Windows ownership check: endWindowsProcesses failed on mismatched created timestamp');
    if (wrong.held.includes(pid)) throw new Error(`Windows ownership check: pid ${pid} was held despite mismatched created timestamp`);
    if (!isRunning(pid)) throw new Error(`Windows ownership check: pid ${pid} stopped after mismatched created timestamp`);
    const right = endWindowsProcesses([{ pid, created: row.created }]);
    if (right === undefined) throw new Error('Windows ownership check: endWindowsProcesses failed on matching created timestamp');
    if (!right.held.includes(pid)) throw new Error(`Windows ownership check: pid ${pid} was not held on matching created timestamp`);
    if (right.left.includes(pid)) throw new Error(`Windows ownership check: pid ${pid} remained in left after matching termination`);
    await Promise.race([exited, new Promise((done) => setTimeout(done, 1_000))]);
    if (isRunning(pid)) throw new Error(`Windows ownership check: pid ${pid} is still running after matching termination`);
  } finally {
    try { sleeper.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

async function checkCleanStartBrowser(base: string, link: URL): Promise<void> {
  const { resolveBrowserExecutable } = await import('./chromium.js');
  const { default: puppeteer } = await import('puppeteer');
  const browser = await puppeteer.launch({
    executablePath: resolveBrowserExecutable(), headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'], defaultViewport: { width: 1440, height: 1100 },
  });
  try {
    const page = await browser.newPage();
    const problems: string[] = [];
    const origin = new URL(base).origin;
    page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
    page.on('pageerror', (error) => problems.push(`pageerror: ${String(error)}`));
    page.on('response', (response) => {
      if (response.status() >= 400 && new URL(response.url()).origin === origin) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    try {
      await page.goto(link.href, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('button');
      const exchanged = page.waitForResponse(response => response.url() === origin + '/api/login' && response.request().method() === 'POST');
      await page.click('button');
      if ((await exchanged).status() !== 204) throw new Error('The browser did not receive a local session.');
      await page.waitForFunction(() => location.pathname.startsWith('/products/'));
      if (page.url() !== base) await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="first-run"]');
      // The change stream stays open while the page's startup reads finish.
      await page.waitForNetworkIdle({ concurrency: 1 });
      const skipRole = '[data-testid="role-first-skip"]';
      if (await page.$(skipRole) !== null) {
        await page.click(skipRole);
        await page.waitForSelector(skipRole, { hidden: true });
        await page.waitForNetworkIdle({ concurrency: 1 });
      }
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      if (html.includes('/$bunfs/') || html.includes('~BUN')) problems.push('engine bundle location in the rendered page');
    } catch (error) {
      problems.push(String(error));
    } finally {
      const folder = process.env.RUNNER_TEMP ?? mkdtempSync(join(tmpdir(), 'madarch clean start screenshot-'));
      const screenshot = join(folder, 'clean-start-home.png');
      await page.screenshot({ path: screenshot });
      console.log(`Clean start screenshot: ${screenshot}`);
    }
    if (problems.length > 0) throw new Error(`${base} failed the Chromium clean start checks:\n${problems.join('\n')}`);
    console.log('Chromium clean start: zero console errors, page errors or product HTTP errors, and no bundle paths in the DOM');
  } finally {
    await browser.close();
  }
}

const cleanWalkSessions = new Map<string, Record<string, string>>();

function ownerRequest(address: URL | string, init: RequestInit = {}): Promise<Response> {
  const origin = new URL(address).origin;
  const session = cleanWalkSessions.get(origin);
  if (session === undefined) throw new Error(`The walk has no browser session for ${origin}.`);
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(session)) headers.set(name, value);
  return fetch(address, { ...init, headers, redirect: 'error' });
}

async function checkCleanStartApi(base: string, readAsOwner: typeof ownerRequest): Promise<void> {
  const jsonHeaders = { 'content-type': 'application/json' };
  const read = async (path: string, init?: RequestInit): Promise<string> => {
    const url = new URL(path, base);
    const request = `${init?.method ?? 'GET'} ${url}`;
    const response = await readAsOwner(url, { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS), ...init }).catch((error: unknown) => {
      throw new Error(`${request} could not be fetched: ${String(error)}`, { cause: error });
    });
    const body = await response.text();
    if (response.status !== 200) throw new Error(`${request} answered HTTP ${response.status}: ${body}`);
    return body;
  };
  const graphql = new URL('graphql', base);
  const until = Date.now() + STATUS_TIMEOUT_MS;
  let navigation: { data?: { navigation?: { kinds?: { kind: string }[] } }; errors?: unknown };
  for (;;) {
    const response = await readAsOwner(graphql, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ query: '{ navigation { kinds { kind } } }' }),
      signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
    });
    const body = await response.text();
    if (response.status === 200) { navigation = JSON.parse(body) as typeof navigation; break; }
    if (response.status !== 503 || !response.headers.has('retry-after') || Date.now() >= until) {
      throw new Error(`POST ${graphql} did not return navigation after publication (HTTP ${response.status}): ${body}`);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  const kinds = navigation.data?.navigation?.kinds;
  if (navigation.errors !== undefined || !Array.isArray(kinds) || kinds.length === 0
    || !kinds.every((entry) => typeof entry?.kind === 'string' && entry.kind !== '')) {
    throw new Error(`POST ${graphql} returned no usable navigation kinds: ${JSON.stringify(navigation.errors ?? navigation.data)}`);
  }
  if (!(await read('')).includes('<div id="root"')) throw new Error(`GET ${base} did not return the wiki app shell`);
  const selected = kinds.map(({ kind }) => kind);
  const plansPath = 'api/fill-plans';
  for (const pluginsOnly of [false, true]) {
    const body = await read(plansPath, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ selected, pluginsOnly }) });
    const { plan } = JSON.parse(body) as { plan?: { errors?: unknown } };
    if (!Array.isArray(plan?.errors) || plan.errors.length !== 0) {
      throw new Error(`POST ${new URL(plansPath, base)} with pluginsOnly=${pluginsOnly} expected a plan with an empty errors array: ${body}`);
    }
  }
  const count = JSON.parse(await read('api/problems?count=1')) as { open?: number };
  const listing = JSON.parse(await read('api/problems')) as { problems?: unknown[] };
  if (count.open !== 0 || !Array.isArray(listing.problems) || listing.problems.length !== 0) {
    throw new Error(`GET ${base}api/problems: expected zero problems, got open=${String(count.open)}, listed=${String(listing.problems?.length)}`);
  }
  console.log(`Clean start API: wiki shell, both fill-plan modes for ${selected.length} navigation kinds, and zero problems`);
}

async function serveCheck(): Promise<string> {
  /** Runs one `npx madarch` command to its end, the way a person does, and answers what it printed. */
  const runMadarch = async (command: string, extra: string[]): Promise<{ status: number; stdout: string; stderr: string }> =>
    await runStep(`npx madarch ${command}`, npx, [
      ...npxArgs, command, ...extra, ...(['start', 'login'].includes(command) ? ['--no-open'] : []),
    ], install, env, 190_000, !['start', 'login'].includes(command));
  const openSession = async (productsHome: string, base: string): Promise<URL> => {
    const login = await runMadarch('login', ['--home', productsHome]);
    if (login.status !== 0) throw new Error(`The installed command could not issue a sign-in link (exit ${login.status})${stepDiagnostics(login)}`);
    try { return localSignInUrl(login.stdout, new URL(base).origin); }
    catch (error) { throw new Error(`${(error as Error).message}${stepDiagnostics(login)}`, { cause: error }); }
  };
  const signIn = async (productsHome: string, base: string): Promise<void> => {
    const link = await openSession(productsHome, base);
    cleanWalkSessions.set(link.origin, await exchangeLocalSignIn(link));
  };
  /** The product API answers the draft's id at an address the command printed. */
  const waitForProduct = async (url: string): Promise<boolean> => {
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      try {
        const answer = await ownerRequest(`${url}api/product`);
        if (answer.ok && (await answer.text()).includes('"id"')) return true;
      } catch { /* the server has not answered yet */ }
      await new Promise((done) => setTimeout(done, 150));
    }
    return false;
  };
  /** Stops the home's server the way the command says, and proves no server is left. */
  const stopServer = async (productsHome = home): Promise<void> => {
    const stopped = await runMadarch('stop', ['--home', productsHome]);
    // The stop names on stderr why it failed: the walk's own message carries those words, since the CI summary shows
    // the error and not the commands' output.
    if (stopped.status !== 0 || !stopped.stdout.includes('stopped')) throw new Error(`npx madarch stop did not stop the server the walk started (exit ${stopped.status})${stepDiagnostics(stopped)}`);
    requireAuthorizationStopped(productsHome);
    const status = await runMadarch('status', ['--home', productsHome]);
    if (status.status !== 0 || status.stdout.trim() !== 'not running') throw new Error(`npx madarch status did not confirm shutdown (exit ${status.status}): ${status.stdout.trim()}${stepDiagnostics(status)}`);
  };
  /**
   * The preparation page's isolation question (madarch-64o5.86), answered the way its person answers it: a machine that
   * cannot confine a plugin says so in one sentence, and the person presses «run them without isolation» on that page.
   * The walk reads the page's own answer (`/api/settings`) and presses the same button (that answer's POST), because a
   * walk without a terminal answers a question as a person does, never through a variable or a hidden flag. Windows has
   * no plugin sandbox at all: the probe answers "this system has no plugin sandbox" there, the page asks the same
   * question a Linux machine without delegation gets, and the same press answers it. A machine that confines plugins
   * asks nothing, and nothing is written.
   */
  const answerIsolation = async (url: string): Promise<void> => {
    const settingsFile = join(work, 'settings.json');
    // The wiki publishes a draft's catalogue for about fifteen seconds after its server starts (measured 2026-11-15 on
    // Linux arm64: 14 s from init to the page's first answer), and until then that page's own answer says the catalogue
    // is being published. The walk waits for the page, as its person does, and names the bound when it never comes.
    const until = Date.now() + 120_000;
    const settingsAnswer = async (): Promise<string> => {
      for (;;) {
        const answer = await ownerRequest(`${url}api/settings`, { signal: AbortSignal.timeout(30_000) });
        const text = await answer.text();
        if (answer.ok) return text;
        let publishing = false;
        try { publishing = (JSON.parse(text) as { publication?: unknown }).publication === 'pending'; } catch { publishing = false; }
        if (!publishing) throw new Error(`${settingsFile}:1: the preparation page's settings could not be read (HTTP ${answer.status}): ${text}`);
        if (Date.now() > until) throw new Error(`${settingsFile}:1: the preparation page's settings did not answer within 120000 ms while the catalogue was being published: ${text}`);
        await new Promise((done) => setTimeout(done, 250));
      }
    };
    const body = await settingsAnswer();
    let held: { pluginsUnconfined?: unknown; pluginIsolation?: { capable?: unknown; reason?: unknown } };
    try { held = JSON.parse(body) as typeof held; } catch (error) { throw new Error(`${settingsFile}:1: the settings answer is not JSON: ${(error as Error).message}: ${body}`); }
    const isolation = held.pluginIsolation;
    if (typeof isolation?.capable !== 'boolean' || typeof isolation.reason !== 'string' || isolation.reason === '') throw new Error(`${settingsFile}:1: the settings answer names no pluginIsolation with a capable flag and a reason: ${body}`);
    if (isolation.capable) { console.log(`The preparation page asks nothing about isolation: ${isolation.reason}`); return; }
    // A person's "no" stands: the walk reports it and never presses the other answer over it.
    if (held.pluginsUnconfined === false) throw new Error(`${settingsFile}:1: the preparation page's isolation question is answered "no" here, and Fill cannot run: ${isolation.reason}`);
    if (held.pluginsUnconfined === true) { console.log(`The preparation page's isolation question stands answered: ${isolation.reason}`); return; }
    // The page's own press — «run them without isolation» — for the machine that offers none.
    const pressed = await ownerRequest(`${url}api/settings`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pluginsUnconfined: true }),
      signal: AbortSignal.timeout(30_000),
    });
    const pressedBody = await pressed.text();
    if (!pressed.ok) throw new Error(`${settingsFile}:1: the preparation page's isolation answer was not saved (HTTP ${pressed.status}): ${pressedBody}`);
    let answered: { pluginsUnconfined?: unknown };
    try { answered = JSON.parse(pressedBody) as typeof answered; } catch (error) { throw new Error(`${settingsFile}:1: the saved settings answer is not JSON: ${(error as Error).message}: ${pressedBody}`); }
    if (answered.pluginsUnconfined !== true) throw new Error(`${settingsFile}:1: the preparation page's isolation answer was saved as ${JSON.stringify(answered.pluginsUnconfined)}, not as pluginsUnconfined true: ${pressedBody}`);
    console.log(`The preparation page asked why plugins cannot be isolated here ("${isolation.reason}"); the walk answered it on that page, as its person does: plugins run without isolation`);
  };
  // `init` returns at once: the products home's background server serves the
  // draft, so the walk reads the address the command printed instead of
  // waiting on a foreground that no longer exists.
  /** The daemon's log, for a failure that only the server's own words explain (the status answers a plain 500). */
  const daemonTail = (): string => {
    const files = [join(home, '.madarch-daemon.log')];
    const walkLogs = (folder: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) walkLogs(path);
        else if (entry.name === 'postgres.log') files.push(path);
      }
    };
    try { walkLogs(home); } catch (error) { return `${home}:1: cannot collect logs: ${String(error)}`; }
    return files.map((path) => {
      try { return `\n${path}:1:\n${readFileSync(path, 'utf8')}`; }
      catch (error) { return `\n${path}:1: cannot read log: ${String(error)}`; }
    }).join('\n');
  };
  /**
   * Opens a product through the home's one server and reads what the wiki answers for it: the product's address under
   * the home, the status the server reads, and — where the walk verifies a clean start — the API and the browser walk.
   * A foreground `madarch serve` is gone (ALX-3153), so the walk starts the server the products home keeps and stops
   * it again with `madarch stop`, which is what a person does.
   */
  const checkHomeServe = async (product: string, productsHome: string, manifest: 'not-filled' | 'ok', serverPort: number, verifyCleanStart = false): Promise<void> => {
    const started = await runMadarch('start', ['--home', productsHome, '--port', String(serverPort)]);
    const url = started.stdout.match(/https?:\/\/\S+/)?.[0];
    if (started.status !== 0 || url === undefined) throw new Error(`npx madarch start did not start the home's server (exit ${started.status})${stepDiagnostics(started)}${daemonTail()}`);
    const base = `${url.replace(/\/$/, '')}/products/${encodeURIComponent(basename(product))}/`;
    try {
      await signIn(productsHome, base);
      if (!await waitForProduct(base)) throw new Error(`npx madarch start did not reopen the graph-backed product at ${base}${daemonTail()}`);
      // A server that has just started reads a product's store as its pages ask for it, so a status read taken the
      // moment the process answers can still say `not-filled` for a product a fill has read (the run snapshot is not
      // open yet): the walk waits for the state it names, as the page's own first read waits, and reports the last
      // answer when it never comes.
      let state: { manifest?: string } = {};
      let answered = 0;
      const untilStatus = Date.now() + STATUS_TIMEOUT_MS;
      while (Date.now() < untilStatus) {
        const response = await ownerRequest(`${base}api/status`).catch(() => undefined);
        if (response !== undefined) {
          answered = response.status;
          if (response.ok) {
            state = await response.json() as { manifest?: string };
            if (state.manifest === manifest) break;
          }
        }
        await new Promise((done) => setTimeout(done, 250));
      }
      if (state.manifest !== manifest) throw new Error(`${product}/madarch/catalog.yaml:1: the home's server read ${String(state.manifest)} instead of ${manifest} (HTTP ${String(answered)})${daemonTail()}`);
      if (verifyCleanStart) {
        await checkCleanStartApi(base, ownerRequest);
        if (options.browser) await checkCleanStartBrowser(base, await openSession(productsHome, base));
      }
    } finally { await stopServer(productsHome); }
  };
  if (options.cleanStart) {
    const cleanHome = join(work, 'clean-start', 'products');
    const repo = join(work, 'clean-start', 'tiny-repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'README.md'), '# Example product\n');
    for (const parameters of [['init', '--initial-branch=main'], ['add', 'README.md'], ['commit', '-m', 'Create example repository']]) {
      if ((await runStep(`git ${parameters[0]} for clean start`, 'git', parameters, repo, env)).status !== 0) {
        throw new Error(`${repo}:1: could not prepare the clean start repository`);
      }
    }
    const cleanPort = await freePort();
    if (cleanPort === 0) throw new Error(`${cleanHome}:1: no free port for clean start`);
    let folder: string;
    let initFailed = false;
    try {
      const created = await runMadarch('init', [repo, '--home', cleanHome, '--port', String(cleanPort), '--template', 'everything', '--json', '--no-open']);
      if (created.status !== 0) throw new Error(`${repo}:1: clean start init failed (exit ${created.status})${stepDiagnostics(created)}`);
      let facts: { folder?: string; reused?: boolean };
      try { facts = JSON.parse(created.stdout.trim().split('\n').at(-1) ?? '') as typeof facts; }
      catch { throw new Error(`${repo}:1: clean start init printed no product facts${stepDiagnostics(created)}`); }
      if (typeof facts.folder !== 'string' || facts.reused !== false) throw new Error(`${repo}:1: clean start init returned no new product folder: ${created.stdout}${stepDiagnostics(created)}`);
      folder = facts.folder;
    } catch (error) {
      initFailed = true;
      throw error;
    } finally {
      try { await stopServer(cleanHome); } catch (error) {
        if (!initFailed) throw error;
        console.error(`${cleanHome}:1: clean start cleanup failed: ${String(error)}`);
      }
    }
    await checkHomeServe(folder, cleanHome, 'not-filled', cleanPort, true);
  }
  const port = await freePort();
  let failure: Error | undefined;
  let product = '';
  const daemonTimeout = setTimeout(() => { void runMadarch('stop', ['--home', home]); }, 480_000);
  try {
    if (port === 0) throw new Error('the walk could not find a free port on 127.0.0.1 to start the server on');
    console.log(`$ npx madarch init --home ${home} --port ${port} --template everything --json --no-open`);
    const created = await runMadarch('init', ['--home', home, '--port', String(port), '--template', 'everything', '--json', '--no-open']);
    if (created.status !== 0) throw new Error(`npx madarch init did not create a draft and serve it (exit ${created.status})${stepDiagnostics(created)}`);
    const line = created.stdout.trim().split('\n').filter((part) => part !== '').at(-1) ?? '';
    let facts: { url: string; folder: string; port: number; reused: boolean };
    try { facts = JSON.parse(line) as typeof facts; } catch { throw new Error(`npx madarch init printed no facts to read the wiki's address from: ${created.stdout}${stepDiagnostics(created)}`); }
    if (facts.reused !== false || facts.port !== port) throw new Error(`npx madarch init served on ${String(facts.port)} though the walk named the free port ${port}: ${line}${stepDiagnostics(created)}`);
    await signIn(home, facts.url);
    if (!await waitForProduct(facts.url)) throw new Error(`npx madarch init did not serve the graph-backed draft at ${facts.url}`);
    // The draft's manifest stands in its repository, and no fill has read it into the graph: the wiki reads the second
    // of its three states, `not-filled`, and nothing is written before the person presses Fill. The first answer may
    // fail while the product's store opens (a Windows runner installs the server on this first use), so the walk
    // retries and, when it still fails, prints the server's own words.
    let state: { manifest?: string; manifestFile?: string; fill?: { state?: string } } = {};
    let last = '';
    let answered = 0;
    const untilStatus = Date.now() + STATUS_TIMEOUT_MS;
    while (Date.now() < untilStatus) {
      const status = await ownerRequest(`${facts.url}api/status`).catch(() => undefined);
      if (status !== undefined) {
        answered = status.status;
        last = await status.text();
        if (status.ok) {
          const read = JSON.parse(last) as typeof state;
          if (read.manifest === 'not-filled') { state = read; break; }
        }
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    if (state.manifest !== 'not-filled') throw new Error(`npx madarch init: the draft's status answered HTTP ${String(answered)} and read "${String(state.manifest)}"; a product whose manifest stands is not filled yet reads "not-filled": ${last}${daemonTail()}`);
    if (!String(state.manifestFile ?? '').replaceAll('\\', '/').endsWith('madarch/catalog.yaml')) throw new Error(`npx madarch init: the draft's status names no madarch/catalog.yaml: ${last}`);
    if (state.fill?.state !== 'idle') throw new Error(`npx madarch init: the draft's fill is "${String(state.fill?.state)}", and the walk pressed nothing`);
    // Foreground cleanup on Windows stops the home's stores, so no daemon may still hold one here.
    // `not-filled` is not store readiness: startup publication may still be in initdb. Stop must end preparation too.
    await stopServer();
    if (process.platform === 'win32') await verifyWindowsProcessOwnership();
    // Store acceptance is deliberately plugin-free: Windows has no plugin sandbox. Keep that separate failure
    // out of this fixture, not out of the engine. The fixture declares a product with nothing for plugins to fill:
    // every kept field is a person's write, so Fill plans no unit, reports `coverage: 'nothing-found'`, completes
    // `succeeded`, and the role reads answer empty lists.
    // The fixture stands before anything publishes this product a second time: a daemon that published the full
    // starter catalogue and then read the reduced one republishes it as a removal of ninety-odd kinds, and that
    // removal is what the temporary 0039 write slowdown makes cost minutes (measured on Linux x64 2026-11-26:
    // 2.9 s to publish the starter catalogue, and the reduced catalogue still unpublished after 120 s). The
    // fixture is committed here, so the first serve and then the daemon each read the reduced manifest once.
    const manifest = join(facts.folder, 'madarch', 'catalog.yaml');
    prepareStoreAcceptanceFixture(facts.folder);
    console.log(`${manifest}:1: store acceptance fixture: the repository, directory, file, commit and author kinds with the edges they relate by and their semantic bindings, every field a person's write, no plugins (Windows has no plugin sandbox)`);
    for (const parameters of [['add', 'madarch'], ['commit', '-m', 'Prepare plugin-free store acceptance fixture']]) {
      if ((await runStep(`git ${parameters.join(' ')}`, 'git', parameters, facts.folder, env)).status !== 0) throw new Error(`${manifest}:1: cannot commit the store acceptance fixture`);
    }
    await checkHomeServe(facts.folder, home, 'not-filled', port);
    console.log(`Fresh unfilled product reopened by npx madarch start: ${facts.folder}`);
    const restarted = await runMadarch('start', ['--home', home, '--port', String(port)]);
    if (restarted.status === 0) await signIn(home, facts.url);
    if (restarted.status !== 0 || !await waitForProduct(facts.url)) throw new Error(`${facts.folder}:1: could not restart the daemon after the fresh foreground check (exit ${restarted.status})${stepDiagnostics(restarted)}${daemonTail()}`);
    // The preparation page's isolation question, answered on that page just before the person presses Fill there.
    await answerIsolation(facts.url);
    // This is the first write and MUST open the installed store, even when the unfilled status is folder-only.
    const runsUrl = new URL('api/fill-runs', facts.url);
    const pressed = await ownerRequest(runsUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: null }),
      signal: AbortSignal.timeout(180_000),
    });
    const pressBody = await pressed.text();
    if (pressed.status !== 202) throw new Error(`POST ${runsUrl} answered HTTP ${pressed.status}: ${pressBody}`);
    const { runId } = JSON.parse(pressBody) as { runId?: unknown };
    if (typeof runId !== 'string' || runId === '') throw new Error(`POST ${runsUrl} returned no run ID: ${pressBody}`);
    let completed = false;
    const fillDeadline = Date.now() + 180_000;
    while (Date.now() < fillDeadline) {
      const answer = await ownerRequest(`${facts.url}api/status`, { signal: AbortSignal.timeout(10_000) });
      last = await answer.text();
      if (!answer.ok) throw new Error(`${facts.folder}:1: Fill status answered HTTP ${answer.status}: ${last}`);
      const filled = JSON.parse(last) as { manifest?: string; filled?: boolean; fill?: { state?: string } };
      if (filled.fill?.state === 'failed' || filled.fill?.state === 'stopped') throw new Error(`${facts.folder}:1: Fill did not finish: ${last}`);
      if (filled.fill?.state === 'done' && filled.manifest === 'ok' && filled.filled === true) { completed = true; break; }
      await new Promise((done) => setTimeout(done, 250));
    }
    if (!completed) throw new Error(`${facts.folder}:1: Fill did not finish within 180000 ms: ${last}`);
    // Nothing was asked of a plugin here: the fixture declares every kept field a person's write, so the plan found 0
    // units and said so (`coverage: 'nothing-found'`), which is a fill that succeeded with nothing to fill.
    console.log(`Fill completed: the plugin-free fixture planned no unit, so this fill had nothing to fill, and it completed: ${last}`);
    const entry = await ownerRequest(facts.url);
    if (!entry.ok || !(await entry.text()).includes('<div id="root"')) throw new Error(`npx madarch init: ${facts.url} is not the wiki app's page (HTTP ${entry.status})`);
    product = facts.folder;
  } catch (error) {
    failure = new Error(`${(error as Error).message}${daemonTail()}`);
  } finally {
    // The server the draft's home started is stopped whether the walk went on
    // or stopped here: nothing of the walk outlives it, pass or fail.
    clearTimeout(daemonTimeout);
    try { await stopServer(); } catch (error) {
      failure = failure === undefined ? error as Error : new Error(`${failure.message}; and ${(error as Error).message}`);
    }
  }
  if (failure !== undefined) throw failure;
  if (product === '') throw new Error('the walk read no product folder from the facts madarch init printed');
  console.log(`$ npx madarch start --home ${home} --port ${String(port)}  (the home's one server)`);
  await checkHomeServe(product, home, 'ok', port);
  return `walk passed (plugin-free store fixture, Fill completed): npx madarch init --home ${home} served ${product} on the port the walk named, npx madarch stop ended that server, and npx madarch start served the same product again`;
}

let success: string | undefined;
try {
  success = await serveCheck();
} catch (error) {
  console.error(`${resolve('scripts/clean-install-walk.ts')}:1:`, error);
  process.exitCode = 1;
}
try {
  await removeWork();
  if (success !== undefined) console.log(success);
} catch (error) {
  console.error(`could not remove walk scratch ${work}: ${(error as Error).message}`);
  process.exitCode = 1;
}
