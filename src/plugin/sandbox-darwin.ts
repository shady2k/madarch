/**
 * The macOS sandbox (decision 0035, item 9): `/usr/bin/sandbox-exec` with a
 * deny-by-default profile, rlimits for memory, cpu time and processes, and the
 * plugin's tree tracked and killed by process group.
 *
 * macOS has no cgroups. A process bounds itself by rlimits, which its children
 * inherit, and the host kills the group it started; a descendant that leaves
 * the group — which the profile does not reliably prevent — is outside these
 * bounds. That is a known limit of this platform, stated in the operations
 * page (docs/system/plugin-sandbox.md), not hidden here.
 */
import { withSpanSync } from '../obs/trace.js';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CgroupCounters, CgroupLimits } from './cgroup.js';
import { log } from '../obs/log.js';
import { STDERR_LOG_BYTES, SandboxSignalError, signalProcessGroup, type SandboxProcess, type StderrLog } from './sandbox.js';

/** Where a refusal stands. */
import { pluginInvocation } from './invocation.js';
import type { SandboxTool } from './tools.js';

const WHERE = 'src/plugin/sandbox-darwin.ts';
const REAP_GRACE_MS = 50;

/** ALX-4473: remove this observer after the macOS CI capture. */
function darwinCiDiagnostics(child: ChildProcess, stderr: { bytes: number; kept: Buffer; truncated: boolean }) {
  if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || process.env.MADARCH_DARWIN_PLUGIN_DIAGNOSTICS !== '1') return;
  const started = performance.now();
  const pid = child.pid;
  let sequence = 0;
  const record = (event: string, details: Record<string, unknown> = {}) => {
    process.stderr.write(`ALX-4473 Darwin plugin ${JSON.stringify({
      event, sequence: ++sequence, elapsedMs: Math.round(performance.now() - started), pid, ...details,
    })}\n`);
  };
  const group = (event: string) => {
    if (pid === undefined || pid <= 1) {
      record(event, { group: 'no leader PID' });
      return;
    }
    const answer = withSpanSync('process.run', { 'process.command': '/bin/ps' }, () =>
      spawnSync('/bin/ps', ['-ax', '-o', 'pid=,ppid=,pgid=,uid=,stat='], {
        encoding: 'utf8', env: { LC_ALL: 'C' }, timeout: 1_000,
      }));
    if (answer.status !== 0) {
      record(event, {
        pgidTarget: pid, hostUid: process.getuid?.(), psStatus: answer.status,
        psError: (answer.error as NodeJS.ErrnoException | undefined)?.code,
      });
      return;
    }
    const members = [];
    for (const row of answer.stdout.trim().split('\n')) {
      const [member, parent, pgid, uid, state] = row.trim().replaceAll('\t', ' ').split(' ').filter(Boolean);
      if (state === undefined || (Number(pgid) !== pid && Number(member) !== pid)) continue;
      members.push({ pid: Number(member), ppid: Number(parent), pgid: Number(pgid), uid: Number(uid), state });
    }
    record(event, { pgidTarget: pid, hostUid: process.getuid?.(), members });
  };
  child.once('spawn', () => group('start'));
  child.stdout!.once('end', () => record('stdout-eof'));
  child.once('exit', (code, signal) => record('exit', { code, signal }));
  child.once('close', (code, signal) => record('close', {
    code, signal, stderr: stderr.kept.toString('utf8'), stderrBytes: stderr.bytes, stderrTruncated: stderr.truncated,
  }));
  return {
    beforeCleanup: () => {
      group('before-cleanup');
      if (pid === undefined || pid <= 1) return;
      let result = 'ok';
      try {
        process.kill(-pid, 0);
      } catch (error) {
        result = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN';
      }
      record('group-probe', { target: -pid, signal: 0, result });
    },
    record,
  };
}

/** The sentence the operations page and every record of a macOS run carry about the group kill. */
export const DARWIN_SETSID_LIMIT =
  'macOS has no cgroups: memory, cpu time and the process count are bounded by rlimits each process inherits, and the host kills the plugin by its process group. A descendant that calls setsid() leaves that group and is bounded by nothing; the Linux sandbox kills such a tree through its cgroup.';

/** One macOS sandbox's setup: the same folders the Linux sandbox binds, at their own paths. */
export interface DarwinSandboxSpec {
  readonly closureFolder: string;
  /** The repository a plugin that declared the `filesystem` right reads; absent, it reads no folder but its closure. */
  readonly repository?: string;
  readonly filesystemInputs?: readonly { readonly name: string; readonly folder: string }[];
  readonly tools?: readonly SandboxTool[];
  readonly workFolder: string;
  readonly runtime: string;
  readonly entry: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly limits: Pick<CgroupLimits, 'memoryBytes' | 'cpuPeriodMicros' | 'cpuQuotaMicros' | 'pids'>;
}

/** The deny-by-default profile: the closure and the repository may be read, /tmp written, and nothing else. */
export function darwinProfile(spec: DarwinSandboxSpec): string {
  const tools = (spec.tools ?? []).map((tool) => `(literal ${JSON.stringify(tool.executable)})`).join(' ');
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec (literal "${spec.runtime}") (subpath "${spec.closureFolder}") ${tools})`,
    '(allow sysctl-read)',
    '(allow mach-lookup (global-name "com.apple.system.logger"))',
    '(allow signal (target self))',
    `(allow file-read* (subpath "${spec.closureFolder}")${spec.repository === undefined ? '' : ` (subpath "${spec.repository}")`} ${(spec.filesystemInputs ?? []).map((input) => `(subpath "${input.folder}")`).join(' ')} (subpath "${spec.workFolder}") ${tools} (subpath "/usr/lib") (subpath "/System/Library"))`,
    '(allow file-read-metadata)',
    `(allow file-write* (subpath "${spec.workFolder}") (subpath "/private/tmp"))`,
    '(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))',
  ].join('\n');
}

export function darwinFillProfile(cwd: string, reads: readonly string[], executables: readonly string[],
  executableFolders: readonly string[] = [], home?: string): string {
  const paths = (kind: 'subpath' | 'literal', folders: readonly string[]) =>
    folders.map(folder => `(${kind} ${JSON.stringify(folder)})`).join(' ');
  const writable = home === undefined ? [cwd] : [cwd, home];
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork sysctl-read)',
    '(allow network-outbound)',
    `(allow process-exec ${paths('literal', executables)} ${paths('subpath', executableFolders)})`,
    '(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.mDNSResponder") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent") (global-name "com.apple.SecurityServer") (global-name "com.apple.ocspd"))',
    '(allow signal (target self))',
    '(allow file-read-metadata)',
    `(allow file-read* ${paths('subpath', [...writable, ...reads, '/usr/lib', '/System/Library', '/private/etc/ssl'])} ${paths('literal', ['/dev/null', '/dev/urandom', '/private/etc/resolv.conf', '/private/etc/hosts', '/Library/Keychains/System.keychain'])})`,
    `(allow file-write* ${paths('subpath', writable)} ${paths('literal', ['/dev/null', '/dev/stdout', '/dev/stderr'])})`,
  ].join('\n');
}

/** The wrapper the host runs: rlimits first, then the profile, then the plugin. */
export function darwinWrapper(spec: DarwinSandboxSpec, profileFile: string): string {
  const memoryKb = Math.max(1, Math.floor(spec.limits.memoryBytes / 1024));
  const cpuSeconds = Math.max(1, Math.ceil((spec.limits.cpuPeriodMicros / spec.limits.cpuQuotaMicros) * 600));
  return [
    '#!/bin/sh',
    `ulimit -v ${String(memoryKb)} 2>/dev/null || true`,
    `ulimit -t ${String(cpuSeconds)} 2>/dev/null || true`,
    `ulimit -u ${String(spec.limits.pids)} 2>/dev/null || true`,
    `exec /usr/bin/sandbox-exec -f '${profileFile}' -- '${spec.runtime}' ${pluginInvocation(spec.runtime, join(spec.closureFolder, spec.entry)).map((word) => `'${word}'`).join(' ')}`,
    '',
  ].join('\n');
}

/**
 * Starts one plugin under sandbox-exec: the wrapper is the group's leader, so
 * a stop or a cancel kills the tree whole; the counters are the numbers macOS
 * can answer — none of the cgroup's, so they stay zero.
 */
export async function startDarwinSandbox(spec: DarwinSandboxSpec): Promise<SandboxProcess> {
  withSpanSync('fs.mkdir', { 'file.path': spec.workFolder }, () => mkdirSync(spec.workFolder, { recursive: true }));
  log.info('the macOS sandbox bounds the tree by rlimits and its process group', { limit: DARWIN_SETSID_LIMIT });
  const profileFile = join(spec.workFolder, 'policy.sb');
  withSpanSync('fs.write', { 'file.path': profileFile, 'file.bytes': Buffer.byteLength(darwinProfile(spec)) }, () => writeFileSync(profileFile, darwinProfile(spec)));
  const wrapperFile = join(spec.workFolder, 'run.sh');
  const stderrFile = join(spec.workFolder, 'stderr.log');
  withSpanSync('fs.write', { 'file.path': wrapperFile, 'file.bytes': Buffer.byteLength(darwinWrapper(spec, profileFile)) }, () => writeFileSync(wrapperFile, darwinWrapper(spec, profileFile), { mode: 0o755 }));
  const stderr = { bytes: 0, kept: Buffer.alloc(0), truncated: false };
  const env: Record<string, string> = { HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', ...spec.environment };
  for (const tool of spec.tools ?? []) env[`MADARCH_TOOL_${tool.name.replaceAll('-', '_').toUpperCase()}`] = tool.executable;
  let child: ChildProcess;
  try {
    child = withSpanSync('process.run', { 'process.command': '/bin/sh', 'process.args': [wrapperFile] }, () => spawn('/bin/sh', [wrapperFile], { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: spec.workFolder }));
  } catch (error) {
    throw new Error(`${WHERE}:1: sandbox-exec could not be started for ${spec.closureFolder}: ${(error as Error).message}`);
  }
  child.stderr!.on('data', (chunk: Buffer) => {
    stderr.bytes += chunk.length;
    const held = Buffer.concat([stderr.kept, chunk]);
    if (held.length > STDERR_LOG_BYTES) {
      stderr.kept = held.subarray(held.length - STDERR_LOG_BYTES);
      stderr.truncated = true;
    } else {
      stderr.kept = held;
    }
  });
  const diagnostics = darwinCiDiagnostics(child, stderr);
  const signalGroup = (signal: NodeJS.Signals | 0): 'signaled' | 'empty' => {
    if (child.pid === undefined) return 'empty';
    if (signal === 'SIGKILL') diagnostics?.record('sigkill', { target: -child.pid });
    return signalProcessGroup(child.pid, signal);
  };
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.on('close', (code, signal) => done({ code, signal }));
  });
  const reaped = new Promise<true>((done) => child.once('exit', () => done(true)));
  const cleanup: SandboxProcess['cleanup'] = (options = {}) => {
    diagnostics?.beforeCleanup();
    if (options.force !== true && signalGroup(0) === 'empty') return 'empty';
    return signalGroup('SIGKILL') === 'empty' ? 'empty' : 'killed';
  };
  return {
    pid: child.pid ?? -1,
    write: (text) => { child.stdin!.write(text); },
    onStdout: (onData, onEnd) => {
      child.stdout!.on('data', (chunk: Buffer) => onData(chunk));
      child.stdout!.on('end', () => onEnd());
      child.on('error', (error) => onEnd(error.message));
    },
    freeze: () => { signalGroup('SIGSTOP'); },
    thaw: () => { signalGroup('SIGCONT'); },
    kill: () => {
      diagnostics?.beforeCleanup();
      signalGroup('SIGKILL');
    },
    cleanup,
    cleanupAfterStdoutEof: async () => {
      try {
        return cleanup({ force: true });
      } catch (error) {
        if (!(error instanceof SandboxSignalError) || error.errno !== 'EPERM') throw error;
        // XNU can refuse a zombie-only group until its leader is reaped. A
        // descendant can keep stdio open, so use exit and still signal the group.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<false>((done) => { timer = setTimeout(() => done(false), REAP_GRACE_MS); });
        try {
          if (!(await Promise.race([reaped, deadline]))) throw error;
        } finally {
          clearTimeout(timer);
        }
        return cleanup({ force: true });
      }
    },
    counters: (): CgroupCounters => ({ memoryPeakBytes: 0, oomKills: 0, pidsMaxHits: 0, cpuMicros: 0, pidsCurrent: 0 }),
    stderr: (): StderrLog => {
      withSpanSync('fs.write', { 'file.path': stderrFile, 'file.bytes': Buffer.byteLength(stderr.kept) }, () => writeFileSync(stderrFile, stderr.kept));
      return { file: stderrFile, totalBytes: stderr.bytes, truncated: stderr.truncated };
    },
    exited,
    dispose: async () => undefined,
  };
}
