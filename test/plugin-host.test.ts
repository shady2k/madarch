/**
 * The plugin host and the sandbox (decision 0035, items 5, 7, 9 and 13):
 * every bound the host holds a plugin to is exercised here against a fixture
 * plugin in the real sandbox — a missing introduction, a flood of output, a
 * silence where a heartbeat belongs, a pause that must not time out, a stop
 * that escalates, a fork past the pids bound, memory past the cgroup's, a
 * socket, a write outside the temporary folder, a read outside the snapshot,
 * a setsid child the cgroup kills, the closure's hash, the trust a release
 * gives and the validation that publishes nothing, an undeclared kind and a
 * partial unit's removals — and each failing case stands beside a run of the
 * same fixture that succeeds.
 *
 * These need bubblewrap and a cgroup delegated to madarch. Where the machine
 * lacks either, every case is skipped with the reason printed, never passed.
 */
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { operations as registry } from '../src/operations/registry.js';
import { ContractRefusal, validateUnitResult } from '../src/plugin/results.js';
import { PROTOCOL_VERSION } from '../src/plugin/protocol.js';
import { closureOf } from '../src/plugin/closure.js';
import { checkConformance } from '../src/plugin/conformance.js';
import { PluginHost, RequestLog, runUnits, type PluginSession, type UnitOutcome } from '../src/plugin/host.js';
import { PluginCgroup, checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { bwrapForUse } from '../src/plugin/bwrap-install.js';
import type { FactsOperation } from '../src/plugin-sdk.js';
import { SandboxSignalError, sandboxSetupProblem, signalProcessGroup } from '../src/plugin/sandbox.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));

/** The cgroup the case's sandbox runs under: the run's own, or one this file makes on a root machine. */
let parent = '';

/** The folders a case made, removed when the file is done. */
const roots: string[] = [];

/** One scratch folder the case made. */
function scratch(name = 'madarch-plugin-host-'): string {
  const root = mkdtempSync(join(tmpdir(), name));
  roots.push(root);
  return root;
}

/** The limits every case runs under: short deadlines, calm enough for a loaded machine (bwrap + Bun 1.4.5 use up to 13 tasks over ~1 s). */
const LIMITS = { handshakeMs: 3_000, unitMs: 8_000, heartbeatMs: 600, maxMessageBytes: 32_768, memoryBytes: 128 * 1_048_576, pids: 32, stopGraceMs: 600 };
/** Strict pids ceiling reserved for the fork-overflow check so normal cases do not hit it on Bun 1.4.5. */
const STRICT_PID_LIMIT = 12;

/** The probe fixture's closure, read once. */
const probeFolder = join(FIXTURES, 'plugin-probe');
const probeClosure = closureOf(probeFolder);

test.each([
  { scenario: 'the reaped leader leaves no group', reaps: true, retryError: 'ESRCH', cleanupFails: false },
  { scenario: 'group signaling is still denied after reap', reaps: true, retryError: 'EPERM', cleanupFails: true },
  { scenario: 'stdio closes without a confirmed reap', reaps: false, retryError: undefined, cleanupFails: true },
  { scenario: 'the reaped leader leaves a live group', reaps: true, retryError: undefined, cleanupFails: false },
])('a Darwin introduction preserves failure details when $scenario', async ({ reaps, retryError, cleanupFails }) => {
  const pid = 4717;
  const events: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const close = () => {
    events.push('stderr');
    child.stderr.end('fixture startup failure\n');
    events.push('close');
    child.emit('close', null, reaps ? 'SIGABRT' : null);
  };
  child.stdout.on('end', () => {
    events.push('EOF');
    setImmediate(() => {
      if (reaps) {
        events.push('exit');
        child.emit('exit', null, 'SIGABRT');
      }
      // Give the cleanup continuation a turn before draining stdio.
      setImmediate(close);
    });
  });
  const spawn = spyOn(childProcess, 'spawn').mockImplementation(((...args: Parameters<typeof childProcess.spawn>) => {
    const [command, , options] = args;
    expect(command).toBe('/bin/sh');
    expect(options).toMatchObject({ detached: true });
    setImmediate(() => child.stdout.end());
    return child as unknown as childProcess.ChildProcess;
  }) as typeof childProcess.spawn);
  let attempts = 0;
  const kill = spyOn(process, 'kill').mockImplementation((target, signal) => {
    expect(target).toBe(-pid);
    events.push(String(signal));
    const errno = ++attempts === 1 ? 'EPERM' : retryError;
    if (errno !== undefined) throw Object.assign(new Error(errno), { code: errno });
    return true;
  });
  try {
    const report = await checkConformance({ pluginFolder: probeFolder, workRoot: scratch(), platform: 'darwin-arm64' });
    expect(report.ok).toBe(false);
    const failure = report.lines[0]?.text;
    expect(failure).toStartWith('introduction: plugin-exited:');
    if (reaps) expect(failure).toContain('Plugin exit: SIGABRT');
    expect(failure).toContain('fixture startup failure');
    const cleanupError = 'Plugin cleanup failed: src/plugin/sandbox.ts:1: process.kill(-4717, SIGKILL) failed with EPERM';
    if (cleanupFails) expect(failure).toContain(cleanupError);
    else expect(failure).not.toContain('Plugin cleanup failed');
    expect(events).toEqual(reaps
      ? ['EOF', 'SIGKILL', 'exit', 'SIGKILL', 'stderr', 'close']
      : ['EOF', 'SIGKILL', 'stderr', 'close']);
  } finally {
    kill.mockRestore();
    spawn.mockRestore();
  }
});

test('a process group probe distinguishes permission failure from a missing group', () => {
  const pid = 4717;
  const kill = spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
  });
  try {
    expect(() => signalProcessGroup(pid, 0)).toThrow(SandboxSignalError);
    kill.mockImplementation(() => { throw Object.assign(new Error('No such process'), { code: 'ESRCH' }); });
    expect(signalProcessGroup(pid, 0)).toBe('empty');
    expect(kill.mock.calls).toEqual([[-pid, 0], [-pid, 0]]);
  } finally {
    kill.mockRestore();
  }
});

/** One open session on a fixture, with the probe's closure trusted as a release would be. */
async function open(folder: string, options: { readonly inspect?: (host: PluginHost) => void; readonly operations?: { apply(unitId: string, key: string, operation: FactsOperation): Promise<number> }; readonly work?: string; readonly releaseHashes?: readonly string[]; readonly trust?: 'production' | 'validation'; readonly limits?: Partial<typeof LIMITS>; readonly cgroupParent?: string; readonly closure?: ReturnType<typeof closureOf>; readonly graph?: false | { ownFacts?(query: import('../src/operations/plugin-stdio.js').PluginGraphOwnFactsRequest): Promise<import('../src/operations/plugin-stdio.js').PluginGraphOwnFactsResult>; files(pattern: string): Promise<readonly { kind: string; key: Record<string, string | number> }[]>; value(kind: string, key: Record<string, string | number>, field: string): Promise<unknown>; removedEnds?(query: import('../src/operations/plugin-stdio.js').PluginGraphPageRequest): Promise<{ edges: readonly import('../src/operations/plugin-stdio.js').PluginGraphRemovedEnd[]; next?: string }>; unevidenced?(query: import('../src/operations/plugin-stdio.js').PluginGraphPageRequest): Promise<{ assertions: readonly import('../src/operations/plugin-stdio.js').PluginGraphUnevidencedAssertion[]; next?: string }> }; readonly requests?: RequestLog } = {}): Promise<PluginSession> {
  const work = options.work ?? scratch();
  const host = new PluginHost({
    pluginFolder: folder,
    ...(options.closure === undefined ? {} : { closure: options.closure }),
    repository: probeFolder,
    workRoot: work,
    trust: options.trust ?? 'production',
    releaseHashes: options.releaseHashes ?? [closureOf(folder).hash],
    limits: { ...LIMITS, ...(options.limits ?? {}) },
    cgroupParent: options.cgroupParent ?? parent,
    ...(options.graph === false ? {} : { graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }), ...options.graph } }),
    ...(options.requests === undefined ? {} : { requests: options.requests }),
    operations: options.operations ?? { async apply() { return 1; } },
  });
  options.inspect?.(host);
  return await host.open();
}

/** One unit of the probe fixture, asking for one behaviour. */
function unit(behavior: string): { unitId: string; kind: string; key: Record<string, string> } {
  return { unitId: behavior, kind: 'probe', key: { id: behavior, behavior } };
}

/** Runs one behaviour and closes the session: the outcome, and the session's numbers read before it closed. */
async function behaviour(behavior: string, limits: Partial<typeof LIMITS> = {}): Promise<{ outcome: UnitOutcome; operations: FactsOperation[]; counters: UnitOutcome extends never ? never : ReturnType<PluginSession['counters']> }> {
  const operations: FactsOperation[] = [];
  const graph = {
    files: async () => [], value: async () => null,
    ownFacts: async () => ({ vertices: [{ kind: 'probe', key: { id: 'gone' }, values: { size: 1 } }], edges: [] }),
  };
  const declaration = JSON.parse(readFileSync(join(probeFolder, 'contract.json'), 'utf8')).outputs;
  const session = await open(probeFolder, { limits, graph, operations: { async apply(unitId, _key, operation) {
    const checked = validateUnitResult(declaration, { unitId, ...operation, end: { state: 'complete' } });
    if (!checked.ok) throw new ContractRefusal(checked.refusal.code, checked.refusal.message);
    operations.push(operation);
    return 1;
  } } });
  try {
    const outcome = await session.runUnit(unit(behavior));
    return { outcome, operations, counters: session.counters() };
  } finally {
    await session.close();
  }
}

/** The partial cause a behaviour answers with, or a failure naming what came instead. */
function partialCause(outcome: UnitOutcome): string {
  expect(outcome.state).toBe('extracted');
  if (outcome.state !== 'extracted') throw new Error('unreachable');
  expect(outcome.result.end.state).toBe('partial');
  return outcome.result.end.state === 'partial' ? outcome.result.end.cause : '';
}

/**
 * Whether this machine can confine a plugin at all, decided before any case is
 * registered: a case that has nothing to confine against is skipped with the
 * reason printed, never run and never passed.
 */
const skipReason: string | undefined = await (async (): Promise<string | undefined> => {
  // The delegation the sandbox needs. A machine that already delegates one to madarch names it in
  // MADARCH_PLUGIN_CGROUP; on a root machine this file makes the slice a systemd Delegate=yes gives.
  const named = process.env['MADARCH_PLUGIN_CGROUP']?.trim();
  if (named !== undefined && named !== '') parent = named;
  else {
    const made = '/sys/fs/cgroup/system.slice/madarch.slice';
    try {
      mkdirSync(made, { recursive: true });
      writeFileSync(join(made, 'cgroup.subtree_control'), '+cpu +memory +pids');
      parent = made;
    } catch (error) {
      parent = cgroupParent();
      return `no cgroup is delegated to madarch (${(error as Error).message}) and MADARCH_PLUGIN_CGROUP names none: the sandbox runs no plugin without one — see docs/system/plugin-sandbox.md`;
    }
  }
  const delegation = checkCgroupDelegation(parent);
  if (delegation !== undefined) return delegation.message;
  const problem = await sandboxSetupProblem({ cgroupParent: parent });
  if (problem !== undefined) return problem.message;
  try {
    await bwrapForUse();
  } catch (error) {
    return `bubblewrap could not be installed: ${(error as Error).message}`;
  }
  return undefined;
})();

if (skipReason !== undefined) {
  // A machine that was told the sandbox cases must run here fails on the spot: a suite that skipped them would report
  // a green it never earned. CI sets the flag in the step that delegates the cgroup (docs/system/plugin-sandbox.md).
  if (process.env['MADARCH_SANDBOX_REQUIRED'] === '1') {
    throw new Error(`the plugin sandbox cases are required here (MADARCH_SANDBOX_REQUIRED=1), and this machine cannot run them: ${skipReason}`);
  }
  console.log(`plugin host cases skipped: ${skipReason}`);
}

/** One case, skipped with the machine's reason when the sandbox cannot run here. */
const hostTest = test.skipIf(skipReason !== undefined);
/**
 * The one case only an x86_64 machine can hold: the x32 ABI. It is skipped elsewhere whatever
 * MADARCH_SANDBOX_REQUIRED says, because no other kernel has that ABI to refuse.
 */
const x64HostTest = test.skipIf(skipReason !== undefined || process.arch !== 'x64');
if (process.arch !== 'x64') console.log(`the x32 case is skipped: ${process.arch} has no x32 ABI to refuse`);

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('the handshake', () => {
  test.each([
    { name: 'an uncaught startup error', source: `throw new Error('schema could not start');`, expected: 'schema could not start' },
    { name: 'stderr written just before exit', source: String.raw`import { writeSync } from 'node:fs'; writeSync(2, 'startup failed at schema.sql:7\n'); process.exit(1);`, expected: 'startup failed at schema.sql:7' },
    { name: 'an empty stderr', source: 'process.exit(1);', expected: '(empty)' },
    { name: 'a bounded stderr tail', source: String.raw`import { writeSync } from 'node:fs'; writeSync(2, 'discarded-prefix' + 'x'.repeat(80 * 1024) + '\nlast startup error\n'); process.exit(1);`, expected: 'last startup error' },
  ])('startup reports $name before the introduction', async ({ name, source, expected }) => {
    const folder = scratch('madarch-plugin-startup-');
    cpSync(probeFolder, folder, { recursive: true });
    writeFileSync(join(folder, 'main.ts'), source);
    const work = scratch();
    let refusal: unknown;
    try {
      const session = await new PluginHost({
        pluginFolder: folder, repository: probeFolder, workRoot: work,
        trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      }).open();
      await session.close();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeDefined();
    const cause = refusal as { code: string; message: string };
    expect(cause.code).toBe('plugin-exited');
    const message = cause.message;
    expect(message).toContain('src/plugin/host.ts:');
    expect(message).toContain(join(work, 'plugin', 'stderr.log'));
    expect(message).toContain(expected);
    if (name === 'a bounded stderr tail') {
      expect(message).toContain('truncated to the log tail');
      expect(message).not.toContain('discarded-prefix');
      expect(readFileSync(join(work, 'plugin', 'stderr.log')).length).toBe(64 * 1024);
    }
  }, 30_000);

  hostTest('a plugin that never introduces itself fails the handshake deadline', async () => {
    let refusal: unknown;
    try {
      await open(join(FIXTURES, 'plugin-silent'), { limits: { handshakeMs: 700 } });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeDefined();
    const cause = refusal as { code?: string; message?: string };
    expect(cause.code).toBe('handshake-timeout');
    expect(cause.message).toContain('700 ms');
    expect(cause.message).toContain('src/plugin/host.ts');
  }, 30_000);

  hostTest('a plugin that introduces itself within the deadline is taken', async () => {
    const session = await open(probeFolder);
    try {
      expect(session.declared.name).toBe('plugin-probe');
      expect(session.declared.protocol).toBe('madarch.plugins/4');
      expect(session.declared.outputs.vertices.map((kind) => kind.kind)).toEqual(['probe']);
      expect(session.closureHash).toBe(probeClosure.hash);
    } finally {
      await session.close();
    }
  }, 30_000);
});

describe('the bounds of one message and one unit', () => {
  hostTest('operation traces record field names and outcome without graph values', async () => {
    const trace = openTrace({ store: scratch(), runId: 'operation-fields' });
    let answer: Awaited<ReturnType<typeof behaviour>>;
    try { answer = await runInTrace(trace, async () => await behaviour('normal')); } finally { closeTrace(trace); }
    expect(answer.outcome.state).toBe('extracted');
    const operationSpan = readTraceSpans(trace.file).find(span => span.name === 'plugin.operation.apply')!;
    expect(operationSpan.attributes['madarch.unit']).toBe('normal');
    expect(operationSpan.attributes['madarch.operation.vertex_fields']).toBe(JSON.stringify([{ kind: 'probe', fields: ['language', 'size'] }]));
    expect(operationSpan.attributes['madarch.operation.outcome']).toBe('answered');
  }, 60_000);


  hostTest('a plugin that floods its output fails the unit on one message', async () => {
    const { outcome } = await behaviour('flood');
    expect(outcome.state).toBe('not-extracted');
    if (outcome.state !== 'not-extracted') return;
    expect(outcome.cause.code).toBe('message-too-large');
    expect(outcome.cause.message).toContain(String(LIMITS.maxMessageBytes));
  }, 60_000);

  hostTest('the same fixture answers a normal unit, held to its declaration', async () => {
    const { outcome, operations } = await behaviour('normal');
    expect(outcome.state).toBe('extracted');
    if (outcome.state !== 'extracted') return;
    expect(operations).toHaveLength(2);
    expect(outcome.result).not.toHaveProperty('vertices');
    expect(outcome.result).not.toHaveProperty('edges');
    const operation = operations[0]!;
    expect(operation.vertices!.map((vertex) => vertex.kind)).toEqual(['probe']);
    expect(operation.vertices![0]?.values).toEqual({ size: 12, language: 'typescript' });
    expect(operation.vertices![0]?.evidence?.path).toBe('probe/normal.ts');
    expect(operation.edges!.map((edge) => edge.kind)).toEqual(['probe-link']);
    expect(operations.flatMap(batch => batch.removals ?? []).map(removal => removal.key['id'])).toEqual(['gone']);
    expect(outcome.result.end).toEqual({ state: 'complete' });
  }, 60_000);
});

describe('the heartbeat', () => {
  hostTest('a plugin that stops sending heartbeats fails the unit', async () => {
    const { outcome } = await behaviour('no-heartbeat');
    expect(outcome.state).toBe('not-extracted');
    if (outcome.state !== 'not-extracted') return;
    expect(outcome.cause.code).toBe('heartbeat-missed');
    expect(outcome.cause.message).toContain(String(LIMITS.heartbeatMs));
  }, 60_000);

  hostTest('a unit waiting for an unanswered facts.apply is not failed for silence', async () => {
    const session = await open(probeFolder, {
      limits: { heartbeatMs: 300 },
      operations: { async apply() { await Bun.sleep(750); return 1; } },
    });
    try {
      const outcome = await session.runUnit(unit('operation-wait'));
      expect(outcome.state).toBe('extracted');
      if (outcome.state !== 'extracted') return;
      expect(outcome.result.end).toEqual({ state: 'complete' });
    } finally {
      await session.close();
    }
  }, 30_000);

  hostTest('the silence clock starts again when the host answers facts.apply', async () => {
    const session = await open(probeFolder, {
      limits: { heartbeatMs: 500 },
      operations: { async apply() { await Bun.sleep(1_200); return 1; } },
    });
    try {
      const outcome = await session.runUnit({ unitId: 'operation-then-silence', kind: 'probe', key: { id: 'operation-then-silence', behavior: 'operation-then-silence', silenceMs: 300 } });
      expect(outcome.state).toBe('extracted');
      if (outcome.state !== 'extracted') return;
      expect(outcome.result.end).toEqual({ state: 'complete' });
    } finally {
      await session.close();
    }
  }, 30_000);

  hostTest('silence longer than the bound after an answered facts.apply still fails the unit', async () => {
    const session = await open(probeFolder, {
      limits: { heartbeatMs: 300 },
      operations: { async apply() { await Bun.sleep(750); return 1; } },
    });
    try {
      const outcome = await session.runUnit({ unitId: 'operation-then-silence', kind: 'probe', key: { id: 'operation-then-silence', behavior: 'operation-then-silence', silenceMs: 900 } });
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state !== 'not-extracted') return;
      expect(outcome.cause.code).toBe('heartbeat-missed');
    } finally {
      await session.close();
    }
  }, 30_000);

  hostTest('cancel settles a unit waiting for facts.apply and clears its pending count', async () => {
    let entered!: () => void;
    let release!: (value: number) => void;
    const applying = new Promise<void>((resolve) => { entered = resolve; });
    const response = new Promise<number>((resolve) => { release = resolve; });
    let host!: PluginHost;
    const session = await open(probeFolder, {
      inspect: (opened) => { host = opened; },
      limits: { heartbeatMs: 5_000, unitMs: 10_000 },
      operations: { async apply() { entered(); return await response; } },
    });
    try {
      const running = session.runUnit(unit('operation-hang'));
      await applying;
      const held = host['inFlight'].get('operation-hang')!;
      expect(held.pendingOperations).toBe(1);
      await session.cancel();
      const outcome = await running;
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state === 'not-extracted') expect(outcome.cause.code).toBe('session-cancelled');
      expect(held.pendingOperations).toBe(0);
      expect(host['inFlight'].size).toBe(0);
      release(1);
      await response;
      // Let the host's operation response and its finally callback finish.
      await Bun.sleep(0);
      expect(held.pendingOperations).toBe(0);
      expect(host['inFlight'].size).toBe(0);
      expect(await running).toBe(outcome);
      await session.close();
      expect(await running).toBe(outcome);
    } finally {
      release(1);
      await session.close();
    }
  }, 30_000);

  hostTest('cancel settles and kills the tree when writing stderr.log fails during facts.apply', async () => {
    let entered!: () => void;
    const applying = new Promise<void>((resolve) => { entered = resolve; });
    const session = await open(probeFolder, {
      limits: { heartbeatMs: 5_000, unitMs: 10_000 },
      operations: { async apply() { entered(); return await new Promise(() => undefined); } },
    });
    let logFile: string | undefined;
    try {
      const running = session.runUnit({ ...unit('operation-hang'), key: { behavior: 'operation-hang', stderr: 'cancel diagnostic' } });
      await applying;
      for (let attempt = 0; attempt < 100 && session.stderr().totalBytes === 0; attempt += 1) await Bun.sleep(10);
      const stderr = session.stderr();
      expect(stderr.totalBytes).toBeGreaterThan(0);
      logFile = stderr.file;
      rmSync(logFile);
      symlinkSync('/dev/full', logFile);
      expect(() => session.stderr()).toThrow('ENOSPC');
      await session.cancel();
      const outcome = await running;
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state === 'not-extracted') expect(outcome.cause.code).toBe('session-cancelled');
      for (let attempt = 0; attempt < 200 && session.counters().pidsCurrent !== 0; attempt += 1) await Bun.sleep(10);
      expect(session.counters().pidsCurrent).toBe(0);
    } finally {
      if (logFile !== undefined) rmSync(logFile, { force: true });
      await session.close();
    }
  }, 30_000);

  hostTest('the unit deadline still bounds a unit waiting for facts.apply', async () => {
    const session = await open(probeFolder, {
      limits: { heartbeatMs: 300, unitMs: 700 },
      operations: { async apply() { await new Promise(() => undefined); return 1; } },
    });
    try {
      const outcome = await session.runUnit(unit('operation-hang'));
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state !== 'not-extracted') return;
      expect(outcome.cause.code).toBe('unit-timeout');
      expect(outcome.durationMs).toBeGreaterThanOrEqual(600);
    } finally {
      await session.close();
    }
  }, 30_000);

  hostTest('a plugin paused longer than the heartbeat deadline does not time out', async () => {
    const session = await open(probeFolder);
    try {
      const running = session.runUnit(unit('no-heartbeat'));
      await Bun.sleep(100);
      await session.pause();
      await Bun.sleep(LIMITS.heartbeatMs * 3);
      await session.resume();
      const outcome = await running;
      expect(outcome.state).toBe('extracted');
      if (outcome.state !== 'extracted') return;
      expect(outcome.result.end).toEqual({ state: 'complete' });
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('stop and cancel', () => {
  /** Builds a minimal validation plugin fixture with custom main.ts source. */
  function customPlugin(source: string): string {
    const folder = scratch('madarch-plugin-stop-');
    cpSync(probeFolder, folder, { recursive: true });
    writeFileSync(join(folder, 'main.ts'), source);
    return folder;
  }

  const probeContract = JSON.parse(readFileSync(join(probeFolder, 'contract.json'), 'utf8')) as {
    rights: Record<string, unknown>;
    outputs: Record<string, unknown>;
  };

  function introduceLine(): string {
    return JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'introduce',
      params: {
        name: 'plugin-probe',
        version: '1.0.0',
        protocol: 'madarch.plugins/4',
        rights: probeContract.rights,
        outputs: probeContract.outputs,
      },
    });
  }

  test('graceful stop exits cleanly without plugin-exited logs or redundant kills on an empty tree', async () => {
    const work = scratch();
    const trace = openTrace({ store: work, runId: 'graceful-stop' });
    const host = new PluginHost({
      pluginFolder: probeFolder,
      repository: probeFolder,
      workRoot: join(work, 'session'),
      trust: 'validation',
      env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_500 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const cleanupCalls: { force: boolean | undefined; result: 'empty' | 'killed' }[] = [];
    let stopping: Awaited<ReturnType<PluginSession['stop']>> | undefined;
    try {
      await runInTrace(trace, async () => {
        const session = await host.open();
        const sb = host['sandbox']!;
        const origCleanup = sb.cleanup.bind(sb);
        sb.cleanup = (opts) => {
          const result = origCleanup(opts);
          cleanupCalls.push({ force: opts?.force, result });
          return result;
        };
        try {
          stopping = await session.stop();
        } finally {
          await session.close();
        }
      });
    } finally {
      closeTrace(trace);
    }
    expect(stopping?.state).toBe('exited');
    expect(cleanupCalls).toEqual([{ force: false, result: 'empty' }]);
    const logText = readFileSync(trace.logFile, 'utf8');
    expect(logText).not.toContain('plugin-exited');
    expect(logText).not.toContain('the plugin session failed');
  }, 30_000);

  test('unexpected EOF outside stop fails with plugin-exited and settles in-flight units', async () => {
    const folder = customPlugin(`
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      process.stdout.write(${JSON.stringify(introduceLine())} + '\\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'unit') process.exit(0);
      });
    `);
    const host = new PluginHost({
      pluginFolder: folder, repository: folder, workRoot: scratch(),
      trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_000 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const session = await host.open();
    try {
      const outcome = await session.runUnit(unit('normal'));
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state === 'not-extracted') expect(outcome.cause.code).toBe('plugin-exited');
      const stopping = await session.stop();
      expect(stopping.state).toBe('cancelled');
    } finally {
      await session.close();
    }
  }, 30_000);

  test('non-zero exit during stop is not treated as success in stop() or conformance', async () => {
    const folder = customPlugin(`
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      process.stdout.write(${JSON.stringify(introduceLine())} + '\\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'unit') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { unitId: msg.params.unit.unitId, end: { state: 'complete' } } }) + '\\n');
        } else if (msg.method === 'pause') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { paused: true } }) + '\\n');
        } else if (msg.method === 'resume') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { paused: false } }) + '\\n');
        } else if (msg.method === 'stop') {
          process.exit(7);
        }
      });
    `);
    const host = new PluginHost({
      pluginFolder: folder, repository: folder, workRoot: scratch(),
      trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_000 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const session = await host.open();
    try {
      const stopping = await session.stop();
      expect(stopping.state).toBe('cancelled');
      expect(stopping.cause?.code).toBe('plugin-exited');
    } finally {
      await session.close();
    }

    const report = await checkConformance({
      pluginFolder: folder,
      workRoot: scratch(),
      env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { heartbeatMs: 200, stopGraceMs: 1_000 },
    });
    expect(report.ok).toBe(false);
    const stopLine = report.lines.find((line) => line.text.startsWith('stop:'));
    expect(stopLine?.ok).toBe(false);
  }, 30_000);

  test('graceful stop keeps reading final unit results before exiting', async () => {
    const folder = customPlugin(`
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      process.stdout.write(${JSON.stringify(introduceLine())} + '\\n');
      let pendingUnitId = null;
      let pendingReqId = null;
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'unit') {
          pendingReqId = msg.id;
          pendingUnitId = msg.params.unit.unitId;
        } else if (msg.method === 'stop') {
          if (pendingReqId !== null) {
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pendingReqId, result: { unitId: pendingUnitId, end: { state: 'complete' } } }) + '\\n');
          }
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopping: true, units: 0 } }) + '\\n');
          process.exit(0);
        }
      });
    `);
    const host = new PluginHost({
      pluginFolder: folder, repository: folder, workRoot: scratch(),
      trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_500 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const session = await host.open();
    try {
      const running = session.runUnit(unit('normal'));
      await Bun.sleep(50);
      const [outcome, stopping] = await Promise.all([running, session.stop()]);
      expect(outcome.state).toBe('extracted');
      expect(stopping.state).toBe('exited');
    } finally {
      await session.close();
    }
  }, 30_000);

  test('surviving process-group child with closed stdio is killed after leader exits on stop', async () => {
    if (process.platform === 'win32') return;
    const pidFile = join(scratch(), 'child.pid');
    const folder = customPlugin(`
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      process.stdout.write(${JSON.stringify(introduceLine())} + '\\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'stop') {
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
          child.unref();
          writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
          process.exit(0);
        }
      });
    `);
    const host = new PluginHost({
      pluginFolder: folder, repository: folder, workRoot: scratch(),
      trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_500 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const session = await host.open();
    try {
      const stopping = await session.stop();
      expect(stopping.state).toBe('exited');
      const childPid = Number(readFileSync(pidFile, 'utf8').trim());
      expect(childPid).toBeGreaterThan(0);
      let alive = true;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
          process.kill(childPid, 0);
          await Bun.sleep(20);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
            alive = false;
            break;
          }
          throw error;
        }
      }
      expect(alive).toBe(false);
    } finally {
      await session.close();
    }
  }, 30_000);

  test('signal cleanup failure does not throw in stream callback and surfaces operation, signal and errno to caller', async () => {
    const folder = customPlugin(`
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      process.stdout.write(${JSON.stringify(introduceLine())} + '\\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'unit') process.exit(0);
      });
    `);
    const host = new PluginHost({
      pluginFolder: folder, repository: folder, workRoot: scratch(),
      trust: 'validation', env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' },
      limits: { stopGraceMs: 1_000 },
      graph: { files: async () => [], value: async () => null, ownFacts: async () => ({ vertices: [], edges: [] }) },
      operations: { async apply() { return 1; } },
    });
    const session = await host.open();
    const sb = host['sandbox']!;
    const origCleanup = sb.cleanup.bind(sb);
    let injected = false;
    sb.cleanup = () => {
      if (!injected) {
        injected = true;
        throw new SandboxSignalError({ operation: 'process.kill', target: -sb.pid, signal: 'SIGKILL', errno: 'EPERM' }, new Error('Operation not permitted'));
      }
      return origCleanup({ force: true });
    };
    const outcome = await session.runUnit(unit('normal'));
    expect(outcome.state).toBe('not-extracted');
    let caught: unknown;
    try {
      await session.close();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SandboxSignalError);
    const signalError = caught as SandboxSignalError;
    expect(signalError.operation).toBe('process.kill');
    expect(signalError.signal).toBe('SIGKILL');
    expect(signalError.errno).toBe('EPERM');
    // Ensure the real process group is cleaned up in case anything remained.
    origCleanup({ force: true });
  }, 30_000);

  hostTest('a plugin that ignores stop is cancelled after the grace period and fails conformance stop', async () => {
    const session = await open(join(FIXTURES, 'plugin-deaf'), { limits: { stopGraceMs: 400 } });
    try {
      const stopping = await session.stop();
      expect(stopping.state).toBe('cancelled');
      expect(stopping.cause?.code).toBe('stop-ignored');
    } finally {
      await session.close();
    }
    const report = await checkConformance({
      pluginFolder: join(FIXTURES, 'plugin-deaf'),
      workRoot: scratch(),
      cgroupParent: parent,
      limits: { heartbeatMs: 200, stopGraceMs: 300 },
    });
    expect(report.ok).toBe(false);
    const stopLine = report.lines.find((line) => line.text.startsWith('stop:'));
    expect(stopLine?.ok).toBe(false);
  }, 30_000);

  hostTest('a plugin that answers stop exits within the grace period without error logs', async () => {
    const work = scratch();
    const trace = openTrace({ store: work, runId: 'confined-stop' });
    let stopping: Awaited<ReturnType<PluginSession['stop']>> | undefined;
    try {
      await runInTrace(trace, async () => {
        const session = await open(probeFolder, { work: join(work, 'session') });
        try {
          stopping = await session.stop();
        } finally {
          await session.close();
        }
      });
    } finally {
      closeTrace(trace);
    }
    expect(stopping?.state).toBe('exited');
    const logText = readFileSync(trace.logFile, 'utf8');
    expect(logText).not.toContain('plugin-exited');
    expect(logText).not.toContain('the plugin session failed');
  }, 30_000);

  hostTest('confined graceful stop kills a detached setsid child that survives leader exit with closed stdio', async () => {
    const session = await open(probeFolder);
    try {
      const outcome = await session.runUnit(unit('setsid'));
      expect(partialCause(outcome)).toContain('setsid: child');
      expect(session.counters().pidsCurrent).toBeGreaterThan(1);
      const stopping = await session.stop();
      expect(stopping.state).toBe('exited');
      for (let attempt = 0; attempt < 100 && session.counters().pidsCurrent !== 0; attempt += 1) await Bun.sleep(20);
      expect(session.counters().pidsCurrent).toBe(0);
    } finally {
      await session.close();
    }
  }, 60_000);

  hostTest('confined graceful stop kills a live survivor and surfaces failure when reading pids.current fails with EIO', async () => {
    let host!: PluginHost;
    const session = await open(probeFolder, { inspect: (opened) => { host = opened; } });
    const cgroupFolder = host['sandbox']!.cgroupFolder!;
    expect(cgroupFolder).toBeTruthy();
    const readRealPids = (): number => {
      try {
        return Number(readFileSync(join(cgroupFolder, 'pids.current'), 'utf8').trim());
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw error;
      }
    };
    const proto = PluginCgroup.prototype as unknown as { read(file: string): string };
    const origRead = proto.read;
    let readSpy: ReturnType<typeof spyOn> | undefined;
    // Place a real process into the plugin's cgroup that outlives the bwrap PID namespace leader.
    const survivor = Bun.spawn(['/bin/sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
    try {
      writeFileSync(join(cgroupFolder, 'cgroup.procs'), String(survivor.pid));
      expect(readRealPids()).toBeGreaterThan(1);

      readSpy = spyOn(proto, 'read').mockImplementation(function (this: PluginCgroup, file: string): string {
        if (file === 'pids.current') {
          throw Object.assign(new Error('Input/output error'), { code: 'EIO' });
        }
        return origRead.call(this, file);
      });

      let stopError: unknown;
      try {
        await session.stop();
      } catch (error) {
        stopError = error;
      }
      readSpy.mockRestore();
      readSpy = undefined;

      // The live survivor in the cgroup must have been killed despite the EIO read error.
      const survivorExit = await Promise.race([
        survivor.exited.then(() => 'exited' as const),
        Bun.sleep(1_000).then(() => 'alive' as const),
      ]);
      expect(survivorExit).toBe('exited');
      for (let attempt = 0; attempt < 100 && readRealPids() !== 0; attempt += 1) await Bun.sleep(20);
      expect(readRealPids()).toBe(0);

      // The read failure must surface to the caller, never masquerading as clean success.
      expect(stopError).toBeInstanceOf(SandboxSignalError);
      const signalError = stopError as SandboxSignalError;
      expect(signalError.errno).toBe('EIO');
      expect(signalError.operation).toBe('cgroup.pidsCurrent');
    } finally {
      readSpy?.mockRestore();
      try { survivor.kill('SIGKILL'); } catch { /* already dead */ }
      try { writeFileSync(join(cgroupFolder, 'cgroup.kill'), '1'); } catch { /* already empty/removed */ }
      try { await session.close(); } catch { /* close may rethrow recorded cleanup failure */ }
    }

    // Conformance must never report ok:true when pids.current read fails during stop.
    const conformanceSpy = spyOn(proto, 'read').mockImplementation(function (this: PluginCgroup, file: string): string {
      if (file === 'pids.current') {
        throw Object.assign(new Error('Input/output error'), { code: 'EIO' });
      }
      return origRead.call(this, file);
    });
    try {
      const report = await checkConformance({
        pluginFolder: probeFolder,
        workRoot: scratch(),
        cgroupParent: parent,
        units: [unit('normal')],
        limits: { heartbeatMs: 200, stopGraceMs: 600 },
      });
      expect(report.ok).toBe(false);
    } finally {
      conformanceSpy.mockRestore();
    }
  }, 60_000);

  hostTest('cgroup.kill and cleanup refuse unchecked EBUSY and ENOENT when processes remain alive', async () => {
    const proto = PluginCgroup.prototype as unknown as { write(file: string, value: string): void; read(file: string): string };
    const origWrite = proto.write;
    for (const injectedErrno of ['EBUSY', 'ENOENT'] as const) {
      let host!: PluginHost;
      const session = await open(probeFolder, { inspect: (opened) => { host = opened; } });
      const cgroupFolder = host['sandbox']!.cgroupFolder!;
      let writeSpy: ReturnType<typeof spyOn> | undefined;
      const survivor = Bun.spawn(['/bin/sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
      try {
        writeFileSync(join(cgroupFolder, 'cgroup.procs'), String(survivor.pid));
        writeSpy = spyOn(proto, 'write').mockImplementation(function (this: PluginCgroup, file: string, value: string): void {
          if (file === 'cgroup.kill') {
            throw Object.assign(new Error(`injected ${injectedErrno}`), { code: injectedErrno });
          }
          return origWrite.call(this, file, value);
        });
        let stopError: unknown;
        try {
          await session.stop();
        } catch (error) {
          stopError = error;
        }
        expect(stopError).toBeInstanceOf(SandboxSignalError);
        const signalError = stopError as SandboxSignalError;
        expect(signalError.operation).toBe('cgroup.kill');
        expect(signalError.signal).toBe('SIGKILL');
        expect(signalError.errno).toBe(injectedErrno);
      } finally {
        writeSpy?.mockRestore();
        try { survivor.kill('SIGKILL'); } catch { /* already dead */ }
        try { writeFileSync(join(cgroupFolder, 'cgroup.kill'), '1'); } catch { /* already empty/removed */ }
        try { await session.close(); } catch { /* close may rethrow recorded cleanup failure */ }
      }
    }
  }, 60_000);
});

describe('the cgroup bounds the whole tree', () => {
  hostTest('a plugin that forks past the pids bound is recorded with the hits the kernel counted', async () => {
    const { outcome, counters } = await behaviour('pid-limit', { pids: STRICT_PID_LIMIT });
    expect(outcome.state).toBe('not-extracted');
    expect(counters.pidsMaxHits).toBeGreaterThan(0);
  }, 60_000);

  hostTest('a normal unit forks nothing past the pids bound', async () => {
    const { outcome, counters } = await behaviour('normal');
    expect(outcome.state).toBe('extracted');
    expect(counters.pidsMaxHits).toBe(0);
  }, 60_000);

  hostTest('a plugin that exceeds its memory is killed by the kernel, and the kill is recorded', async () => {
    const { outcome, counters } = await behaviour('memory');
    expect(outcome.state).toBe('not-extracted');
    expect(counters.oomKills).toBeGreaterThan(0);
    expect(counters.memoryPeakBytes).toBeGreaterThan(0);
  }, 60_000);

  hostTest('a normal unit stays inside its memory bound', async () => {
    const { outcome, counters } = await behaviour('normal');
    expect(outcome.state).toBe('extracted');
    expect(counters.oomKills).toBe(0);
    expect(counters.memoryPeakBytes).toBeLessThan(LIMITS.memoryBytes);
  }, 60_000);

  hostTest('a detached child that leaves the session is killed with the cgroup', async () => {
    const session = await open(probeFolder);
    try {
      const outcome = await session.runUnit(unit('setsid'));
      expect(partialCause(outcome)).toContain('setsid: child');
      expect(session.counters().pidsCurrent).toBeGreaterThan(1);
      await session.cancel();
      await Bun.sleep(300);
      expect(session.counters().pidsCurrent).toBe(0);
    } finally {
      await session.close();
    }
  }, 60_000);

  hostTest('a normal unit leaves no process behind it', async () => {
    const { outcome, counters } = await behaviour('normal');
    expect(outcome.state).toBe('extracted');
    expect(counters.pidsCurrent).toBeLessThan(12);
  }, 60_000);
});

describe('the sandbox refuses a way out', () => {
  hostTest('a plugin that opens a socket is refused by the seccomp filter', async () => {
    expect(partialCause((await behaviour('socket')).outcome)).toContain('refused (EPERM)');
  }, 60_000);

  hostTest('a network-isolated plugin reads a Git blob and submits facts through the operation registry', async () => {
    const folder = scratch();
    const repository = scratch();
    const source = 'create table ledger (id integer);';
    const git = (args: string[], stdin?: string) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: repository, stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin) });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString();
    };
    git(['init', '--quiet']);
    const blob = git(['hash-object', '-w', '--stdin'], source).trim();
    cpSync(join(probeFolder, 'plugin.json'), join(folder, 'plugin.json'));
    cpSync(join(probeFolder, 'contract.json'), join(folder, 'contract.json'));
    const contract = JSON.parse(readFileSync(join(folder, 'contract.json'), 'utf8'));
    writeFileSync(join(folder, 'main.ts'), `
import { createInterface } from 'node:readline';
const io = createInterface({ input: process.stdin });
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const pending = new Map();
let sequence = 0;
const call = (method, unitId, input) => new Promise(resolve => {
  const id = 'plugin-' + ++sequence;
  pending.set(id, resolve);
  send({ id, method, params: { unitId, input } });
});
io.on('line', async line => {
  const frame = JSON.parse(line);
  if (!frame.method) {
    pending.get(frame.id)?.(frame);
    pending.delete(frame.id);
    return;
  }
  if (frame.method === 'stop') { send({ id: frame.id, result: {} }); io.close(); return; }
  const unitId = frame.params.unit.unitId;
  const facts = { key: 'batch', operation: { vertices: [{ kind: 'probe', key: { id: 'one' } }] } };
  const discovery = await call('operations.list', unitId, {});
  if (frame.method === 'planOutput') {
    const refused = await call('facts.apply', unitId, facts);
    if (refused.error?.data.error.code !== 'OPERATION_UNAVAILABLE'
      || discovery.result.data.some(entry => entry.id === 'facts.apply')) throw new Error('Planning gained write authority');
    send({ id: frame.id, result: { unitId, partitions: [] } });
    return;
  }
  let socketRefused = false;
  try {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('unexpected') });
    server.stop(true);
  } catch { socketRefused = true; }
  const files = await call('graph.files', unitId, { pattern: '*.sql' });
  const value = await call('graph.value', unitId, { kind: 'file', key: { path: 'ledger.sql' }, field: 'blob' });
  const read = await call('file.read', unitId, { repository: 'sample', blob: value.result.value });
  const refused = await call('facts.apply', 'inactive', facts);
  const written = await call('facts.apply', unitId, facts);
  send({ id: frame.id, result: { unitId, end: {
    state: 'partial', cause: JSON.stringify({ socketRefused, discovery, files, value, read, refused, written }),
  } } });
});
send({ id: 'introduce', method: 'introduce', params: {
  protocol: ${JSON.stringify(PROTOCOL_VERSION)}, name: 'plugin-probe', version: '1.0.0',
  planOutput: true, rights: ${JSON.stringify(contract.rights)}, outputs: ${JSON.stringify(contract.outputs)},
} });
`);
    let published = 0;
    const host = new PluginHost({
      pluginFolder: folder, repository, workRoot: scratch(), trust: 'validation', cgroupParent: parent,
      graph: {
        files: async () => [{ kind: 'file', key: { path: 'ledger.sql' } }],
        value: async () => blob,
      },
      readBlob: async request => {
        if (request.repository !== 'sample' || request.blob !== blob) throw new Error('Outside the fixture pin');
        const text = git(['cat-file', 'blob', blob]);
        return { text, lines: 1, bytes: Buffer.byteLength(text), binary: false };
      },
      operations: { apply: async () => ++published },
    });
    const session = await host.open();
    try {
      expect(session.declared.rights?.network).toBe('none');
      expect(await session.planOutput(unit('plan'))).toEqual({ partitions: [] });
      expect(published).toBe(0);
      const evidence = JSON.parse(partialCause(await session.runUnit(unit('extract'))));
      expect(evidence.socketRefused).toBe(true);
      const operation = (id: string) => registry.find(entry => entry.id === id)!;
      expect(operation('operations.list').output.safeParse(evidence.discovery.result).success).toBe(true);
      expect(operation('graph.files').output.parse(evidence.files.result)).toEqual({ files: [{ kind: 'file', key: { path: 'ledger.sql' } }] });
      expect(operation('graph.value').output.parse(evidence.value.result)).toEqual({ value: blob });
      expect(operation('file.read').output.parse(evidence.read.result)).toEqual({ text: source, lines: 1, bytes: source.length, binary: false });
      expect(operation('facts.apply').error.parse(evidence.refused.error.data).error.code).toBe('ATTEMPT_ENDED');
      expect(operation('facts.apply').output.parse(evidence.written.result)).toBe(1);
      expect(published).toBe(1);
    } finally { await session.close(); }
  }, 60_000);

  hostTest('a plugin that writes outside its temporary folder is refused', async () => {
    expect(partialCause((await behaviour('write-outside')).outcome)).toContain('refused (EROFS)');
  }, 60_000);

  hostTest('a plugin that unshares a namespace is refused by the seccomp filter', async () => {
    expect(partialCause((await behaviour('unshare')).outcome)).toContain('unshare: returned -1, errno 1');
  }, 60_000);

  hostTest('a plugin that spawns a child process still works', async () => {
    // Bun hands a child its standard output through a socket pair: the filter allows that pair and refuses addresses.
    expect(partialCause((await behaviour('spawn')).outcome)).toContain('spawn: child-ok');
  }, 60_000);

  x64HostTest('a plugin that calls socket through the x32 ABI is refused on x86_64', async () => {
    expect(partialCause((await behaviour('x32-socket')).outcome)).toContain('x32-socket: returned -1, errno 38');
  }, 60_000);

  hostTest('a plugin that reads outside its snapshot sees nothing', async () => {
    expect(partialCause((await behaviour('read-outside')).outcome)).toContain('refused (ENOENT)');
  }, 60_000);

  hostTest('a normal unit reads its repository and writes its temporary folder', async () => {
    const { outcome } = await behaviour('normal');
    expect(outcome.state).toBe('extracted');
  }, 60_000);

  hostTest('a plugin that declared the filesystem right reads its repository', async () => {
    expect(partialCause((await behaviour('read-repo')).outcome)).toContain('read-repo: allowed');
  }, 60_000);

  hostTest('every request a plugin makes is recorded where the host dispatches it: answered, refused and its cause', async () => {
    const folder = join(FIXTURES, 'plugin-graph');
    // Answered: the host was given a graph, so the read the plugin declared is answered and its size is recorded.
    const answered = new RequestLog();
    const session = await open(folder, { requests: answered, graph: { files: async () => [{ kind: 'probe', key: { id: 'one' } }, { kind: 'probe', key: { id: 'two' } }], value: async () => null } });
    try {
      const outcome = await session.runUnit({ unitId: 'read-graph', kind: 'probe', key: { id: 'x', behavior: 'read-graph' } });
      expect(partialCause(outcome)).toContain('read-graph: 2 files');
    } finally {
      await session.close();
    }
    const kept = answered.finish();
    expect(kept.map((one) => [one.method, one.outcome])).toEqual([['introduce', 'answered'], ['graph.files', 'answered'], ['graph.ownFacts', 'answered']]);
    expect(kept[1]?.size).toBeGreaterThan(0);
    // Refused: a host with no graph answers the same request with a refusal, and the record states its class.
    const refused = new RequestLog();
    const bare = await open(folder, { requests: refused, graph: false });
    try {
      const outcome = await bare.runUnit({ unitId: 'read-graph', kind: 'probe', key: { id: 'x', behavior: 'read-graph' } });
      expect(outcome.state).toBe('not-extracted');
      if (outcome.state === 'not-extracted') expect(outcome.cause.message).toContain('OPERATION_UNAVAILABLE');
    } finally {
      await bare.close();
    }
    expect(refused.finish().filter(one => one.method !== 'graph.ownFacts').map((one) => [one.method, one.outcome, one.cause])).toEqual([['introduce', 'answered', undefined], ['graph.files', 'refused', 'OPERATION_UNAVAILABLE']]);
  }, 60_000);

  hostTest('the consistency reads are answered when the contract declares them', async () => {
    const folder = join(FIXTURES, 'plugin-graph');
    const address = (kind: string, key: Record<string, string>, label: string) => ({ kind, key, label });
    const end = { edge: { kind: 'code.contains' }, from: address('code.directory', { path: 'src' }, 'src'), to: address('code.file', { path: 'a.ts' }, 'a.ts'), removed: ['to' as const] };
    const opinion = { entity: address('code.file', { path: 'a.ts' }, 'a.ts'), field: 'language', producer: 'linguist@9.5.0', assertion: '7' };
    const session = await open(folder, {
      graph: {
        files: async () => [], value: async () => null,
        removedEnds: async () => ({ edges: [end] }), unevidenced: async () => ({ assertions: [opinion] }),
      },
    });
    try {
      const outcome = await session.runUnit({ unitId: 'read-consistency', kind: 'probe', key: { id: 'x', behavior: 'read-consistency' } });
      expect(partialCause(outcome)).toContain('read-consistency: 1 ends, 1 opinions');
    } finally {
      await session.close();
    }
  }, 60_000);

  hostTest('a plugin that declared no filesystem right sees no repository at all', async () => {
    // The same read the probe makes, by a plugin whose introduction declares graph reads and no filesystem right: the
    // host binds no /repo, so the file is not there (decision 0035, item 9).
    const folder = join(FIXTURES, 'plugin-graph');
    const session = await open(folder);
    try {
      const outcome = await session.runUnit({ unitId: 'read-repo', kind: 'probe', key: { id: 'x', behavior: 'read-repo' } });
      expect(partialCause(outcome)).toContain('read-repo: refused (ENOENT)');
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('the debug journal\'s bound', () => {
  test('a request still waiting is abandoned, and a bound stops the record with one marker', () => {
    const log = new RequestLog(2, 1_000);
    const first = log.begin('graph.files');
    log.settle(first, 'answered', 4);
    log.begin('graph.value');
    // The third request passes the count's bound: nothing more is kept, and the entry says where it stopped.
    expect(log.begin('graph.files')).toBeUndefined();
    const kept = log.finish();
    expect(kept.map((one) => [one.method, one.outcome])).toEqual([['graph.files', 'answered'], ['graph.value', 'abandoned'], ['truncated', 'truncated']]);
    expect(kept[2]?.size).toBe(2);
    // A log that is emitted answers the same records on every read, and a slot settled afterwards changes nothing.
    log.settle(first, 'failed', 9);
    expect(log.finish()).toEqual(kept);
  });
});

describe('the closure and its trust', () => {
  hostTest('a closure changed after it was hashed is refused', async () => {
    const folder = scratch('madarch-plugin-changed-');
    cpSync(probeFolder, folder, { recursive: true });
    const closure = closureOf(folder);
    writeFileSync(join(folder, 'main.ts'), `${readFileSync(join(folder, 'main.ts'), 'utf8')}\n// changed after the hash\n`);
    let refusal: unknown;
    try {
      await open(folder, { releaseHashes: [closure.hash], work: scratch(), closure });
    } catch (error) {
      refusal = error;
    }
    expect((refusal as { code?: string }).code).toBe('closure-changed');
    expect((refusal as { message?: string }).message).toContain(folder);
    expect((refusal as { message?: string }).message).toContain('main.ts');
  }, 60_000);

  hostTest('an unchanged copy of the same closure runs', async () => {
    const folder = scratch('madarch-plugin-unchanged-');
    cpSync(probeFolder, folder, { recursive: true });
    const closure = closureOf(folder);
    const session = await open(folder, { releaseHashes: [closure.hash], work: scratch() });
    try {
      const outcome = await session.runUnit(unit('normal'));
      expect(outcome.state).toBe('extracted');
    } finally {
      await session.close();
    }
  }, 60_000);

  hostTest('a closure no release carries is refused as production, and runs as validation', async () => {
    let refusal: unknown;
    try {
      await open(probeFolder, { releaseHashes: [] });
    } catch (error) {
      refusal = error;
    }
    expect((refusal as { code?: string }).code).toBe('needs-approval');
    expect((refusal as { message?: string }).message).toContain(probeClosure.hash);
    const report = await checkConformance({ pluginFolder: probeFolder, workRoot: scratch(), cgroupParent: parent });
    expect(report.ok).toBe(true);
    expect(report.lines.map((line) => line.text.split(':')[0])).toEqual(['introduction', 'contract', 'unit conformance-1', 'pause', 'stop']);
  }, 90_000);
});

test('conformance returns an introduction refusal for a malformed manifest', async () => {
  const folder = scratch('madarch-plugin-malformed-');
  writeFileSync(join(folder, 'plugin.json'), '{');
  const report = await checkConformance({ pluginFolder: folder, workRoot: scratch() });
  expect(report.ok).toBe(false);
  expect(report.lines).toHaveLength(1);
  expect(report.lines[0]!.ok).toBe(false);
  expect(report.lines[0]!.text).toContain('introduction:');
  expect(report.lines[0]!.text).toContain(join(folder, 'plugin.json'));
});

describe('the answer against the declaration', () => {
  hostTest('a result of an undeclared kind is refused with the place named', async () => {
    const { outcome } = await behaviour('undeclared');
    expect(outcome.state).toBe('not-extracted');
    if (outcome.state !== 'not-extracted') return;
    expect(outcome.cause.message).toContain('FACTS_REFUSED');
    expect(outcome.cause.message).toContain('vertices[0].kind');
    expect(outcome.cause.message).toContain('stranger');
  }, 60_000);

  hostTest('a partial unit carrying removals has them dropped', async () => {
    const { outcome, operations } = await behaviour('partial-removal');
    expect(outcome.state).toBe('extracted');
    if (outcome.state !== 'extracted') return;
    expect(outcome.result.end.state).toBe('partial');
    expect(operations).toHaveLength(1);
    expect(operations[0]!.removals ?? []).toEqual([]);
    const complete = await behaviour('normal');
    expect(complete.outcome.state).toBe('extracted');
    if (complete.outcome.state !== 'extracted') return;
    expect(complete.operations.flatMap(batch => batch.removals ?? [])).toHaveLength(1);
  }, 90_000);
});

describe('the commands', () => {
  /** Runs one `madarch plugin` command in the checkout, as a person does. */
  async function command(args: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', 'plugin', ...args], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, MADARCH_PLUGIN_CGROUP: parent, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  }

  test('MADARCH_PLUGIN_SANDBOX=off checks the fixture without sandbox tools or cgroup delegation', async () => {
    const work = scratch();
    const done = await command(['check', probeFolder, '--unit', JSON.stringify(unit('normal')), '--work', work], {
      MADARCH_PLUGIN_SANDBOX: 'off', MADARCH_PLUGIN_CGROUP: join(work, 'no-cgroup'), MADARCH_TOOLS: join(work, 'no-tools'),
    });
    expect(done.code, done.stderr).toBe(0);
    expect(done.stdout).toContain('check: conforms');
    expect(done.stdout).toContain('unit normal: complete,');
    expect(done.stderr).toContain('Plugins run unconfined');
    expect(existsSync(join(work, 'no-tools'))).toBe(false);
    expect(existsSync(join(work, 'no-cgroup'))).toBe(false);
  }, 30_000);

  test.each(['', 'on', 'OFF', ' off '])('MADARCH_PLUGIN_SANDBOX=%j is refused with its value and source location', async (value) => {
    const done = await command(['check', probeFolder, '--work', scratch()], { MADARCH_PLUGIN_SANDBOX: value });
    expect(done.code).toBe(1);
    const message = `${done.stdout}\n${done.stderr}`;
    expect(message).toContain('MADARCH_PLUGIN_SANDBOX');
    expect(message).toContain(JSON.stringify(value));
    expect(message).toContain('unset');
    expect(message).toContain('off');
    expect(message).toMatch(new RegExp(`${fileURLToPath(new URL('../src/plugin/sandbox.ts', import.meta.url))}:\\d+:`));
  }, 30_000);

  test('disabling confinement does not approve a production closure', async () => {
    const done = await command(['run', probeFolder, '--repo', probeFolder, '--unit', JSON.stringify(unit('normal')), '--work', scratch()], { MADARCH_PLUGIN_SANDBOX: 'off' });
    expect(done.code).toBe(1);
    expect(done.stderr).toContain('needs-approval');
    expect(done.stderr).toContain(probeClosure.hash);
  }, 30_000);

  test('two plugin starts in a fresh host process emit one unconfined warning', async () => {
    const work = scratch();
    const source = `
      import { PluginHost } from ${JSON.stringify(fileURLToPath(new URL('../src/plugin/host.ts', import.meta.url)))};
      for (const n of [1, 2]) {
        const session = await new PluginHost({
          pluginFolder: ${JSON.stringify(probeFolder)}, repository: ${JSON.stringify(probeFolder)},
          workRoot: ${JSON.stringify(work)} + '/' + n, trust: 'validation',
          cgroupParent: ${JSON.stringify(join(work, 'no-cgroup'))},
          graph: { ownFacts: async () => ({ vertices: [], edges: [] }), files: async () => [], value: async () => null },
          operations: { async apply() { return 1; } },
        }).open();
        try {
          const outcome = await session.runUnit(${JSON.stringify(unit('normal'))});
          if (outcome.state !== 'extracted') throw new Error(JSON.stringify(outcome));
        } finally { await session.close(); }
        console.log('completed ' + n);
      }
    `;
    const child = Bun.spawn([process.execPath, '--eval', source], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off', MADARCH_TOOLS: join(work, 'no-tools') },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, stderr).toBe(0);
    expect(stdout.trim().split('\n')).toEqual(['completed 1', 'completed 2']);
    expect(stderr.split('\n').filter((line) => line.includes('Plugins run unconfined'))).toEqual([
      'Plugins run unconfined because the operator chose to run without confinement; they can read and write everything the user can.',
    ]);
    expect(existsSync(join(work, 'no-tools'))).toBe(false);
    expect(existsSync(join(work, 'no-cgroup'))).toBe(false);
  }, 30_000);

  hostTest('madarch plugin check holds the fixture to the protocol and publishes nothing', async () => {
    const done = await command(['check', join(FIXTURES, 'plugin-probe'), '--unit', JSON.stringify(unit('normal')), '--work', scratch()]);
    expect(done.code).toBe(0);
    expect(done.stdout).toContain('check: conforms');
    expect(done.stdout).toContain('unit normal: complete,');
  }, 120_000);

  hostTest('madarch plugin run refuses a closure no release carries, naming the approval it needs', async () => {
    const done = await command(['run', join(FIXTURES, 'plugin-probe'), '--repo', probeFolder, '--unit', JSON.stringify(unit('normal')), '--work', scratch()]);
    expect(done.code).toBe(1);
    expect(done.stderr).toContain('needs-approval');
    expect(done.stderr).toContain(probeClosure.hash);
  }, 120_000);
});

describe('the concurrency setting', () => {
  hostTest('a plugin gets the smaller of the setting and what it declared, and never less than one', async () => {
    const many = await open(probeFolder, { limits: {} });
    const one = await open(probeFolder, { limits: {} });
    try {
      expect(many.unitsAtOnce).toBe(1);
      expect(one.unitsAtOnce).toBe(1);
    } finally {
      await many.close();
      await one.close();
    }
    const wide = new PluginHost({ pluginFolder: probeFolder, repository: probeFolder, workRoot: scratch(), trust: 'production', releaseHashes: [probeClosure.hash], limits: LIMITS, settings: { pluginsAtOnce: 1, unitsPerPlugin: 8 }, cgroupParent: parent });
    const session = await wide.open();
    try {
      expect(session.unitsAtOnce).toBe(2);
    } finally {
      await session.close();
    }
  }, 60_000);

  hostTest('units handed to one plugin keep their answers, and every answer comes back validated', async () => {
    const deafFolder = join(FIXTURES, 'plugin-deaf');
    const results = await runUnits({ graph: { ownFacts: async () => ({ vertices: [], edges: [] }), files: async () => [], value: async () => null }, operations: { async apply() { return 1; } }, repository: probeFolder, workRoot: scratch(), trust: 'production', releaseHashes: [probeClosure.hash, closureOf(deafFolder).hash], limits: LIMITS, settings: { pluginsAtOnce: 1, unitsPerPlugin: 2 }, cgroupParent: parent }, [
      { pluginFolder: probeFolder, unit: unit('normal') },
      { pluginFolder: probeFolder, unit: { ...unit('normal'), unitId: 'second', key: { id: 'second', behavior: 'partial-removal' } } },
      { pluginFolder: deafFolder, unit: unit('normal') },
    ]);
    expect(results.map((result) => result.pluginFolder)).toEqual([deafFolder, probeFolder]);
    const probe = results.find((result) => result.pluginFolder === probeFolder)!;
    expect(probe.units.map((outcome) => outcome.unitId).sort()).toEqual(['normal', 'second']);
    expect(probe.units.every((outcome) => outcome.state === 'extracted')).toBe(true);
  }, 90_000);
});
