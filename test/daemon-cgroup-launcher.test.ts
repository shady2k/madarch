/**
 * A daemon start in a delegated cgroup v2 scope (madarch-hwke). The launcher stands beside the api role for as long as
 * it serves, so it is the launcher that must leave the scope root empty of processes: a cgroup that holds one cannot
 * hand its controllers to children, and the kernel answers EBUSY to the write that would. The layout is therefore made
 * before the spawn, and the role is told the layout it inherited instead of making one of its own.
 *
 * The first two cases read the kernel's own answer and run only where a delegated cgroup is writable by this account
 * (`madarch-sandbox`); the third holds on any Linux machine.
 *
 * The port the daemon serves on is picked from the kernel and released before the fresh start binds it, and every
 * other file of a shard picks its ports the same way: a start that loses its port to one of them is given another,
 * so a collision costs one retry instead of a red shard (ALX-4047).
 */
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { CGROUP_ANSWER, prepareSandboxCgroupForChild, prepareSandboxCgroupForRole } from '../src/plugin/sandbox-delegation.js';
import { answersAsDaemon } from '../src/product/daemon.js';

const WHERE = import.meta.path;
const CGROUP_ROOT = '/sys/fs/cgroup';
const CLI = fileURLToPath(new URL('../scripts/madarch.ts', import.meta.url));

/** The cgroup this machine delegates to madarch, when it is a folder this account may make child cgroups in. */
const delegated = ((): string | undefined => {
  const parent = process.env['MADARCH_PLUGIN_CGROUP'];
  if (process.platform !== 'linux' || parent === undefined || parent === '') return undefined;
  return existsSync(join(parent, 'cgroup.controllers')) ? parent : undefined;
})();

function makeScope(parent: string, name: string): string {
  const scope = join(parent, `${name}-${String(process.pid)}`);
  mkdirSync(scope);
  return scope;
}

/** Removes a cgroup the way the kernel allows it: the deepest folder first, its files going with the folder. */
function removeCgroup(folder: string): void {
  let entries: import('node:fs').Dirent[] = [];
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) if (entry.isDirectory()) removeCgroup(join(folder, entry.name));
  try { rmdirSync(folder); } catch { /* the kernel keeps a cgroup that still holds a process */ }
}

/** The folder a pid stands in: the path `/proc/<pid>/cgroup` names, made whole under the cgroup root. */
function cgroupOf(pid: number): string {
  const text = readFileSync(`/proc/${String(pid)}/cgroup`, 'utf8').trim();
  const line = text.split('\n').find((one) => one.startsWith('0::'));
  if (line === undefined) throw new Error(`${WHERE}:1: /proc/${String(pid)}/cgroup names no cgroup v2 line: ${text}`);
  return join(CGROUP_ROOT, line.slice('0::'.length));
}

/** The controllers a cgroup hands its children, in code-point order. */
function handed(folder: string): string[] {
  return readFileSync(join(folder, 'cgroup.subtree_control'), 'utf8').trim().split(/\s+/u).filter((one) => one !== '').sort();
}

/** The environment a pid was started with, one `NAME=value` per entry. */
function environOf(pid: number): string[] {
  return readFileSync(`/proc/${String(pid)}/environ`, 'utf8').split('\0').filter((one) => one !== '');
}

/**
 * Waits for a fact the kernel or the program states, and names what did not arrive at the bound. A start that has
 * ended is over: with `ended`, the wait gives up at once rather than hold the bound for a program that no longer
 * runs, so a port the start lost is answered in the first second instead of the twentieth.
 */
async function waitFor(what: string, read: () => string | undefined, boundMs = 20000, ended?: () => boolean): Promise<string> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== '') return value;
    if (ended?.() === true) throw new Error(`${WHERE}:1: ${what} did not arrive: the start had ended`);
    if (Date.now() > deadline) throw new Error(`${WHERE}:1: ${what} did not arrive within ${String(boundMs)} ms`);
    await new Promise<void>((done) => setTimeout(done, 20));
  }
}

/** A port the kernel hands out as free — free, that is, only for the moment it is picked: the case lets it go at once. */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      if (address === null || typeof address === 'string') { reject(new Error(`${WHERE}:1: no TCP address to pick a port from`)); return; }
      listener.close(() => resolve(address.port));
    });
  });
}

/**
 * Whether a start ended because another process held the port it was given (ALX-4047). The case picks a port the
 * kernel reports free and releases it before the daemon binds it, and every other file of the shard picks its ports
 * the same way, so one of them can take this one in between: the daemon then ends with the bind refused. These are
 * the two ways that refusal is worded: Bun's own sentence, which names the port, and the errno beside it.
 */
function lostItsPort(err: string, port: number): boolean {
  return err.includes(`Is port ${String(port)} in use`) || err.includes('EADDRINUSE');
}

/**
 * How many ports this case tries. A port that another file of the shard took costs one retry and never a red shard;
 * a start that really failed still names itself, because the attempt after the last one throws what it read.
 */
const PORT_TRIES = 3;

/** Stops a child the way the daemon's own stop does, and kills it if it will not leave. */
async function stop(proc: Bun.Subprocess, boundMs = 20000): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill('SIGTERM');
  const ended = await Promise.race([proc.exited.then(() => true), new Promise<boolean>((done) => { setTimeout(() => done(false), boundMs); })]);
  if (!ended) proc.kill('SIGKILL');
  await proc.exited;
}

test.skipIf(delegated === undefined)('a launcher in a delegated scope empties the scope root and the api role inherits the layout', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-hwke-home-'));
  const app = join(home, 'app');
  mkdirSync(join(app, 'assets'), { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><script src="/assets/app.js"></script>');
  writeFileSync(join(app, 'assets', 'app.js'), 'ok');
  const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_HOME: home, HOME: home, MADARCH_DAEMON_TOKEN: 'hwke-test-token', MADARCH_APP_DIST: app };
  delete env['MADARCH_PLUGIN_CGROUP'];
  delete env['MADARCH_PLUGIN_SANDBOX'];
  delete env[CGROUP_ANSWER];
  try {
    for (let attempt = 1; ; attempt++) {
      // Each attempt makes a scope of its own and picks a port of its own, so nothing a start that lost its port
      // left is ever read as a fact of the attempt that answered.
      const scope = makeScope(delegated!, `hwke-scope-${String(attempt)}`);
      const port = await freePort();
      // The scope's own process, replaced by the launcher: this is how `systemd-run --scope` starts a daemon.
      const launcher = Bun.spawn(['/bin/sh', '-c', 'echo $$ > "$1/cgroup.procs" || exit 97; shift; exec "$@"', 'sh', scope, process.execPath, CLI, 'daemon-serve', '--home', home, '--port', String(port)], { env, stdout: 'pipe', stderr: 'pipe' });
      const printed = new Response(launcher.stdout).text();
      const said = new Response(launcher.stderr).text();
      const ended = (): boolean => launcher.exitCode !== null || launcher.signalCode !== null;
      let out = '';
      let err = '';
      let ready = false;
      let failure: Error | undefined;
      try {
        const launcherPid = launcher.pid!;
        const children = await waitFor('the api role the launcher starts', () => {
          try { return readFileSync(`/proc/${String(launcherPid)}/task/${String(launcherPid)}/children`, 'utf8').trim(); } catch { return undefined; }
        }, 20000, ended);
        const api = Number(children.split(/\s+/u)[0]);
        expect(Number.isInteger(api) && api > 0).toBe(true);
        await waitFor('the api role in the daemon cgroup', () => cgroupOf(api) === join(scope, 'daemon') ? 'there' : undefined, 20000, ended);
        // No process of the start stands in the scope root, and the controllers are handed on in both folders.
        expect(cgroupOf(launcherPid)).toBe(join(scope, 'daemon'));
        expect(cgroupOf(api)).toBe(join(scope, 'daemon'));
        expect(handed(scope)).toEqual(['cpu', 'memory', 'pids']);
        expect(handed(join(scope, 'plugins'))).toEqual(['cpu', 'memory', 'pids']);
        // The role is told the layout, so it makes none of its own and names the plugins' folder.
        expect(environOf(api)).toContain(`MADARCH_PLUGIN_CGROUP=${join(scope, 'plugins')}`);
        expect(environOf(api)).toContain(`${CGROUP_ANSWER}=made`);
        const deadline = Date.now() + 20000;
        while (!ready && !ended() && Date.now() < deadline) {
          ready = await answersAsDaemon(port, 'hwke-test-token');
          if (!ready) await new Promise<void>((done) => setTimeout(done, 20));
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      } finally {
        await stop(launcher);
        out = await printed;
        err = await said;
        removeCgroup(scope);
      }
      // A port the kernel reported free is free only until the daemon binds it, and every other file of the shard
      // picks its ports the same way, so one of them can take this one in between (ALX-4047). That refusal is the
      // only end this case answers by trying again: the assertions of every attempt are the same ones, and any
      // other end — a kernel that refused the write, a role that stood in no cgroup, a daemon silent on a port it
      // held — is thrown with the facts the case read, never retried.
      if (lostItsPort(err, port)) {
        if (attempt < PORT_TRIES) continue;
        throw new Error(`${WHERE}:1: the port was taken on every attempt; port=${String(port)} attempts=${String(attempt)} stderr=${err}`);
      }
      if (failure !== undefined) throw failure;
      if (!ready) throw new Error(`${WHERE}:1: daemon did not answer; port=${String(port)} exit=${String(launcher.exitCode)} signal=${String(launcher.signalCode)} stdout=${out} stderr=${err}`);
      // The kernel's refusal is the failure this start must not have: it is read after the start has ended.
      expect(err).not.toContain('EBUSY');
      expect(err).not.toContain('cannot hand');
      expect(out).not.toContain('EBUSY');
      return;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test.skipIf(delegated === undefined)('a cgroup that holds a process hands no controller to its children', async () => {
  const scope = makeScope(delegated!, 'hwke-held');
  const holder = Bun.spawn(['/bin/sh', '-c', 'echo $$ > "$1/cgroup.procs" || exit 97; exec sleep 60', 'sh', scope], { stdout: 'ignore', stderr: 'pipe' });
  try {
    await waitFor('the holder in the scope', () => readFileSync(join(scope, 'cgroup.procs'), 'utf8').trim() === String(holder.pid) ? 'held' : undefined);
    // The write the launcher makes for its role, refused while a process still stands in the scope root: this is the
    // EBUSY of madarch-hwke.
    expect(() => writeFileSync(join(scope, 'cgroup.subtree_control'), '+cpu +memory +pids')).toThrow(/EBUSY/u);
    expect(handed(scope)).toEqual([]);
    await stop(holder, 5000);
    await waitFor('the scope to empty', () => readFileSync(join(scope, 'cgroup.procs'), 'utf8').trim() === '' ? 'empty' : undefined);
    // The same write once no process stands there: what the launcher does before it spawns the role.
    writeFileSync(join(scope, 'cgroup.subtree_control'), '+cpu +memory +pids');
    expect(handed(scope)).toEqual(['cpu', 'memory', 'pids']);
  } finally {
    await stop(holder, 5000);
    removeCgroup(scope);
  }
});

test.skipIf(process.platform !== 'linux')('a launcher tells why it could not make the layout once, and the role repeats none', async () => {
  const said: string[] = [];
  const original = console.error;
  console.error = (...parts: unknown[]): void => { said.push(parts.map((part) => String(part)).join(' ')); };
  try {
    const missing = join(tmpdir(), 'madarch-no-cgroup');
    const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_PLUGIN_CGROUP: missing };
    delete env[CGROUP_ANSWER];
    expect(await prepareSandboxCgroupForChild(env)).toBe('refused');
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(missing);
    // The role reads the launcher's answer and makes none of its own: the operator is told once, not twice.
    env[CGROUP_ANSWER] = 'refused';
    await prepareSandboxCgroupForRole(env);
    expect(said).toHaveLength(1);
    env[CGROUP_ANSWER] = 'made';
    await prepareSandboxCgroupForRole(env);
    expect(said).toHaveLength(1);
    for (const answer of ['', 'unknown']) {
      env[CGROUP_ANSWER] = answer;
      await prepareSandboxCgroupForRole(env);
      expect(said.at(-1)).toContain(missing);
    }
    expect(said).toHaveLength(3);
  } finally { console.error = original; }
});

test('plugins set to run unconfined need no layout', async () => {
  const missing = join(tmpdir(), 'madarch-no-cgroup');
  const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off', MADARCH_PLUGIN_CGROUP: missing };
  delete env[CGROUP_ANSWER];
  expect(await prepareSandboxCgroupForChild(env)).toBeUndefined();
  expect(env['MADARCH_PLUGIN_CGROUP']).toBe(missing);
});
