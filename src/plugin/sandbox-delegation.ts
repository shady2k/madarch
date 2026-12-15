/**
 * The cgroup layout a plugin sandbox needs (madarch-64o5.86): where the user's systemd manager delegates cpu, memory
 * and pids, madarch moves itself into a child cgroup and gives plugins a sibling cgroup that can hand the controllers
 * on. A cgroup that holds a process cannot hand controllers to its children, so the daemon and the plugins never share
 * one.
 *
 * Every file this module reads or writes stands inside a span: the cgroup files are the machine's own answer, and a run
 * that fails here says which read or write it failed at. The cgroup files' contents are read as the format states them —
 * one line of controller names separated by spaces — never matched as text.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSpan, withSpanSync } from '../obs/trace.js';

const WHERE = 'src/plugin/sandbox-delegation.ts';
const HERE = fileURLToPath(import.meta.url);
const CGROUP_ROOT = '/sys/fs/cgroup';
const CONTROLLERS = ['cpu', 'memory', 'pids'] as const;

/**
 * The names a cgroup v2 file holds: its one line, split at the separator the format uses (a space), with the empty
 * pieces between repeated spaces dropped and each name taken as it stands.
 */
function controllerNames(text: string): string[] {
  const names: string[] = [];
  for (const part of text.trim().split(' ')) {
    if (part !== '') names.push(part);
  }
  return names;
}

/** The cgroup path one line of `/proc/self/cgroup` names, as the cgroup root sees it, or undefined when the line is no v2 line. */
function cgroupPathOf(line: string): string | undefined {
  // The format is `hierarchy-ID:controller-list:cgroup-path`; a cgroup v2 line has the id 0 and no controller list.
  const first = line.indexOf(':');
  if (first < 0) return undefined;
  const second = line.indexOf(':', first + 1);
  if (second < 0) return undefined;
  if (line.slice(0, first) !== '0') return undefined;
  if (line.slice(first + 1, second) !== '') return undefined;
  const path = line.slice(second + 1);
  if (path === '') return undefined;
  // The line names an absolute path; the answer is that path below the cgroup root, as path functions state it.
  return posix.relative('/', posix.normalize(path));
}

/** The cgroup path this process stands in, from `/proc/self/cgroup`, without a leading slash. */
export async function ownCgroupPath(procFile = '/proc/self/cgroup'): Promise<string | undefined> {
  const read = (): string | undefined => {
    try {
      const text = readFileSync(procFile, 'utf8');
      for (const line of text.split('\n')) {
        const path = cgroupPathOf(line);
        if (path !== undefined && path !== '') return path;
      }
      return undefined;
    } catch {
      return undefined;
    }
  };
  return await withSpan('sandbox.cgroup.own', { 'madarch.cgroup.file': procFile }, async () => read());
}

/** The controllers a cgroup offers its children, read from its own `cgroup.controllers`. */
async function controllersOf(folder: string): Promise<string[]> {
  const read = (): string[] => {
    try {
      const text = readFileSync(join(folder, 'cgroup.controllers'), 'utf8');
      return controllerNames(text);
    } catch {
      return [];
    }
  };
  return await withSpan('sandbox.cgroup.controllers', { 'madarch.cgroup.folder': folder }, async () => read());
}

/** The controllers a cgroup hands its children, read from its own `cgroup.subtree_control`. */
async function handedOf(folder: string): Promise<string[]> {
  const read = (): string[] => {
    try {
      const text = readFileSync(join(folder, 'cgroup.subtree_control'), 'utf8');
      return controllerNames(text);
    } catch {
      return [];
    }
  };
  return await withSpan('sandbox.cgroup.handed', { 'madarch.cgroup.folder': folder }, async () => read());
}

/** Whether this machine's user manager already delegates the three controllers somewhere below the session. */
export async function userManagerDelegates(root = CGROUP_ROOT, uid = typeof process.getuid === 'function' ? process.getuid() : undefined): Promise<boolean> {
  if (uid === undefined) return false;
  const userService = join(root, 'user.slice', `user-${String(uid)}.slice`, `user@${String(uid)}.service`);
  const offered = await controllersOf(userService);
  const handed = await handedOf(userService);
  return CONTROLLERS.every((name) => offered.includes(name) && handed.includes(name));
}

/** Whether a start may put the daemon in a transient delegated user scope: the user manager delegates, and systemd-run stands. */
export async function canStartDelegatedScope(root = CGROUP_ROOT): Promise<boolean> {
  return await userManagerDelegates(root) && existsSync(join(root, 'user.slice'));
}

/** The user runtime folder a `systemd-run --user` call needs, or the plain reason none is reachable. */
export interface DelegatedRuntime {
  readonly dir?: string;
  readonly problem?: string;
}

/**
 * Resolves the folder `systemd-run --user` must see in `XDG_RUNTIME_DIR`. A service or agent context may carry another
 * value (for example `/run/service-runtime`) even though the account's own manager bus stands at `/run/user/<uid>`; systemd-run
 * then fails to find the private socket and the start silently falls back to a direct child. The current folder wins
 * when it holds the user manager's socket, otherwise the account's own runtime folder is used.
 */
export function delegatedRuntimeDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  uid = typeof process.getuid === 'function' ? process.getuid() : undefined,
  exists: (path: string) => boolean = existsSync,
): DelegatedRuntime {
  const hasBus = (folder: string | undefined): folder is string =>
    folder !== undefined && folder !== '' && (exists(join(folder, 'systemd', 'private')) || exists(join(folder, 'bus')));
  const current = env['XDG_RUNTIME_DIR']?.trim();
  if (hasBus(current)) return { dir: current };
  if (uid !== undefined) {
    const real = `/run/user/${String(uid)}`;
    if (hasBus(real)) return { dir: real };
  }
  const named = current === undefined || current === '' ? 'XDG_RUNTIME_DIR is not set' : `XDG_RUNTIME_DIR=${current} has no user manager bus`;
  return { problem: uid === undefined ? named : `${named}, and /run/user/${String(uid)} has no user manager bus` };
}

/** The sockets a D-Bus address list names through `unix:path=`; other transports name no path. */
function dbusUnixPaths(address: string): string[] {
  const paths: string[] = [];
  for (const entry of address.split(';')) {
    const colon = entry.indexOf(':');
    if (colon < 0 || entry.slice(0, colon) !== 'unix') continue;
    for (const pair of entry.slice(colon + 1).split(',')) {
      const equal = pair.indexOf('=');
      if (equal > 0 && pair.slice(0, equal) === 'path') {
        const value = pair.slice(equal + 1);
        if (value !== '') paths.push(value);
      }
    }
  }
  return paths;
}

/** Whether a session bus address names a usable socket: a non-unix address stands, a `unix:path=` must exist. */
function dbusAddressUsable(address: string, exists: (path: string) => boolean): boolean {
  const paths = dbusUnixPaths(address);
  return paths.length === 0 || paths.some((path) => exists(path));
}

/** Whether a session bus address points into the runtime folder being left behind. */
function dbusPointsInto(address: string, folder: string | undefined): boolean {
  if (folder === undefined || folder === '') return false;
  return dbusUnixPaths(address).some((path) => path === folder || path.startsWith(`${folder}/`));
}

/**
 * The environment for a delegated scope: the caller's, with `XDG_RUNTIME_DIR` at the found runtime folder. A session
 * bus address from the folder being left, or one naming a socket that is not there, is replaced by the found folder's
 * `bus` only when that socket exists; without one the stale variable is dropped, so systemd-run --user falls back to
 * the manager's private socket.
 */
export function delegatedScopeEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  uid = typeof process.getuid === 'function' ? process.getuid() : undefined,
  exists: (path: string) => boolean = existsSync,
  runtime = delegatedRuntimeDir(env, uid, exists),
): NodeJS.ProcessEnv {
  if (runtime.dir === undefined || runtime.dir === env['XDG_RUNTIME_DIR']) return { ...env };
  const result: NodeJS.ProcessEnv = { ...env, XDG_RUNTIME_DIR: runtime.dir };
  const address = env['DBUS_SESSION_BUS_ADDRESS']?.trim();
  const stale = address !== undefined && address !== ''
    && (dbusPointsInto(address, env['XDG_RUNTIME_DIR']?.trim()) || !dbusAddressUsable(address, exists));
  const bus = join(runtime.dir, 'bus');
  if (exists(bus)) {
    if (address === undefined || address === '' || stale) result['DBUS_SESSION_BUS_ADDRESS'] = `unix:path=${bus}`;
  } else if (stale) {
    delete result['DBUS_SESSION_BUS_ADDRESS'];
  }
  return result;
}

/** The file beside a pid receipt that holds the wrapper script: one per daemon home, written whole on each start. */
const RECEIPT_SCRIPT_NAME = '.madarch-daemon-scope.sh';

/**
 * The shell that writes the scoped process's own pid, then becomes the daemon.
 *
 * `systemd-run` expands the words it is handed: on systemd 262 `--expand-environment` is on by default, `--scope`
 * included, so a `$$` written into an argument reaches the shell as `$` and the receipt held `$` instead of the pid
 * (madarch-4ag1). The words handed to it therefore carry no `$` and no `%`: the receipt's path, the daemon's command
 * and its arguments arrive as this script's positional parameters, and the script's own two lines are a file that
 * `systemd-run` never looks into.
 */
const RECEIPT_SCRIPT = 'echo "$$" > "$1" || exit 1\nshift\nexec "$@"\n';

/**
 * Writes the receipt script beside the pid file and answers its path. The file is replaced whole, so a start that
 * reads it never reads half of one, and its content is the same on every start. A write that fails takes its own
 * partial file with it: a home is not left holding `.madarch-daemon-scope.sh.<pid>` for a start that never happened.
 */
function receiptScript(pidFile: string): string {
  const path = join(dirname(pidFile), RECEIPT_SCRIPT_NAME);
  const partial = `${path}.${String(process.pid)}`;
  withSpanSync('fs.write', { 'file.path': path }, (span) => {
    try {
      writeFileSync(partial, RECEIPT_SCRIPT, { mode: 0o600 });
      renameSync(partial, path);
    } catch (error) {
      try { unlinkSync(partial); } catch { /* never written, or already renamed */ }
      throw error;
    }
    span.setAttribute('file.bytes', Buffer.byteLength(RECEIPT_SCRIPT));
  });
  return path;
}

/** The command that starts a daemon in a transient delegated user scope, with its real pid written for the caller. */
export function delegatedScopeCommand(command: string, args: readonly string[], pidFile: string, unit: string): { command: string; args: string[] } {
  return {
    command: 'systemd-run',
    args: ['--user', '--scope', '--quiet', '--unit', unit, '-p', 'Delegate=yes', '--', '/bin/sh', receiptScript(pidFile), pidFile, command, ...args],
  };
}

export interface DelegationResult {
  readonly ok: true;
  readonly parent: string;
  /** Whether this call made the layout; false when it was already there. */
  readonly made: boolean;
}

/**
 * Gives this process plugins' cgroup: a child `daemon` holds this process, a sibling `plugins` hands cpu, memory and
 * pids to each plugin's cgroup. Called once at start; a second call answers the layout it finds.
 */
export async function prepareSandboxCgroup(env: NodeJS.ProcessEnv = process.env, root = CGROUP_ROOT): Promise<DelegationResult | { ok: false; message: string }> {
  const named = env['MADARCH_PLUGIN_CGROUP'];
  const own = await ownCgroupPath();
  if (own === undefined) return { ok: false, message: `${WHERE}:1: ${HERE}: /proc/self/cgroup names no cgroup v2 folder for this process` };
  const ownFolder = join(root, own);
  // The name is the caller's, and it holds only while this process stands inside it: a daemon the user manager carried
  // into a transient scope is outside the subtree the caller delegated, and the kernel lets it move a plugin's tree
  // only inside its own. There the layout is made under this process's own cgroup, and the name that travels with the
  // roles is that one.
  const inside = named !== undefined && named !== '' && (ownFolder === named || ownFolder.startsWith(`${named}/`));
  if (named !== undefined && named !== '' && inside) {
    return existsSync(join(named, 'cgroup.controllers'))
      ? { ok: true, parent: named, made: false }
      : { ok: false, message: `${WHERE}:1: ${HERE}: MADARCH_PLUGIN_CGROUP names ${named}, and it is not a cgroup v2 folder on this machine` };
  }
  if (named !== undefined && named !== '' && !existsSync(join(named, 'cgroup.controllers'))) {
    return { ok: false, message: `${WHERE}:1: ${HERE}: MADARCH_PLUGIN_CGROUP names ${named}, and it is not a cgroup v2 folder on this machine` };
  }
  const offered = await controllersOf(ownFolder);
  const missing = CONTROLLERS.filter((name) => !offered.includes(name));
  if (missing.length > 0) return { ok: false, message: `${WHERE}:1: ${HERE}: ${ownFolder} does not offer the ${missing.join(', ')} controller${missing.length === 1 ? '' : 's'}` };
  // A daemon already placed in its child keeps that layout, and the folder it hands plugins is named again: a second
  // call is handed a fresh environment, and a caller that found no name would put its plugins under the daemon's own
  // cgroup, which holds this process.
  if (own.endsWith('/daemon')) {
    const parent = join(ownFolder, '..', 'plugins');
    const handed = await handedOf(parent);
    if (existsSync(join(parent, 'cgroup.controllers')) && CONTROLLERS.every((name) => handed.includes(name))) {
      env['MADARCH_PLUGIN_CGROUP'] = parent;
      return { ok: true, parent, made: false };
    }
  }
  const daemon = join(ownFolder, 'daemon');
  const plugins = join(ownFolder, 'plugins');
  // The three steps of the layout each reach the cgroup filesystem, and each runs inside the span of its own step: the
  // span opens in this function and encloses the call that writes.
  const makeFolders = (): void => {
    mkdirSync(daemon, { recursive: true });
    mkdirSync(plugins, { recursive: true });
  };
  const moveIntoDaemon = (): void => {
    writeFileSync(join(daemon, 'cgroup.procs'), String(process.pid));
  };
  const hand = (plus: string): void => {
    writeFileSync(join(ownFolder, 'cgroup.subtree_control'), plus);
    writeFileSync(join(plugins, 'cgroup.subtree_control'), plus);
  };
  try {
    await withSpan('sandbox.cgroup.mkdir', { 'madarch.cgroup.folder': plugins }, async () => makeFolders());
  } catch (error) {
    return { ok: false, message: `${WHERE}:1: ${HERE}: the cgroups ${daemon} and ${plugins} cannot be made: ${(error as Error).message}` };
  }
  try {
    await withSpan('sandbox.cgroup.move', { 'madarch.cgroup.folder': daemon }, async () => moveIntoDaemon());
  } catch (error) {
    return { ok: false, message: `${WHERE}:1: ${HERE}: this process cannot move into ${daemon}: ${(error as Error).message}` };
  }
  const plus = CONTROLLERS.map((name) => `+${name}`).join(' ');
  try {
    await withSpan('sandbox.cgroup.hand', { 'madarch.cgroup.folder': ownFolder }, async () => hand(plus));
  } catch (error) {
    return { ok: false, message: `${WHERE}:1: ${HERE}: ${ownFolder} cannot hand ${plus} to its children: ${(error as Error).message}` };
  }
  const taken = await handedOf(plugins);
  if (!CONTROLLERS.every((name) => taken.includes(name))) {
    return { ok: false, message: `${WHERE}:1: ${HERE}: ${plugins} did not take ${plus} after the write` };
  }
  env['MADARCH_PLUGIN_CGROUP'] = plugins;
  return { ok: true, parent: plugins, made: true };
}

/**
 * The variable a launcher answers the role it starts with (madarch-hwke): the role makes no layout of its own when it
 * finds one, because the launcher already made it — or already told the operator why it could not.
 */
export const CGROUP_ANSWER = 'MADARCH_CGROUP_ANSWER';

/** What a launcher tells the role it starts about the layout. */
export type CgroupAnswer = 'made' | 'refused';

/**
 * Makes the layout for the role this process is about to start, and answers what the role is told (madarch-hwke). A
 * launcher stands beside the role it starts for as long as it serves, so it is the launcher that must leave the scope
 * root empty of processes: a cgroup that holds one cannot hand its controllers to children, and the kernel answers
 * EBUSY to the write that would. `undefined` is a machine that needs no layout at all — no Linux, or plugins running
 * unconfined. The environment handed in is the launcher's copy, never its own: what the layout names is passed to the
 * role alone.
 */
export async function prepareSandboxCgroupForChild(env: NodeJS.ProcessEnv = process.env): Promise<CgroupAnswer | undefined> {
  if (process.platform !== 'linux' || env['MADARCH_PLUGIN_SANDBOX'] === 'off') return undefined;
  const cgroup = await prepareSandboxCgroup(env);
  if (!cgroup.ok) console.error(cgroup.message);
  return cgroup.ok ? 'made' : 'refused';
}

/**
 * Makes the layout this process's own role needs, unless the launcher that started it answered already (madarch-hwke):
 * the launcher makes the layout before the spawn, so no process of the start stands in the delegated scope root when
 * its controllers are handed on.
 */
export async function prepareSandboxCgroupForRole(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (env[CGROUP_ANSWER] === 'made' || env[CGROUP_ANSWER] === 'refused') return;
  await prepareSandboxCgroupForChild(env);
}
