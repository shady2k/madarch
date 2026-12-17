import { startupChildEnv } from '../obs/startup-context.js';
import { startupBegin } from '../obs/log.js';
/** The detached products-home server lifecycle behind `madarch start`, `stop` and `status` (change madarch-zcti, requirement product-repository/daemon).
 *
 * One detached `bun` child serves every valid product in the products home on
 * a fixed port (4180 unless `--port` names another). Its process id, port,
 * start time, home and a one-off token are recorded in a state file in that
 * home. The token is checked in the child's own environment before the state
 * is trusted: a recycled process id that happens to run some other program is
 * a stale record, never a daemon, and is replaced without signaling it. A
 * start while one is already running reports its address instead of starting
 * a second server; a port held by anything else is refused with the address
 * and cause. The child's output goes to a log file beside the state file, so
 * a failed start can be read up.
 */
import { authorizationStoreOf, openBrowserAuthorization } from '../adapters/browser-authorization.js';
import { withSpan, withSpanSync } from '../obs/trace.js';
import { listWindowsProcesses } from '../adapters/windows-processes.js';
import { commandLineArguments } from '../adapters/postgres-preparation-record.js';
import { stopWindowsDaemon } from './windows-daemon-stop.js';
import { existsSync, closeSync, openSync, readFileSync, unlinkSync, mkdirSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { connect as netConnect, createServer as netServer } from 'node:net';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { productsHome, type DraftEnv } from './home.js';
import { sameFolder } from './git.js';
import { listProducts } from './list.js';
import { ensureBuilt } from '../product-wiki/app.js';
import type { ServeEnv } from '../product-wiki/serve.js';
import type { DaemonFills } from './daemon-fills.js';
import { knowledgeRootOf, productStoreFolder } from './store.js';
import { runningServersUnder, stopDatabasesUnder, stopDatabasesUnderSync } from '../adapters/postgres-cluster.js';
import { createUpdateWatch, type UpdateWatch, type UpdateWatchOptions } from './fill-updates.js';
import { selfCommand } from './self-command.js';
import { runningVersion } from './version.js';
import { here } from '../model/raise.js';
import type { ValidatedManifests } from '../graph/manifest-publication.js';
import { setManifestPublicationState } from './manifest-publication-state.js';
import { canStartDelegatedScope, delegatedRuntimeDir, delegatedScopeCommand, delegatedScopeEnv } from '../plugin/sandbox-delegation.js';

interface DaemonState { pid: number; port: number; startedAt: number; home: string; token: string; /** The address the server binds; `127.0.0.1` for a record written before it was kept. */ host?: string; publicOrigin?: string; /** The madarch version the server runs; a record written before versions were kept names none. */ version?: string; }
const STATE_FILE = '.madarch-daemon.json';
const LOG_FILE = '.madarch-daemon.log';
const LOCK_FILE = '.madarch-daemon.lock';
/**
 * How long a start waits for its child before it reads the start as failed. It is
 * a hang guard, never a speed limit: readiness comes only from the answer that
 * child alone gives (the HMAC of a fresh nonce with this record's token,
 * madarch-64o5.80), so a live child that is slow to open its port is still coming
 * up and is waited for, while one that ended or runs another program ends the
 * wait at once. A loaded start was measured opening its port at about 7.4 s
 * (ALX-1624), and 8 s ended such a healthy server (madarch-lyh1), which is why
 * the bound is minutes rather than the first seconds.
 *
 * The bound also covers the engine's own allowed waits, so a healthy child is
 * never abandoned inside them: pg_ctl stop waits 60 s and is killed at 90 s, store
 * users wait 90 s and the start lock 120 s, and manifest validation takes about
 * 8 s. A shorter client bound would end a child the engine still allows to work.
 */
const START_LIMIT_MS = 120_000;
/**
 * How many free ports a start that asked for port 0 may try: the one it picked
 * first and two more picked when another process took the port before the
 * child bound it. A start of a machine under load loses a race now and then;
 * three ports in a row lost to other processes is not that race any more, and
 * the start says what happened instead of trying forever.
 */
const FREE_PORT_ATTEMPTS = 3;
/**
 * How long one readiness probe waits for an answer. A port another process
 * holds can accept the connection and never answer, so a probe without its own
 * end would hold the start's whole wait: the pass ends, the wait's deadline
 * runs, and the start reads the child it started.
 */
const PROBE_TIMEOUT_MS = 1000;

const processEnv = process.env as DraftEnv;
function homePath(home?: string): string { return resolve(productsHome(processEnv, home)); }
function statePath(home: string): string { return join(home, STATE_FILE); }
function logPath(home: string): string { return join(home, LOG_FILE); }

/** One port nothing on the machine holds right now, at the address the daemon binds; undefined when no port can be found. */
async function freePort(): Promise<number | undefined> {
  return await new Promise((answer) => {
    const listener = netServer();
    listener.unref();
    listener.once('error', () => answer(undefined));
    withSpanSync('net.listen', { 'net.host': '127.0.0.1', 'net.port': 0 }, () => listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      listener.close(() => answer(port > 0 ? port : undefined));
    }));
  });
}

function readState(home: string): DaemonState | undefined {
  try {
    const parsed = JSON.parse(withSpanSync('fs.read', { 'file.path': statePath(home) }, (span) => { const held = readFileSync(statePath(home), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; })) as DaemonState;
    if (typeof parsed.home !== 'string' || !sameFolder(parsed.home, home) || !Number.isInteger(parsed.pid) || !Number.isInteger(parsed.port) || typeof parsed.token !== 'string') return undefined;
    return parsed;
  } catch { return undefined; }
}

/** The command line of one process id, or undefined when it does not exist. */
function processArgs(pid: number): string | undefined {
  if (process.platform === 'win32') return windowsProcessArgs(pid);
  try { return withSpanSync('fs.read', { 'file.path': `/proc/${pid}/cmdline` }, (span) => { const held = readFileSync(`/proc/${pid}/cmdline`, 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; }).replaceAll('\0', ' '); }
  catch {
    const result = withSpanSync('process.run', { 'process.command': 'ps', 'process.args': ['-p', String(pid), '-o', 'command='] }, (span) => { const answer = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }); span.setAttribute('process.exit_code', answer.status ?? -1); span.setAttribute('process.stdout.bytes', Buffer.byteLength(answer.stdout ?? '')); span.setAttribute('process.stderr.bytes', Buffer.byteLength(answer.stderr ?? '')); return answer; });
    return result.status === 0 ? result.stdout.trim() : undefined;
  }
}

/**
 * One Windows process's command line, through the system's own process list:
 * Windows keeps no `/proc`, this is the interface a plain program may read
 * there, and another process's environment — which carries the token — is not
 * readable at all. A process that has ended, or one this account may not look
 * at, answers nothing.
 */
function windowsProcessArgs(pid: number): string | undefined {
  const query = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { [Console]::Out.Write($p.CommandLine) }`;
  // Windows PowerShell ships with every Windows the release supports;
  // PowerShell 7 answers where a machine carries only that, and a program that
  // cannot be started at all is not this command's answer either.
  for (const program of ['powershell', 'pwsh']) {
    const result = withSpanSync('process.run', { 'process.command': program, 'process.args': ['-NoProfile', '-NonInteractive', '-Command', query] }, (span) => { const answer = spawnSync(program, ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', timeout: 15_000 }); span.setAttribute('process.exit_code', answer.status ?? -1); span.setAttribute('process.stdout.bytes', Buffer.byteLength(answer.stdout ?? '')); span.setAttribute('process.stderr.bytes', Buffer.byteLength(answer.stderr ?? '')); return answer; });
    if (result.error !== undefined || result.status !== 0) continue;
    const said = (result.stdout ?? '').trim();
    return said === '' ? undefined : said;
  }
  return undefined;
}

/**
 * Whether one process's command line is the daemon child of this record: the
 * daemon's own subcommand, this record's home and the port it was started on.
 * A program that merely holds the recorded process id answers none of them.
 */
export function isDaemonCommandLine(args: string, state: { home: string; port: number }): boolean {
  return args.includes('daemon-serve') && args.includes(state.home) && args.includes(`--port ${state.port}`);
}

/**
 * What one read of a started child says about the process behind its id: it
 * runs the daemon of this record (`daemon`); it exists and has not exec'd yet
 * (`starting`); it runs another program (`foreign`); or its process is gone
 * (`ended`).
 */
export type SpawnedChild = 'daemon' | 'starting' | 'foreign' | 'ended';

/**
 * The three reads one judgement of a started child is made of: the command
 * line the platform answers for a process id, whether that process exists at
 * all, and this process's own command line. `ensureDaemon` takes them so a
 * test can put the window between a spawn and the child's exec where it
 * really is — the kernel answers the parent's own command line there — and
 * not wait for a loaded machine to happen to put one under the first check.
 */
export interface ChildReadings {
  args(pid: number): string | undefined;
  ownArgs(): string | undefined;
  exists(pid: number): boolean;
}

/**
 * This process's own command line, read once and kept: a process's own argv
 * cannot change, and every wait asks for it again with every poll — asking
 * Windows for it means starting PowerShell, which is not a price a start's
 * 40 ms poll should pay. A platform that cannot answer at all keeps answering
 * nothing, which is also what it answered first.
 */
let ownCommandLineRead = false;
let ownCommandLine: string | undefined;
function ownCommandLineOfThisProcess(): string | undefined {
  if (!ownCommandLineRead) { ownCommandLineRead = true; ownCommandLine = processArgs(process.pid); }
  return ownCommandLine;
}

/** The real reads: `/proc` (or `ps` where it is absent) and, on Windows, the system's own process list. */
export const childReadings: ChildReadings = {
  args: processArgs,
  ownArgs: ownCommandLineOfThisProcess,
  exists: processExists,
};

/**
 * What one command line answers about a process id. A command line that is
 * still this process's own is the fork's copy of it: `/proc/<pid>/cmdline`
 * answers the parent's argv until the child's exec lands, so a child read
 * that way has not exec'd yet and is still starting, never a foreign program.
 * CI run 46865274's shard 2 read `bun test test/ --shard=2/5 …`, the test
 * runner's own line, out of the pid `madarch init` had just spawned, and
 * `madarch init` failed the start on it (2026-10-18). A command line nothing
 * answers for is the same window on Windows, which lists a process in its
 * process list a moment after it starts: the read waits, it does not judge.
 * A live process that runs something else stays `foreign`, and a record whose
 * pid such a process holds is a stale record, never a daemon.
 */
export function childReading(args: string | undefined, own: string | undefined, state: { home: string; port: number }): SpawnedChild {
  // A command line nothing has been written into yet reads empty (0 bytes):
  // measured on the pod on 2026-10-18, the same read answers 0 bytes for the
  // microseconds in which a child's exec takes over its address space — seen
  // in 15 of 40 spawns, before the exec'd line appeared — so an empty read is
  // a child on its way, no more a program than no answer at all. An empty read
  // that is a child which has already ended and has not been reaped yet is
  // `readChild`'s own `exists` read to make: `kill(pid, 0)` answers for a
  // zombie, so the end of the child this process spawned is read once the
  // platform has reaped it.
  if (args === undefined || args.trim() === '' || args === own) return 'starting';
  return isDaemonCommandLine(args, state) ? 'daemon' : 'foreign';
}

/** One read of a started child, with the platform's existence check first: a process that is not there has ended. */
function readChild(pid: number, state: { home: string; port: number }, reads: ChildReadings): { reading: SpawnedChild; args: string | undefined } {
  if (!reads.exists(pid)) return { reading: 'ended', args: undefined };
  const args = reads.args(pid);
  return { reading: childReading(args, reads.ownArgs(), state), args };
}

/**
 * Whether the recorded token stands in the environment of the process with
 * this id: the check that makes the process certain to be the child this
 * record started, on the platforms that let one process read another's
 * environment. Windows exposes no other process's environment, so there the
 * daemon's own command line is the whole check, and this answers yes.
 */
function daemonTokenMatches(state: DaemonState): boolean {
  if (process.platform === 'win32') return true;
  try {
    return withSpanSync('fs.read', { 'file.path': `/proc/${state.pid}/environ` }, (span) => { const held = readFileSync(`/proc/${state.pid}/environ`, 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; }).split('\0').includes(`MADARCH_DAEMON_TOKEN=${state.token}`);
  } catch {
    const env = withSpanSync('process.run', { 'process.command': 'ps', 'process.args': ['eww', '-p', String(state.pid)] }, (span) => { const answer = spawnSync('ps', ['eww', '-p', String(state.pid)], { encoding: 'utf8' }); span.setAttribute('process.exit_code', answer.status ?? -1); span.setAttribute('process.stdout.bytes', Buffer.byteLength(answer.stdout ?? '')); span.setAttribute('process.stderr.bytes', Buffer.byteLength(answer.stderr ?? '')); return answer; });
    return env.status === 0 && env.stdout.includes(`MADARCH_DAEMON_TOKEN=${state.token}`);
  }
}

/**
 * Whether the recorded state names a live Madarch daemon: the recorded
 * process runs the daemon's own subcommand for this home and port, and —
 * where the platform lets one process read another's environment — carries
 * the recorded token. The token makes it certain the process is the child this
 * record started, never a recycled id; Windows exposes no other process's
 * environment, so there the daemon's own command line is the whole check.
 * A child that has not exec'd yet is deliberately not this: `readChild`
 * answers `starting` for it, and only the wait of the start that spawned it
 * may read that as a child on its way to the daemon
 * (`ensureDaemonUnderLock`).
 */
function daemonIsAlive(state: DaemonState, reads: ChildReadings = childReadings): boolean {
  return readChild(state.pid, state, reads).reading === 'daemon' && daemonTokenMatches(state);
}

function saveState(home: string, state: DaemonState): void { withSpanSync('fs.write', { 'file.path': statePath(home), 'file.bytes': Buffer.byteLength(JSON.stringify(state, null, 2) + '\n') }, () => writeFileSync(statePath(home), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })); }
function clearState(home: string): void { try { unlinkSync(statePath(home)); } catch { /* already gone */ } }

/**
 * Waits without a busy loop or a timer. `stopDaemon`'s own wait polls with it
 * — it is synchronous, and the liveness it reads is false for a child that
 * has ended but has not been reaped yet; a start's wait does not, since that
 * one wants the runtime free to reap (`waitUntil`).
 */
function pause(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
/**
 * The program and arguments the daemon child is started with: this build of
 * madarch, started again with `daemon-serve` (`selfCommand`, which holds the
 * measurements behind "a checkout or a compiled binary" — run from a checkout
 * that is `bun` and this repository's `scripts/madarch.ts`, and run from a
 * release binary it is the binary itself, since the bundle holds the command and
 * a `bun` has no file to read).
 */
export function daemonCommand(
  home: string,
  port: number,
  options: { scriptPath?: string; scriptExists?: (path: string) => boolean; moduleUrl?: string; embeddedFiles?: readonly unknown[]; /** The address the server binds; `127.0.0.1` when left out. */ host?: string } = {},
): { command: string; args: string[] } {
  const { host, ...self } = options;
  return selfCommand(['daemon-serve', '--home', home, '--port', String(port), ...(host === undefined || host === '127.0.0.1' ? [] : ['--host', host])], self);
}

/**
 * Polls `ok` until it holds or the timeout passes; answers whether it held.
 * The pause between passes awaits a timer rather than blocking the thread, so
 * the runtime can run the work only it can do — reaping the child a start is
 * waiting for. Measured on the pod on 2026-10-18: a child that exits at once
 * keeps its id for the whole 3 s a `pause` loop gives it (its `/proc` state
 * stayed `Z`, so `kill(pid, 0)` went on answering for a process that had
 * ended), and is gone 40 ms after the same loop awaits a timer instead.
 */
async function waitUntil(ok: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await ok()) return true;
    await new Promise((answer) => { setTimeout(answer, 40); });
  }
  return await ok();
}

/**
 * Ends one daemon process: TERM, then KILL; answers whether it is gone. Every
 * caller here holds a record of a child this process has just spawned, and
 * the TERM comes first, so a child that has not exec'd yet — whose reads say
 * `starting`, not `daemon` (see `childReading`) — is already on its way out
 * when the wait begins; the wait is what a live daemon needs, and it costs a
 * starting child nothing.
 */
async function stopProcess(state: DaemonState, reads: ChildReadings = childReadings): Promise<boolean> {
  if (process.platform === 'win32') return stopWindowsDaemon(state, (line) => isDaemonCommandLine(line, state));
  try { process.kill(state.pid, 'SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false; return true; }
  if (!(await waitUntil(() => !daemonIsAlive(state, reads), 3000))) {
    try { process.kill(state.pid, 'SIGKILL'); } catch { /* gone between the check and the kill */ }
    await waitUntil(() => !daemonIsAlive(state, reads), 2000);
  }
  return !daemonIsAlive(state, reads);
}

/** The address a client reaches a server bound to `host` at: a wildcard bind answers on loopback, every other on itself. */
/** The address a client tells apart from the bind: a wildcard bind answers on loopback, every other on itself. */
const reachableAddress = (host: string | undefined): string => host === undefined || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
/** The same address as a URL names it, an IPv6 address in brackets. */
const reachableHost = (host: string | undefined): string => {
  const address = reachableAddress(host);
  return address.includes(':') ? `[${address}]` : address;
};

/** A free port on 127.0.0.1, or undefined when none can be had. */
type FreePortPicker = () => Promise<number | undefined>;

/** The look at whether another process holds an address; a test injects one to hold the chosen port for the child's bind alone. */
type AddressLook = (port: number, host?: string) => Promise<boolean>;

/** Whether something already listens on the port: a TCP connect is answered, or refused. */
function portOccupied(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((answer) => {
    const socket = netConnect({ port, host: reachableAddress(host) });
    const done = (occupied: boolean) => { socket.destroy(); answer(occupied); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    const giveUp = setTimeout(() => done(false), 500);
    giveUp.unref();
  });
}

/**
 * Takes the lifecycle lock, whole or not at all. The holder's process id is
 * recorded in it, so a lock a killed command left behind is read as stale
 * and cleared when no such process exists; a live holder's lock is never
 * taken, and the attempt answers undefined instead.
 */
function acquireLock(home: string, terminal: ReturnType<typeof startupBegin>): string | undefined {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { withSpanSync('fs.write', { 'file.path': join(home, LOCK_FILE), 'file.bytes': Buffer.byteLength(JSON.stringify({ pid: process.pid, token })) }, () => writeFileSync(join(home, LOCK_FILE), JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 })); terminal('acquired'); return token; }
    catch (error) {
      const filesystemError = error === null || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST';
      try {
        const holder = JSON.parse(withSpanSync('fs.read', { 'file.path': join(home, LOCK_FILE) }, (span) => { const held = readFileSync(join(home, LOCK_FILE), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; })) as { pid?: number };
        if (Number.isInteger(holder.pid) && !processExists(holder.pid!)) { unlinkSync(join(home, LOCK_FILE)); continue; }
      } catch { /* a lock that cannot be read is not ours to remove */ }
      terminal(filesystemError ? 'error' : 'busy');
      return undefined;
    }
  }
  terminal('busy');
  return undefined;
}
function releaseLock(home: string, token: string): void {
  try {
    const holder = JSON.parse(withSpanSync('fs.read', { 'file.path': join(home, LOCK_FILE) }, (span) => { const held = readFileSync(join(home, LOCK_FILE), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; })) as { token?: string };
    if (holder.token === token) unlinkSync(join(home, LOCK_FILE));
  } catch { /* lock already removed */ }
}
/** Whether a process id exists right now (a permission-denied one does). */
function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * What a start says when its wait is over and the server is not up, built from
 * the reads the wait itself made: a child that had ended, one that ran another
 * program, one that answered and then ended, one that runs a daemon's own
 * command line without showing this record's token, one that is this record's
 * daemon and never answered, and one that was still starting when the wait ran
 * out. Naming the reading actually seen is what tells a person whether the
 * child never exec'd, never bound its port, or was never this record's child —
 * and it is built from the last read, taken before the process was ended.
 */
export function startFailureWhy(
  pid: number,
  port: number,
  seen: { reading: SpawnedChild; args: string | undefined },
  outcome: { answered: boolean; tokenMissed: boolean },
): string {
  const waited = `${START_LIMIT_MS / 1000}s`;
  if (seen.reading === 'ended') return `the process it started (pid ${pid}) had already ended`;
  if (seen.reading === 'foreign') return `the process it started (pid ${pid}) was not the daemon of this record; its command line read ${JSON.stringify(seen.args)}`;
  if (outcome.answered) return `the process it started (pid ${pid}) answered on port ${port} and then ended`;
  if (seen.reading === 'daemon') {
    return outcome.tokenMissed
      ? `the process it started (pid ${pid}) runs a daemon's command line but does not show this record's token, so this home's server cannot be confirmed to be it`
      : `the process it started (pid ${pid}) is the daemon of this record and did not answer on port ${port} within ${waited}`;
  }
  return `the process it started (pid ${pid}) was still starting after ${waited} and did not answer on port ${port}: its command line read ${seen.args === undefined ? 'nothing' : JSON.stringify(seen.args)}`;
}

type StartPhase = 'sandbox' | 'databases' | 'manifests' | 'browser-authorization' | 'listener';
interface StartProgress { phase: StartPhase; since: number; }
const phaseText: Record<StartPhase, string> = {
  sandbox: 'checking the plugin sandbox',
  databases: 'stopping databases left by a crash',
  manifests: 'checking product manifests',
  'browser-authorization': 'preparing browser authorization',
  listener: 'opening the listener',
};
function startPath(home: string, token: string): string { return join(home, `.madarch-daemon-start-${token}.json`); }
function readStart(home: string, token: string): StartProgress | undefined {
  try {
    const value = JSON.parse(withSpanSync('fs.read', { 'file.path': startPath(home, token) }, () => readFileSync(startPath(home, token), 'utf8'))) as StartProgress;
    if (!Object.hasOwn(phaseText, value.phase) || !Number.isFinite(value.since)) return undefined;
    return value;
  } catch { return undefined; }
}
function clearStart(home: string, token: string): void {
  try { unlinkSync(startPath(home, token)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`could not clear start progress at ${startPath(home, token)}: ${String(error)}`);
  }
}
function writeStart(home: string, token: string, phase: StartPhase): void {
  process.stdout.write(`madarch-start-phase: ${phase}\n`);
  const file = startPath(home, token);
  const temporary = `${file}.tmp`;
  try {
    withSpanSync('fs.write', { 'file.path': file }, () => {
      writeFileSync(temporary, JSON.stringify({ phase, since: Date.now() }), { mode: 0o600 });
      renameSync(temporary, file);
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`could not write start progress at ${file}: ${String(error)}`);
  }
}

/** Waits on liveness and the child's proof; progress is display-only. The clock and reads are injectable. */
export async function waitForDaemonStart(options: {
  pid: number; port: number;
  now: () => number; sleep: (ms: number) => Promise<void>;
  readChild: () => { reading: SpawnedChild; args: string | undefined };
  tokenMatches: () => boolean; answers: () => Promise<boolean>; alive: () => boolean;
  phase: () => StartProgress | undefined; print: (line: string) => void;
}): Promise<{ ok: boolean; answered: boolean; why: string }> {
  const started = options.now();
  let shown: StartPhase | undefined;
  let progress: StartProgress | undefined;
  let tokenMissed = false;
  let answered = false;
  let seen: ReturnType<typeof options.readChild>;
  while (true) {
    seen = options.readChild();
    progress = options.phase() ?? progress;
    if (seen.reading === 'ended' || seen.reading === 'foreign') break;
    const elapsed = options.now() - started;
    if (elapsed >= START_LIMIT_MS) break;
    if (elapsed >= 2000 && progress !== undefined && shown !== progress.phase) {
      options.print(`starting (pid ${options.pid}): ${phaseText[progress.phase]} — ${Math.max(0, Math.floor((options.now() - progress.since) / 1000))} s`);
      shown = progress.phase;
    }
    if (seen.reading === 'daemon') {
      if (!options.tokenMatches()) tokenMissed = true;
      else if (await options.answers()) {
        answered = true;
        if (options.alive() && options.now() - started < START_LIMIT_MS) return { ok: true, answered, why: '' };
        break;
      }
    }
    await options.sleep(Math.min(40, Math.max(0, START_LIMIT_MS - (options.now() - started))));
  }
  const phase = progress === undefined ? '' : `; last start phase ${progress.phase} (${phaseText[progress.phase]}) for ${Math.max(0, Math.floor((options.now() - progress.since) / 1000))} s`;
  return { ok: false, answered, why: `${here()}: ${startFailureWhy(options.pid, options.port, seen, { answered, tokenMissed })}${phase}` };
}

export type DaemonStart =
  | { ok: true; url: string; pid: number; port: number; reused: boolean; requestedPort?: number; note?: string }
  | { ok: false; message: string };

/** The fixed external origin selected by the operator for a local TLS-terminating proxy. */
function proxyPublicOrigin(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined;
  const origin = URL.parse(value);
  if (origin?.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('MADARCH_PUBLIC_URL must be an HTTPS origin without credentials, a path, a query or a fragment.');
  }
  return origin;
}

/**
 * Starts the home's shared server, or answers the running one: the one
 * operation both `madarch start` and the non-blocking `new`/`init` call.
 * The app the wikis read is built first, as the foreground serve builds it.
 *
 * `port` is the port the caller asked for: undefined when it asked for none
 * (the default, 4180), 0 for a free one. The port belongs to the home's
 * server, not to one command: it is fixed when the server starts, and a
 * caller that names another while the server runs is told so (see
 * `ensureDaemonUnderLock`), never served on a port it did not ask for
 * silently. A start that asked for a free port (0) picks another one when
 * another process takes the port it picked before the child binds it; a port
 * the caller named, and the default, are never moved.
 */
export async function ensureDaemon(options: { home?: string; port?: number; host?: string; appFolder?: string; buildCommand?: string; env?: ServeEnv; print?: (line: string) => void; readings?: ChildReadings; pickPort?: FreePortPicker; addressHeld?: AddressLook }): Promise<DaemonStart> {
  const print = options.print ?? ((line: string) => console.error(line));
  // Port 0 names a free port the way the foreground serve reads it: the
  // daemon's state and readiness probe need the real port, so it is found
  // before the child is spawned. The picker and the look at the address are
  // injectable because a port that is free at the pick can be another
  // process's by the bind, and only a caller that names the port it chose can
  // put that race in front of a test.
  let publicOrigin: string | undefined;
  try { publicOrigin = proxyPublicOrigin(process.env.MADARCH_PUBLIC_URL)?.origin; }
  catch (error) { return { ok: false, message: (error as Error).message }; }
  const asked = options.port;
  const pickPort = options.pickPort ?? freePort;
  const addressHeld = options.addressHeld ?? portOccupied;
  let port = asked ?? 4180;
  if (port === 0) {
    const found = await pickPort();
    if (found === undefined) return { ok: false, message: 'the daemon could not find a free port on 127.0.0.1; name another --port' };
    port = found;
  }
  const built = ensureBuilt({ appFolder: options.appFolder, buildCommand: options.buildCommand, env: options.env }, print);
  if (!built.ok) return { ok: false, message: built.message };
  const home = homePath(options.home);
  let lock: string | undefined;
  try { withSpanSync('fs.mkdir', { 'file.path': home }, () => mkdirSync(home, { recursive: true })); }
  catch (error) { return { ok: false, message: `the products home ${home} cannot be used for the daemon state: ${(error as Error).message}` }; }
  const locked = startupBegin('daemon.lock');
  try { lock = acquireLock(home, locked); }
  catch (error) { locked('error'); return { ok: false, message: `the daemon state under ${home} cannot be locked: ${(error as Error).message}` }; }
  if (lock === undefined) return { ok: false, message: `another madarch lifecycle operation is active or left a lock at ${join(home, LOCK_FILE)}; inspect and remove a stale lock before retrying` };
  try { return await ensureDaemonUnderLock(home, port, asked, built.dist, options.readings ?? childReadings, asked === 0 ? pickPort : undefined, addressHeld, print, options.host ?? '127.0.0.1', publicOrigin); }
  finally { releaseLock(home, lock); }
}

/**
 * Starts the server under the lifecycle lock, or reuses the running one. The
 * home has one server, so the port it was started on is the home's port: a
 * caller that named another gets the running address and a line saying
 * plainly that its port does not apply and how to move the server there. A
 * caller that named no port (or 0, a free one) is told nothing, since it asked
 * for no particular port.
 */
async function ensureDaemonUnderLock(home: string, port: number, asked: number | undefined, appDist: string, reads: ChildReadings, pick: FreePortPicker | undefined, addressHeld: AddressLook, print: (line: string) => void, host = '127.0.0.1', publicOrigin?: string): Promise<DaemonStart> {
  const existing = readState(home);
  // A server of another version keeps running the code it started with, so a binary of this version ends it and starts its own.
  let replaced: string | undefined;
  if (existing !== undefined && daemonIsAlive(existing, reads) && existing.version !== runningVersion()) {
    const was = existing.version === undefined ? 'an older madarch' : `madarch ${existing.version}`;
    if (!(await stopProcess(existing, reads))) {
      return { ok: false, message: `the background server at http://${reachableHost(existing.host)}:${existing.port} (pid ${existing.pid}) is ${was} and could not be stopped; end it by hand and start again` };
    }
    clearState(home);
    port = asked === undefined || asked === 0 ? existing.port : asked;
    replaced = `stopped the background server of ${was} (pid ${existing.pid}); starting the one of madarch ${runningVersion()}`;
  }
  const running = replaced === undefined && existing !== undefined && daemonIsAlive(existing, reads) ? existing : undefined;
  if (running !== undefined) {
    const elsewhere = asked !== undefined && asked !== 0 && running.port !== asked;
    if (publicOrigin !== undefined && running.publicOrigin !== publicOrigin) {
      return { ok: false, message: 'The running server uses a different MADARCH_PUBLIC_URL. Stop it and start it again with the desired origin.' };
    }
    const boundElsewhere = (running.host ?? '127.0.0.1') !== host;
    return {
      ok: true,
      url: `http://${reachableHost(running.host)}:${running.port}`,
      pid: running.pid,
      port: running.port,
      reused: true,
      ...(asked === undefined ? {} : { requestedPort: asked }),
      ...(elsewhere
        ? { note: `the running server keeps port ${running.port}, so --port ${asked} does not apply: stop it (madarch stop --home ${home}) and start it again (madarch start --home ${home} --port ${asked})` }
        : {}),
      ...(boundElsewhere
        ? { note: `the running server keeps the address ${running.host ?? '127.0.0.1'}, so --host ${host} does not apply: stop it (madarch stop --home ${home}) and start it again (madarch start --home ${home} --port ${running.port} --host ${host})` }
        : {}),
    };
  }
  if (existsSync(statePath(home))) clearState(home);
  // A free port (asked 0) is free only for the moment it is picked: another
  // process can take it before this child binds it, and the child then ends
  // with its address refused. A start that asked for a free port picks again
  // and starts once more, a bounded number of times, and reports the port it
  // really took. A port the caller named, and the default 4180, keep the
  // refusal: whoever goes to that address is meant to find this home's server.
  let started = await startChild(home, port, appDist, reads, addressHeld, print, host, publicOrigin);
  for (let attempt = 1; !started.ok && started.taken && pick !== undefined && attempt < FREE_PORT_ATTEMPTS; attempt++) {
    const next = await pick();
    if (next === undefined) break;
    port = next;
    started = await startChild(home, port, appDist, reads, addressHeld, print, host, publicOrigin);
  }
  if (!started.ok) return { ok: false, message: started.message };
  // The facts name the port the caller asked for (0 meaning a free one) beside
  // the one the server took, the way the reused path does.
  return { ok: true, url: `http://${reachableHost(host)}:${started.port}`, pid: started.pid, port: started.port, reused: false, ...(asked === undefined ? {} : { requestedPort: asked }), ...(replaced === undefined ? {} : { note: replaced }) };
}


/**
 * Whether the server answering on a port is the daemon child this record started: the child answers an HMAC of a fresh
 * nonce with the token its environment carries, and no other server on the port can. An answer that is not that proof —
 * a 2xx from a stranger, a 404, a wrong proof — is not this child.
 */
export async function answersAsDaemon(port: number, token: string, host = '127.0.0.1'): Promise<boolean> {
  const nonce = randomUUID();
  const proof = startupBegin('daemon.proof');
  try {
    const response = await withSpan('net.fetch', { 'http.method': 'GET', 'http.url': `http://${reachableHost(host)}:${port}/api/daemon?nonce=${encodeURIComponent(nonce)}` }, async (span) => { const response = await fetch(`http://${reachableHost(host)}:${port}/api/daemon?nonce=${encodeURIComponent(nonce)}`, { redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }); span.setAttribute('http.status', response.status); return response; });
    if (!response.ok) { proof('error'); return false; }
    const body = (await response.json().catch(() => null)) as { proof?: unknown } | null;
    if (body === null || typeof body.proof !== 'string') { proof('error'); return false; }
    const verified = body.proof === createHmac('sha256', token).update(nonce).digest('hex');
    proof(verified ? 'ok' : 'error');
    return verified;
  } catch {
    proof('error');
    return false;
  }
}

/**
 * Spawns one daemon on one port and waits for its listener, and answers what it
 * took or why that failed. `taken` marks the one failure a start that asked for
 * a free port may try again on another port: the address was another process's
 * — it answered before the child was spawned, or it answers now that the child
 * has ended. A child that could not be stopped keeps its port question open and
 * is never read as taken.
 */
async function startChild(home: string, port: number, appDist: string, reads: ChildReadings, addressHeld: AddressLook, print: (line: string) => void, host = '127.0.0.1', publicOrigin?: string): Promise<{ ok: true; pid: number; port: number } | { ok: false; taken: boolean; message: string }> {
  if (await addressHeld(port, host)) {
    return { ok: false, taken: true, message: `the daemon did not start: port ${port} on 127.0.0.1 is already held by another process — name another --port, or stop what holds this one` };
  }
  let log: number;
  try { log = openSync(logPath(home), 'a'); }
  catch (error) { return { ok: false, taken: false, message: `the daemon log at ${logPath(home)} cannot be written: ${(error as Error).message}` }; }
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const child = daemonCommand(home, port, { host });
  const env: NodeJS.ProcessEnv = startupChildEnv({ ...process.env, MADARCH_DAEMON_TOKEN: token, MADARCH_APP_DIST: resolve(appDist) });
  delete env.MADARCH_STORE_OWNER_URL;
  delete env.MADARCH_STORE_OWNER_TOKEN;
  let spawned: ReturnType<typeof startupBegin> | undefined;
  const start = (command: string, args: string[], spawnEnv: NodeJS.ProcessEnv = env): import('node:child_process').ChildProcess => {
    const attempt = startupBegin('daemon.spawn');
    spawned = attempt;
    try {
      // The background server can outlive the checkout or task directory that started it.
      const started = withSpanSync('process.run', { 'process.command': command, 'process.args': args, 'process.cwd': home }, () => spawn(command, args, { cwd: home, detached: true, stdio: ['ignore', log, log], env: spawnEnv }));
      if (started.pid === undefined) attempt('error');
      started.unref();
      return started;
    } catch (error) { attempt('error'); throw error; }
  };
  // Where the user manager delegates cpu, memory and pids, the daemon starts in its own transient scope and makes the
  // daemon/plugins child layout there (sandbox-delegation.ts). The scope's shell writes the daemon's real pid, so the
  // state file, the command-line check and stop all name the daemon rather than systemd-run.
  const pidFile = join(home, `.madarch-daemon-pid-${token}`);
  const delegated = await canStartDelegatedScope();
  let delegatedAttempt = delegated;
  let proc: import('node:child_process').ChildProcess;
  if (delegated) {
    const runtime = delegatedRuntimeDir(env);
    // The scope's receipt script is written beside the pid file before anything is spawned; a write that fails is a start
    // that did not happen, reported as one, the way the log and the state record are (madarch-4ag1).
    let scope: { command: string; args: string[] };
    try { scope = delegatedScopeCommand(child.command, child.args, pidFile, `madarch-daemon-${String(process.pid)}-${String(Date.now())}`); }
    catch (error) {
      closeSync(log);
      return { ok: false, taken: false, message: `the daemon did not start: the scope wrapper beside ${pidFile} cannot be written: ${(error as Error).message}` };
    }
    proc = start(scope.command, scope.args, delegatedScopeEnv(env, undefined, undefined, runtime));
    const pidWritten = await waitUntil(() => existsSync(pidFile), 2500);
    if (!pidWritten) {
      spawned?.('unknown');
      try { proc.kill('SIGTERM'); } catch { /* already gone */ }
      try { unlinkSync(pidFile); } catch { /* never written */ }
      // A launcher that cannot open the delegated scope must not look as if it did: the server still starts for fills
      // the person allowed unconfined, and the reason is printed where the operator sees it.
      print(`warning: plugin isolation is unavailable: ${runtime.problem ?? 'systemd-run --user did not open the delegated scope'}; the server starts without a plugin cgroup (see ${logPath(home)})`);
      delegatedAttempt = false;
      proc = start(child.command, child.args);
    }
  } else {
    proc = start(child.command, child.args);
  }
  let receiptPid: number | undefined;
  const daemonPid = (() => {
    try {
      const written = withSpanSync('fs.read', { 'file.path': pidFile }, (span) => {
        const text = readFileSync(pidFile, 'utf8');
        span.setAttribute('file.bytes', Buffer.byteLength(text));
        return text;
      });
      const held = Number(written.trim());
      if (Number.isInteger(held) && held > 0) receiptPid = held;
      return Number.isInteger(held) && held > 0 ? held : proc.pid!;
    } catch { return proc.pid!; }
  })();
  const spawnedPid = delegatedAttempt ? receiptPid : proc.pid;
  spawned?.(spawnedPid === undefined ? (delegatedAttempt ? 'unknown' : 'error') : 'ok', spawnedPid === undefined ? {} : { childPid: spawnedPid });
  // A spawn that cannot even happen (a PATH without bun) is a failed start,
  // not an uncaught error on a process the state file already names.
  const childFault: { message?: string } = {};
  proc.once('error', (error) => { childFault.message = (error as Error).message; });
  const state: DaemonState = { pid: daemonPid, port, startedAt: Date.now(), home, token, host, publicOrigin, version: runningVersion() };
  try { saveState(home, state); } catch (error) {
    await stopProcess(state, reads);
    clearStart(home, token);
    clearState(home);
    return { ok: false, taken: false, message: `could not save the daemon state at ${statePath(home)}: ${(error as Error).message}` };
  }
  const waited = startupBegin('daemon.wait');
  const outcome = await waitForDaemonStart({
    pid: state.pid, port, now: Date.now,
    sleep: async (ms) => { await new Promise<void>((done) => setTimeout(done, ms)); },
    readChild: () => readChild(state.pid, state, reads),
    tokenMatches: () => daemonTokenMatches(state),
    answers: () => answersAsDaemon(port, state.token, host),
    alive: () => daemonIsAlive(state, reads),
    phase: () => readStart(home, token), print,
  });
  const answered = outcome.answered;
  // The child is ready when its listener answers, not merely when the process
  // exists: the answer waits for the port, and a child that dies or execs into
  // another program ends the wait early. Only the child's own answer counts — a
  // server that took this port answers every 2xx, so the probe asks for the proof
  // the child alone can give (an HMAC of a fresh nonce with the token this record
  // holds), and a start that asked for a free port picks again (madarch-64o5.80).
  waited(outcome.ok && answered ? 'ok' : 'error', spawnedPid === undefined ? {} : { childPid: spawnedPid });
  if (outcome.ok) {
    try { unlinkSync(pidFile); } catch { /* never written */ }
    return { ok: true, pid: state.pid, port };
  }
  await stopProcess(state, reads);
  try { unlinkSync(pidFile); } catch { /* never written */ }
  const current = readState(home);
  const survived = daemonIsAlive(state, reads);
  // A record for a daemon that is really gone goes; a record whose process
  // could not be stopped stays, so `stop` can still find and end it.
  if (!survived && current !== undefined && current.pid === state.pid && current.token === state.token) clearState(home);
  clearStart(home, token);
  if (childFault.message !== undefined) return { ok: false, taken: false, message: `${here()}: the daemon did not start on port ${port}: ${childFault.message}; read ${logPath(home)} for its cause` };
  const why = outcome.why;
  let diagnostic = '';
  try { diagnostic = `\n${withSpanSync('fs.read', { 'file.path': logPath(home) }, (span) => { const held = readFileSync(logPath(home), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; })}`; } catch { /* the child may have failed before writing */ }
  const taken = !survived && !answered && await addressHeld(port);
  return survived
    ? { ok: false, taken: false, message: `the daemon did not start on port ${port} and could not be stopped (pid ${state.pid}): ${why}; check ${logPath(home)} before retrying` }
    : { ok: false, taken, message: `the daemon did not start on port ${port}: ${why}; read ${logPath(home)} for its cause${diagnostic}` };
}

export async function startDaemon(options: { home?: string; port?: number; host?: string }): Promise<number> {
  const started = await ensureDaemon({ home: options.home, port: options.port, host: options.host });
  if (!started.ok) { console.error(started.message); return 1; }
  console.log(started.reused ? `already running: ${started.url} (pid ${started.pid})` : `started: ${started.url} (pid ${started.pid})`);
  if (started.note !== undefined) console.log(started.note);
  return 0;
}

/** Only the local operator can create a browser sign-in code in the installation's database. */
export async function localSignInLink(namedHome: string | undefined): Promise<string> {
  const home = homePath(namedHome);
  const state = readState(home);
  if (state === undefined || !daemonIsAlive(state) || !await answersAsDaemon(state.port, state.token, state.host)) {
    throw new Error('No local madarch server answered for this home. Run madarch start.');
  }
  const origin = proxyPublicOrigin(state.publicOrigin)?.origin ?? `http://${reachableHost(state.host)}:${state.port}`;
  const authorization = await openBrowserAuthorization(home);
  try {
    const code = await authorization.issueCode();
    return `${origin}/login#code=${code}`;
  } finally { await authorization.close(); }
}

/** The address of the home's running background server, or undefined when none runs. */
export function daemonUrl(options: { home?: string; preferPublic?: boolean } = {}): string | undefined {
  const state = readState(homePath(options.home));
  if (state === undefined || !daemonIsAlive(state)) return undefined;
  const publicOrigin = options.preferPublic ? proxyPublicOrigin(state.publicOrigin)?.origin : undefined;
  return publicOrigin ?? `http://${reachableHost(state.host)}:${state.port}`;
}

/** Whether the home's background server is running now. */
export function daemonIsRunning(options: { home?: string } = {}): boolean {
  const state = readState(homePath(options.home));
  return state !== undefined && daemonIsAlive(state);
}

/** A Fill worker can outlive the API process while finishing a claim. */
function hasActiveProductRole(home: string): boolean {
  const windows = process.platform === 'win32';
  const commands = windows ? listWindowsProcesses()?.map(row => row.commandLine) : (() => {
    const result = withSpanSync('process.run', { 'process.command': 'ps' }, () =>
      spawnSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8', timeout: 5_000 }));
    return result.status === 0 ? result.stdout.split('\n') : undefined;
  })();
  if (commands === undefined) throw new Error(`${home}:1: could not verify that the product and its Fill are stopped`);
  return commands.some(command => {
    const args = commandLineArguments(command);
    if (!args.some((arg, index) => arg === 'daemon-serve' || arg === '--role=fill'
      || (arg === '--role' && args[index + 1] === 'fill'))) return false;
    const index = args.findLastIndex(arg => arg === '--home' || arg.startsWith('--home='));
    if (index < 0) return sameFolder(home, homePath());
    const option = args[index]!;
    const first = option === '--home' ? args[index + 1] : option.slice('--home='.length);
    if (first === undefined || first === '') return false;
    if (windows) return sameFolder(home, first);
    // POSIX ps flattens argv. A home can contain spaces, including within a symlink's name.
    const start = index + (option === '--home' ? 2 : 1);
    const end = args.findIndex((arg, at) => at >= start && arg.startsWith('--'));
    const path = [first, ...args.slice(start, end < 0 ? undefined : end)].join(' ');
    return sameFolder(home, path);
  });
}

/** Hold the same lifecycle lock as start and stop during a product's offline upgrade. */
export function withStoppedDaemon(home: string, operation: () => void): void {
  const open = startupBegin('daemon.lock');
  const token = acquireLock(home, open);
  if (token === undefined) throw new Error(`${home}:1: a daemon lifecycle operation is active or its lock cannot be acquired`);
  try {
    const state = readState(home);
    if ((state !== undefined && daemonIsAlive(state)) || hasActiveProductRole(home)) {
      throw new Error(`${home}:1: stop the product and its Fill with madarch stop --home "${home}" before updating bundled plugins`);
    }
    operation();
  } finally {
    releaseLock(home, token);
  }
}

export function stopDaemon(options: { home?: string }): number {
  const home = homePath(options.home);
  // Nothing to stop stands where the home does not stand yet, and a stop
  // never creates one; the empty answer matches what status answers there.
  try { if (!withSpanSync('fs.stat', { 'file.path': home }, () => statSync(home)).isDirectory()) { console.log('not running'); return 0; } }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { console.log('not running'); return 0; }
    console.error(`the products home ${home} cannot be read to stop the daemon: ${(error as Error).message}`);
    return 1;
  }
  const locked = startupBegin('daemon.lock');
  let lock: string | undefined;
  try { lock = acquireLock(home, locked); }
  catch (error) { locked('error'); throw error; }
  if (lock === undefined) { console.error(`another daemon lifecycle operation is active or left a lock at ${join(home, LOCK_FILE)}; inspect and remove a stale lock before retrying`); return 1; }
  try {
    const state = readState(home);
    if (state === undefined || !daemonIsAlive(state)) {
      // A prior Windows stop may have ended the launcher but failed a store's shutdown.
      // Retry the stores without ever signaling a stale or recycled process id.
      if (process.platform === 'win32' && !stopWindowsDaemon(state ?? { pid: 0, home }, 'stores-only')) {
        if (state !== undefined) return stopFailure(state);
        return 1;
      }
      if (existsSync(statePath(home))) clearState(home);
      // A daemon that is gone may still have left the home's PostgreSQL servers running.
      if (process.platform !== 'win32') stopDatabasesUnderSync(knowledgeRootOf(home), [authorizationStoreOf(home)]);
      console.log('not running');
      return 0;
    }
    if (process.platform === 'win32') {
      if (!stopWindowsDaemon(state, (line) => isDaemonCommandLine(line, state))) return stopFailure(state);
    } else {
      try { process.kill(state.pid, 'SIGTERM'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return stopFailure(state);
        // Gone between the liveness check and the kill: nothing to wait for.
      }
      // A stop ends the server and every store it opened, and a fast PostgreSQL shutdown can wait on disk I/O:
      // give it the same room the server's own stop gives its fill role and its stores, never a kill mid-shutdown.
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && daemonIsAlive(state)) pause(40);
      if (daemonIsAlive(state)) {
        try { process.kill(state.pid, 'SIGKILL'); } catch { /* gone between the check and the kill */ }
        const killDeadline = Date.now() + 2000;
        while (Date.now() < killDeadline && daemonIsAlive(state)) pause(40);
      }
      if (daemonIsAlive(state)) return stopFailure(state);
    }
    // The daemon is gone, and so must be every PostgreSQL server it started for this home: a signal the launcher forwarded
    // can end its children before their last close, and the stores' data folders are then no process's to keep.
    if (process.platform !== 'win32') stopDatabasesUnderSync(knowledgeRootOf(home), [authorizationStoreOf(home)]);
    const current = readState(home);
    if (current !== undefined && current.pid === state.pid && current.token === state.token) clearState(home);
    console.log(`stopped: http://${reachableHost(state.host)}:${state.port} (pid ${state.pid})`);
    return 0;
  } finally { releaseLock(home, lock); }
}

function stopFailure(state: DaemonState): number {
  console.error(`could not stop the daemon pid ${state.pid} at http://${reachableHost(state.host)}:${state.port}; it may need to be ended by hand`);
  return 1;
}

export function daemonStatus(options: { home?: string }): number {
  const home = homePath(options.home);
  // Read-only, so it takes no exclusive lock: a status during a slow start
  // answers what the state file held, and the start's own record decides.
  const state = readState(home);
  if (state === undefined) {
    // A record that cannot be read at all is not one to keep.
    if (existsSync(statePath(home))) clearState(home);
    console.log('not running');
    return 0;
  }
  if (!daemonIsAlive(state)) {
    // A status reads another process's record: a daemon that has not exec'd
    // yet reads as this *starter's* own command line, which is `foreign` to
    // this process (`childReading` answers `starting` only for the process
    // that spawned the child), and that is indistinguishable from a recycled
    // pid holding something else. So the record goes only when no process
    // holds it at all; a live one stays, or a status would take the record of
    // a server that is about to serve — and nothing would then find it — and
    // `stop` or the next `start` replaces a record that is really stale.
    if (!processExists(state.pid)) clearState(home);
    console.log('not running');
    return 0;
  }
  const progress = readStart(home, state.token);
  if (progress !== undefined) {
    console.log(`starting: ${progress.phase} (${Math.max(0, Math.floor((Date.now() - progress.since) / 1000))} s)`);
    return 0;
  }
  const listed = listProducts({ home });
  const names = listed.outcome === 'listed' ? listed.products.map((product) => product.name) : [];
  console.log(`running: http://${reachableHost(state.host)}:${state.port}`);
  console.log(`pid: ${state.pid}`);
  console.log(`uptime: ${Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000))}s`);
  console.log(`products: ${names.join(', ') || '(none)'}`);
  // A server's first line and exit code are read by tools: `not running` is the whole answer when nothing runs, and
  // database lines stand only when databases do.
  const databases = runningServersUnder(knowledgeRootOf(home));
  if (databases.length > 0) {
    console.log(`databases: ${String(databases.length)}`);
    for (const database of databases) console.log(`database: ${database.dataDir} (pid ${String(database.pid)})`);
  }
  return 0;
}

/**
 * The daemon's fills (madarch-8bdc.2.5, items 6 and 7): every run of the background server's
 * products goes through `runFill` into the product's one store, the same store the wiki's button
 * fills and graph reads. The store is resolved by the one function every caller uses
 * (`productStoreFolder`); the daemon holds one owner per store it fills, and its progress,
 * control and update watch read that store.
 *
 * A run that succeeds finishes its store the way the button does (`finishKnowledgeStore`): the
 * pins the run published and the numbered snapshot the wiki's reader opens. The service of the
 * newest run is kept open (`runFill`'s `keepService`), because the daemon answers that run's
 * progress, its control and its units' tool calls through it; the next run of the same store
 * stops it and takes its place.
 */
/**
 * The update after commits to a product's default branch (madarch-tzte.26.2;
 * decision 0026, "Updates"): the watcher of the server's own products home, which
 * starts one debounced run of a product whose default branch moved. A start is a
 * `runFill` of the product, so it faces the product's chain of runs (`startRun`): the
 * fill in progress refuses it, and the watcher leaves the commit waiting for the next
 * pass. The run is named after its product and commit, so one commit never starts two
 * runs, and its progress is what the fill progress answers.
 */
export function daemonUpdateWatch(home: string, fills: Pick<DaemonFills, 'activity' | 'run' | 'filled' | 'publishedRepositories'>, options: { readonly debounceMs?: number; readonly intervalMs?: number; readonly log?: (line: string) => void; readonly enabled?: UpdateWatchOptions['enabled'] } = {}): UpdateWatch {
  return createUpdateWatch({
    home,
    filled: async (product) => await fills.filled(product.folder),
    publishedRepositories: async (product) => await fills.publishedRepositories(product.folder),
    ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
    ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
    enabled: options.enabled ?? (async (product) => {
      const { savedWritingAgent } = await import('../knowledge/agents.js');
      return savedWritingAgent(productStoreFolder(product.folder, knowledgeRootOf(home))) !== undefined;
    }),
    log: options.log ?? ((line: string) => console.log(`updates: ${line}`)),
    start: async (request) => {
      // A product that fills now is asked nothing: the store's chain says so before any run record is written, so a
      // commit that waits for a fill leaves none behind. `run`'s own rule still governs the race.
      const active = await fills.activity({ product: request.product });
      if (active.state === 'active' && active.activeRunState !== null && !['succeeded', 'completed_partial', 'blocked', 'failed', 'cancelled'].includes(active.activeRunState)) {
        return { started: false, deferred: true, reason: `${here()}: the product ${JSON.stringify(request.product.name)} already runs ${String(active.activeRunId)}, which stands ${active.activeRunState}` };
      }
      const answer = await fills.run({ product: request.product, runId: request.runId });
      if (answer.ok) return { started: true };
      // A fill of the product is in progress: the store's own rule (`startRun`) says so, and the commit waits.
      if (answer.code === 'fill-orchestrator/chain-active' || answer.code === 'fill-orchestrator/chain-held') return { started: false, deferred: true, reason: answer.reason };
      return { started: false, code: answer.code, reason: answer.reason };
    },
  });
}

/** The daemon child's own entry (`madarch daemon-serve`): serves every valid product in the home until stopped. */
export async function serveDaemon(options: { home?: string; port: number; host?: string }): Promise<number> {
  const daemonStartedAt = Date.now();
  const { validateProductManifests } = await import('../graph/manifest-publication.js');
  const { createManifestWatch } = await import('./manifest-watch.js');
  const home = homePath(options.home);
  const token = process.env.MADARCH_DAEMON_TOKEN;
  const phase = (value: StartPhase): void => { if (token !== undefined) writeStart(home, token, value); };
  phase('sandbox');
  // A role started by a launcher is told the layout the launcher made for it, before the spawn (madarch-hwke); a role
  // started on its own makes one here.
  const { prepareSandboxCgroupForRole } = await import('../plugin/sandbox-delegation.js');
  await prepareSandboxCgroupForRole(process.env);
  const { probePluginSandbox } = await import('../plugin/sandbox-probe.js');
  const probe = await probePluginSandbox();
  if (probe.state === 'unavailable') console.error(probe.reason);
  // A start of this home stops a PostgreSQL server a crash left before it serves: its data folder is no process's to
  // keep when no madarch process uses it.
  phase('databases');
  await stopDatabasesUnder(knowledgeRootOf(home), { extraStores: [authorizationStoreOf(home)] });
  // One fill store, every run through `runFill` (madarch-8bdc.2.5, item 6): the address a unit's tools answer at is
  // this process's own, read when they are opened because the server knows its address only once it listens.
  phase('manifests');
  const { daemonFills } = await import('./daemon-fills.js');
  const fills = daemonFills(home);
  try {
    const products = listProducts({ home });
    if (products.outcome !== 'listed') throw new Error(products.message);
    const findings = products.unreadable.map((one) => ({ file: one.file, line: one.line, message: one.message }));
    const validated: ValidatedManifests[] = [];
    const folders = products.products.map((one) => one.folder);
    const validationTerminal = startupBegin('manifest.validate');
    try {
    for (const folder of folders) {
      const read = validateProductManifests(folder);
      if (!read.ok) {
        findings.push(...read.findings);
      } else if (read.value !== undefined) validated.push(read.value);
    }
    if (findings.length > 0) throw new Error(findings.map((one) => `${one.file}:${one.line}: ${one.message}`).join('\n'));
    validationTerminal('ok');
    } catch (error) { validationTerminal('error'); throw error; }
    for (const value of validated) setManifestPublicationState(value.folder, { status: 'pending' });
    const publicationAbort = new AbortController();
    const activePublications = new Set<Promise<void>>();
    let manifests: ReturnType<typeof createManifestWatch> | undefined;
    let watch: UpdateWatch | undefined;
    const problemWarmups: Promise<void>[] = [];
    let stopping = false;
    const beginStop = (): void => {
      stopping = true;
      watch?.stop();
      manifests?.stop();
      publicationAbort.abort(new Error(`${import.meta.path}:792: the daemon is stopping; manifest publication was cancelled`));
    };
    const publishOne = async (value: ValidatedManifests, preparingStartup: boolean): Promise<void> => {
      publicationAbort.signal.throwIfAborted();
      setManifestPublicationState(value.folder, { status: 'pending' });
      const terminal = startupBegin('catalogue.publish');
      try {
        await fills.publishManifests(value, publicationAbort.signal, server.url);
        publicationAbort.signal.throwIfAborted();
        setManifestPublicationState(value.folder, { status: 'published' });
        terminal('ok');
        if (preparingStartup) {
          problemWarmups.push(server.prepareProblemCount(value.folder, publicationAbort.signal).catch((error: unknown) => {
            if (!publicationAbort.signal.aborted) console.error(`${value.folder}:1: the initial Problems count could not be prepared: ${String(error)}`);
          }));
        }
      } catch (error) {
        terminal('error');
        setManifestPublicationState(value.folder, { status: 'failed', message: String(error) });
        throw error;
      }
    };
    const publish = (value: ValidatedManifests, preparingStartup = false): Promise<void> => {
      const work = publishOne(value, preparingStartup);
      activePublications.add(work);
      void work.then(() => activePublications.delete(work), () => activePublications.delete(work));
      return work;
    };
    const { startServer } = await import('../server/http.js');
    const server = await startServer({
      startupPhase: phase,
      productHome: home,
      knowledgeRoot: knowledgeRootOf(home),
      daemonStartedAt,
      directFillRunId: fills.directFillRunId,
      appFolder: process.env.MADARCH_APP_DIST,
      port: options.port,
      host: options.host ?? '127.0.0.1',
      publicOrigin: proxyPublicOrigin(process.env.MADARCH_PUBLIC_URL),
      orchestrator: {
        stop: async () => {
          beginStop();
          await publication;
          await Promise.allSettled([...activePublications]);
          await Promise.all(problemWarmups);
          await fills.stop();
        },
      },
    });
    if (token !== undefined) clearStart(home, token);
    // Valid declarations may take seconds to publish. The listener can answer truthfully meanwhile;
    // validation above is still a hard start gate, before any public socket is opened.
    const publication = (async () => {
      for (const value of validated) {
        if (stopping) return;
        try { await publish(value, true); }
        catch (error) { console.error(`${value.folder}:1: the manifest catalogue could not be published: ${String(error)}`); }
      }
      if (!stopping) {
        manifests = createManifestWatch(folders, publish, (line) => console.error(line), home);
        // Re-read after the watches exist: an edit during startup must not be lost.
        for (const folder of folders) {
          if (stopping) break;
          await manifests.refresh(folder);
        }
      }
    })().catch((error: unknown) => console.error(`the manifest catalogue could not be watched: ${String(error)}`));
    // The update after commits to a default branch (madarch-tzte.26.2) runs beside the wikis: its first pass reads
    // each repository's head as the baseline, and a commit after it starts one debounced run of that product. The
    // pass is not awaited here — a head that moved while the server was stopped starts a whole run in it, and a
    // server that could not be stopped until a fill ended would be a server nobody can stop — and a watcher that
    // cannot start says so and the server serves on, since a wiki still answers without it.
    let watching: Promise<void> = Promise.resolve();
    try {
      watch = daemonUpdateWatch(home, fills);
      const started = watch;
      watching = started.outset().then(() => undefined, (error: unknown) => {
        console.error(`the updates after commits to a default branch of the products home ${home} could not be watched, so no commit starts one: ${(error as Error).message}`);
        started.stop();
      });
    } catch (error) {
      console.error(`the updates after commits to a default branch of the products home ${home} could not be watched, so no commit starts one: ${(error as Error).message}`);
      watch?.stop();
      watch = undefined;
    }
    try {
      await new Promise<void>((resolveDone) => {
        const stop = (): void => {
          beginStop();
          process.removeListener('SIGTERM', stop);
          process.removeListener('SIGINT', stop);
          resolveDone();
        };
        process.once('SIGTERM', stop);
        process.once('SIGINT', stop);
      });
    } finally {
      // No pass starts after this one, and a run already under way is not waited for: a stop that waited for a fill
      // to end is a stop nobody can use. The orchestrator's own recovery owns what a killed run leaves (decision
      // 0027's crash suite), and the pass that loses the database says so in the log through `watching`.
      beginStop();
      void watching;
    }
    await server.stop();
    // A server that ended leaves no store's PostgreSQL server running: the last owner's close stops the ones it opened,
    // and this stops any a child or a failed close left with no madarch process using it.
    await stopDatabasesUnder(knowledgeRootOf(home), { force: true, extraStores: [authorizationStoreOf(home)] });
    return 0;
  } catch (error) {
    await fills.stop().catch(() => undefined);
    console.error(`the products server could not start: ${(error as Error).message}`);
    return 1;
  }
}
