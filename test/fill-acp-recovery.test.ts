import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAcpAgent, type AcpAgentSpec } from '../src/fill/acp.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { PluginAgentBridge } from '../src/plugin/agent.js';
import { AcpRecovery, type AcpRecoveryClock } from '../src/plugin/agent-recovery.js';

const fixture = join(import.meta.dir, 'fixtures/acp-fake-agent/acp-fake-agent.ts');
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function setup(scenario: string) {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-acp-recovery-'));
  folders.push(folder);
  const record = join(folder, 'wire.jsonl');
  const pidFile = join(folder, 'pid');
  const args = [fixture, '--scenario', scenario, '--record', record, '--pid-file', pidFile];
  const adapter: AcpAgentSpec = { id: 'fixture', command: process.execPath, args };
  const requests = () => existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { adapter, folder, pidFile, requests };
}

const original = 'Summarize the admitted facts.';
function makeBridge(f: ReturnType<typeof setup>, run = 'run-a', clock?: AcpRecoveryClock) {
  const outputs = { vertices: [], edges: [] };
  return new PluginAgentBridge({ prompt: original, roots: [] }, {
    adapter: f.adapter, connect: connectAcpAgent,
    recovery: { folder: f.folder, plugin: 'example', run, inputs: 'pinned', ...(clock === undefined ? {} : { clock }) },
    exchange: { run, traces: join(f.folder, 'traces') },
    readSubmission: () => ({ vertices: [], edges: [], removals: [], problems: [], dropped: [], end: { state: 'complete' } }),
  }, { files: async () => [], value: async () => null }, outputs);
}

function stateAt(folder: string, name: string): any {
  const file = readdirSync(folder, { recursive: true }).map(String).find(file => file.endsWith(name));
  return file === undefined ? undefined : JSON.parse(readFileSync(join(folder, file), 'utf8'));
}

async function until<T>(look: () => T | undefined, description: string): Promise<T> {
  const until = performance.now() + 5_000;
  while (performance.now() < until) {
    const result = look();
    if (result !== undefined) return result;
    await Bun.sleep(10);
  }
  throw new Error(`${import.meta.path}:48: the fixture did not reach ${description}`);
}

test('a replacement loads the same ACP session after the adapter exits', async () => {
  const f = setup('recovery-lost');
  const bridge = makeBridge(f);
  try {
    expect(await bridge.run('unit-a', {})).toMatchObject({ end: { state: 'complete' } });
    const requests = f.requests();
    expect(requests.filter(m => m.method?.startsWith('session/')).map(m => m.method))
      .toEqual(['session/new', 'session/prompt', 'session/load', 'session/prompt']);
    const cwd = requests.find(m => m.method === 'session/new').params.cwd;
    expect(requests.find(m => m.method === 'session/load').params).toMatchObject({
      cwd, sessionId: 'fake-session-1', mcpServers: [],
    });
    expect(requests.filter(m => m.method === 'session/prompt')[1].params.prompt[0].text).toMatch(/^Continue the admitted task/);
  } finally { await bridge.close(); }
});

test.each(['recovery-unsupported', 'recovery-missing'])('%s saves a recap and sends no new prompt', async (scenario) => {
  const f = setup(scenario);
  const bridge = makeBridge(f);
  try {
    await expect(bridge.run('unit-a', {})).rejects.toThrow('ACP context could not be restored');
    const files = readdirSync(f.folder, { recursive: true }).map(String);
    const session = files.find(file => file.split(/[\\/]/).includes('sessions') && file.endsWith('.json'));
    expect(session).toBeDefined();
    const saved = JSON.parse(readFileSync(join(f.folder, session!), 'utf8'));
    expect(saved).toMatchObject({ sessionId: 'fake-session-1', recap: { prompt: expect.stringContaining(original), answer: 'Work before the interruption.' } });
    expect(f.requests().filter(m => m.method === 'session/prompt')).toHaveLength(1);
    expect(f.requests().filter(m => m.method === 'session/load')).toHaveLength(scenario === 'recovery-missing' ? 1 : 0);
  } finally { await bridge.close(); }
});

test('a fourth crash parks the plugin for later units and runs without spawning again', async () => {
  const f = setup('recovery-crash-loop');
  const bridge = makeBridge(f);
  const later = makeBridge(f, 'run-b');
  try {
    await expect(bridge.run('unit-a', {})).rejects.toThrow('parked for crash-loop');
    const state = stateAt(f.folder, 'plugin-state.json');
    expect(state).toMatchObject({ park: { reason: 'crash-loop', at: expect.any(Number) } });
    expect(state.restarts).toHaveLength(3);
    expect(f.requests().filter(m => m.method === 'initialize')).toHaveLength(4);
    await expect(later.run('unit-b', {})).rejects.toThrow('parked for crash-loop');
    expect(f.requests().filter(m => m.method === 'initialize')).toHaveLength(4);
  } finally { await Promise.all([bridge.close(), later.close()]); }
});

test('two provider resets park and then load the same session before continuing', async () => {
  const f = setup('recovery-rate-limit');
  let now = 1_000;
  const waits: { ms: number; resume: () => void }[] = [];
  const bridge = makeBridge(f, 'run-a', {
    now: () => now,
    wait: (ms, signal) => new Promise<void>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      waits.push({ ms, resume: () => {
        signal.removeEventListener('abort', stop);
        now += ms;
        resolve();
      } });
    }),
  });
  const running = bridge.run('unit-a', {});
  void running.catch(() => undefined);
  try {
    for (const round of [0, 1]) {
      const held = await until(() => waits[round], `provider reset ${round + 1}`);
      expect(stateAt(f.folder, 'plugin-state.json').park).toEqual({ reason: 'rate-limit', at: now, resetAt: now + held.ms });
      expect(held.ms).toBe(250);
      expect(f.requests().filter(m => m.method === 'session/load')).toHaveLength(round);
      held.resume();
    }
    await running;
    expect(f.requests().filter(m => m.method === 'session/load').map(m => m.params.sessionId))
      .toEqual(['fake-session-1', 'fake-session-1']);
    expect(stateAt(f.folder, 'plugin-state.json').park).toBeUndefined();
  } finally { await bridge.close(); await running.catch(() => undefined); }
});

test('the next worker includes the bounded answer from the previous worker in a refused-load recap', async () => {
  const f = setup('recovery-missing');
  const recovery = new AcpRecovery(f.folder, 'example', 'fixture', 'run-a', 'unit-a', `${original}\nTask: {}`, undefined, 'pinned');
  recovery.opened('fake-session-1');
  recovery.startingPrompt();
  const streamed = 'a'.repeat(1_100) + 'saved answer';
  recovery.heard(streamed.slice(0, 500));
  recovery.heard(streamed.slice(500));
  const restarted = makeBridge(f);
  try {
    await expect(restarted.run('unit-a', {})).rejects.toThrow('ACP context could not be restored');
    expect(readRunAgentExchanges(join(f.folder, 'traces'), 'run-a').units).toMatchObject([{
      state: 'failed', session: null, steps: [],
      failure: expect.stringMatching(/session\/load: .*protocol error -32603/),
    }]);
    const checkpoint = readdirSync(f.folder, { recursive: true }).map(String).find(file => file.endsWith('.json') && file.includes('sessions'));
    const saved = JSON.parse(readFileSync(join(f.folder, checkpoint!), 'utf8'));
    expect(saved.recap.answer).toBe(streamed.slice(-1_000));
    expect(f.requests().filter(m => m.method?.startsWith('session/')).map(m => m.method)).toEqual(['session/load']);
  } finally { await restarted.close(); }
});

test('rate-limit parking observes cancellation and an unknown reset requires intervention', async () => {
  const f = setup('default');
  const recovery = new AcpRecovery(f.folder, 'example', 'fixture', 'run-a', 'unit', original, { now: () => 1 });
  recovery.rateLimited(60_000);
  const abort = new AbortController();
  const waiting = recovery.ready(abort.signal);
  abort.abort();
  await expect(waiting).rejects.toThrow(/abort/i);
  expect(stateAt(f.folder, 'plugin-state.json').park.resetAt).toBe(60_001);
  recovery.rateLimited(null);
  await expect(recovery.ready(new AbortController().signal)).rejects.toThrow('reported no reset time');
});

test.skipIf(process.platform === 'win32')('cancel precedes forced process-group shutdown when the adapter does not answer', async () => {
  const f = setup('silent-tree');
  const helperFile = join(f.folder, 'helper');
  const abort = new AbortController();
  const connection = await connectAcpAgent(f.adapter, {
    cwd: f.folder, env: { ACP_FAKE_HELPER_RECORD: helperFile },
  });
  try {
    await connection.initialize();
    const session = await connection.newSession({ cwd: f.folder });
    const prompt = session.prompt('wait for the cancel', { signal: abort.signal });
    const helper = await until(() => existsSync(helperFile) ? Number(readFileSync(helperFile, 'utf8')) : undefined, 'the adapter helper');
    const adapter = Number(readFileSync(f.pidFile, 'utf8'));
    abort.abort();
    expect((await prompt).stopReason).toBe('cancelled');
    await until(() => f.requests().some(m => m.method === 'session/cancel') ? true : undefined, 'ACP cancellation');
    expect(() => process.kill(adapter, 0)).not.toThrow();
    await connection.closed;
    const gone = (pid: number): true | undefined => {
      try { process.kill(pid, 0); } catch { return true; }
      // The reparented helper can sit as an exited zombie until init reaps it.
      if (process.platform === 'linux' && Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)]).stdout.toString().trim().startsWith('Z')) return true;
      return undefined;
    };
    await until(() => gone(adapter) && gone(helper), 'the adapter and its helper to exit');
  } finally { await connection.close(); }
});
