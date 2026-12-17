import { publishedFixtureApplicability } from './fill-publication-fixture.js';
/**
 * A retried unit's outcome reports the facts its generation already admitted (madarch-47vw.11).
 *
 * A unit's facts and its outcome are two transactions (`src/graph/operation-host.ts`, `src/fill/orchestrator.ts`). An
 * attempt that writes its answer and ends before the outcome leaves the facts and their operation receipts behind, and
 * the attempt that follows reads those files back, plans no delta and used to report `produced: 0`. The CI flake was
 * this shape with 2,603 Files: every file present, `unchanged / produced: 0`. These cases run the real `runFill` and the
 * real plugin SDK, with no delay inside a turn and no substituted write.
 */
import { expect, onTestFinished, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { readAgentUsageRows } from '../src/adapters/agent-usage.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { AcpFillProfileRefusal, connectAcpAgent } from '../src/fill/acp.js';
import { type FillRunAnswer, type RunFillOptions } from '../src/fill/run.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { storedApplicability } from '../src/graph/applicability.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { edgeRowsIn, readRecordsIn, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { byCodePoint } from '../src/model/order.js';
import { closureOf } from '../src/plugin/closure.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { makeProduct } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

const digestOf = (content: string) => createHash('sha256').update(content).digest('hex');
const field = (name: string) => ({ name, type: 'text', meaning: name, example: name, required: true });
type Mode = 'repeat' | 'part' | 'budget' | 'inapplicable';
type PressOptions = Pick<RunFillOptions, 'limits' | 'pluginAgent' | 'tokenCap'>;

/** One product whose only plugin writes three facts of kind `Retried` and nothing of kind `Quiet`. */
function fixture(mode: Mode) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-retry-outcome-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); mkdirSync(repo);
  const source = 'Authored source.\n';
  writeFileSync(join(repo, 'source.md'), source);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' });
  const commit = (cwd: string, message: string) => {
    git(cwd, 'add', '-A');
    git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', message);
  };
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'authored source');
  const home = join(root, 'home'); mkdirSync(home);
  const product = makeProduct(home, 'retry', repo, 'repo');
  const plugin = join(product, 'plugins/retry-outcome'); mkdirSync(plugin, { recursive: true });
  const baseEntries = [['Retried', ['id', 'text']], ['Quiet', ['id']]] as const;
  const entries = mode === 'budget' ? [...baseEntries, ['code.file', ['path']]] as const : baseEntries;
  const contract = { vertices: entries.map(([kind, fields]) => ({ kind, key: [fields[0]], fields: fields.map(field) })), edges: [] };
  const agent = mode === 'budget' ? { capabilities: ['agents'], agent: { prompt: 'prompt.md', roots: ['repo'] } } : {};
  const agentInputs = mode === 'budget' ? ['code.file'] : [];
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'retry-outcome', version: '1.0.0', entry: 'main.js', runtime: { name: 'bun', version: Bun.version },
    ...agent, produces: entries.map(([kind]) => ({ kind, fields: '*', reads: kind === 'Retried' ? agentInputs : [] })) }));
  writeFileSync(join(plugin, 'contract.json'), JSON.stringify({ id: 'retry-outcome', version: '1.0.0', outputs: contract, rights: { network: 'none', graph: true, graphReads: ['ownFacts'] } }));
  writeFileSync(join(plugin, 'main.js'), readFileSync(new URL('./fixtures/plugin-retry-outcome/main.js', import.meta.url), 'utf8'));
  writeFileSync(join(plugin, 'scenario.js'), `export const contract=${JSON.stringify(contract)}; export const mode=${JSON.stringify(mode)}; export const sourceDigest=${JSON.stringify(digestOf(source))};\n`);
  const kinds = Object.fromEntries(entries.map(([kind, fields]) => [kind, {
    source: 'graph', key: [fields[0]], fields: fields.map(name => ({ name, type: 'text' })),
    'derives-from': kind === 'Retried' ? agentInputs : [],
  }]));
  const plugins = [{ id: 'retry-outcome', version: 1, path: 'plugins/retry-outcome', inputs: agentInputs, outputs: entries.map(([kind]) => kind),
    closure: ['plugins/retry-outcome/plugin.json', 'plugins/retry-outcome/contract.json', 'plugins/retry-outcome/main.js', 'plugins/retry-outcome/scenario.js'] }];
  if (mode === 'budget') {
    writeFileSync(join(plugin, 'prompt.md'), 'Confirm the unit is complete.');
    plugins[0]!.closure.push('plugins/retry-outcome/prompt.md');
  }
  const fileCatalogue = mode === 'budget' ? {
    'semantic-bindings': {
      file: { kind: 'code.file', fields: { path: 'path' }, edges: { repository: { kind: 'code.file-repository', direction: 'from' } } },
      repository: { kind: 'code.repository', fields: { name: 'name' } },
    },
    edges: [{ name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], 'on-parent-delete': 'restrict',
      cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } },
      labels: { en: { out: 'belongs to', in: 'contains' }, ru: { out: 'принадлежит', in: 'содержит' } } }],
  } : {};
  const repository = mode === 'budget' ? {
    'code.repository': { source: 'graph', key: ['name'], fields: [{ name: 'name', type: 'text', producers: ['person'] }] },
  } : {};
  writeFolderManifest(product, stringify({ language: 'en', kinds: { ...kinds, ...repository }, plugins, ...fileCatalogue }));
  const releases = plugins.map(({ id, path }) => ({ id, path, version: '1.0.0', closure: closureOf(join(product, path)).hash }));
  writeFileSync(join(product, 'madarch/plugins.lock'), stringify({ plugins: releases }));
  commit(product, mode);
  const advance = () => {
    writeFileSync(join(repo, 'marker.md'), 'A later pinned source.\n');
    commit(repo, 'add marker');
  };
  return { root, product, home, source, advance, releaseHashes: releases.map(entry => entry.closure) };
}

async function open(f: ReturnType<typeof fixture>) {
  const owner = await createTestDatabaseOwner({ btreeGist: true });
  const contract = await readPinnedGraphContract(f.product);
  await prepareStore(owner, { contract });
  // The pinned source the facts cite as evidence, captured as fixture input.
  await owner.transaction('write', async tx => {
    const installed = await startupBinding(tx, contract, 'retry-outcome-input');
    await publishGraphDrafts(tx, installed.contract, { vertices: [{ kind: 'system.content-snapshot', key: { digest: digestOf(f.source) }, values: { content: f.source },
      producer: 'retry-outcome-input', producerVersion: '1' }], removals: [] });
  });
  const press = async (target: string, runId: string, options: PressOptions): Promise<FillRunAnswer> =>
    await runFill({ product: f.product, database: owner, home: f.home, releaseHashes: f.releaseHashes, steps: ['plugin-turns'],
      targets: { kinds: [target] }, runId, ...options,
      prepareContract: async held => { await prepareStore(owner, { contract: held }); } });
  /**
   * One press of a fill, pressed again while the host gave up on a run it can still plan: a scheduler pass whose claims
   * met nothing leaves the run `running` with live units and no failure of its own, and the same press identity drives
   * the same run again. A run that still does not settle, or any refusal, is the caller's to hear — this retry never
   * turns a failure into a pass.
   */
  const run = async (target: string, runId: string, options: PressOptions = {}): Promise<FillRunAnswer> => {
    for (let pressNumber = 1; ; pressNumber += 1) {
      const answer = await press(target, runId, options);
      if (!answer.ok || answer.state !== 'running' || answer.settled || pressNumber >= 3) return answer;
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }
  };
  return { owner, run, contract };
}

/** A failed fixture fill states the run's own progress, the retry and the refusal included, and never reads as a pass. */
async function succeeded(owner: DatabaseOwner, runId: string, answer: FillRunAnswer): Promise<void> {
  if (answer.ok && answer.state === 'succeeded') return;
  const events = await readProgress(owner, runId);
  throw new Error(`the fixture fill ${runId} did not succeed: ${JSON.stringify(answer)}\n${events.map(event => `${event.kind} ${event.unitId}: ${event.summary}`).join('\n')}`);
}

/** The fact bodies every operation receipt under one unit generation holds, as the keys each body asserted. */
async function admittedBodies(owner: DatabaseOwner, unitId: string, generation: number): Promise<string[][]> {
  return await owner.transaction('snapshot', async tx => {
    const unitUid = await readUnitGraphUidIn(tx, unitId, generation);
    if (unitUid === undefined) throw new Error(`${import.meta.path}:1: unit ${unitId} generation ${String(generation)} has no graph identity`);
    const unit = (await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [unitUid])).rows[0];
    if (unit === undefined) throw new Error(`${import.meta.path}:1: unit ${unitId} generation ${String(generation)} has no node`);
    const receipts = await readRecordsIn(tx, 'vertex', 'system.operation', ['canonical_request'], (await edgeRowsIn(tx, 'system.operation-unit', 'to', [Number(unit.id)])).map(link => link.from));
    const bodies: string[][] = [];
    for (const receipt of receipts) {
      const asked = JSON.parse(String(receipt.values['canonical_request'] ?? '{}')) as { request?: { vertices?: readonly { readonly key?: Readonly<Record<string, unknown>> }[] } };
      const keys = (asked.request?.vertices ?? []).map(vertex => String(vertex.key?.['id']));
      if (keys.length > 0) bodies.push(keys.sort(byCodePoint));
    }
    return bodies.sort((left, right) => byCodePoint(left.join('/'), right.join('/')));
  });
}

test('a retried unit that writes no delta reports the facts its generation admitted, once', async () => {
  const f = fixture('repeat');
  const { owner, run, contract } = await open(f);
  const unitId = 'plugin-turns/retry-outcome:Retried';
  const runId = 'retried-repeat-no-delta';
  try {
    await succeeded(owner, runId, await run('Retried', runId, { limits: { retryDelayMs: 0 } }));
    const progress = await readProgress(owner, runId);
    // Two attempts: the first raised after it wrote its facts and the machine sent the unit away for its retry; the
    // generation published once.
    expect(progress.filter(event => event.kind === 'unit-retried' && event.unitId === unitId).length).toBeGreaterThan(0);
    expect(progress.filter(event => event.kind === 'unit-published' && event.unitId === unitId)).toHaveLength(1);
    const outcomes = await readProducerOutcomes(owner, { runId });
    const outcome = outcomes.find(one => one.kind === 'Retried');
    // Before the fix this was the CI shape: `unchanged / produced: 0` over a graph that already held every fact.
    expect(outcome).toMatchObject({ outcome: 'completed', produced: 3, end: 'complete', problems: 0 });
    const rows = await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'Retried', ['text'], { contract }));
    expect(rows.map(row => String(row.key['id'])).sort(byCodePoint)).toEqual(['alpha', 'beta', 'gamma']);
    // One body admitted all three, and the retry's own answer wrote nothing: no fact stands twice.
    expect(await admittedBodies(owner, unitId, outcome!.generation)).toEqual([['alpha', 'beta', 'gamma']]);
  } finally { await owner.close(); }
}, 300_000);

test('a retry that writes the remainder reports the whole unit, neither the last batch nor the sum of batches', async () => {
  const f = fixture('part');
  const { owner, run, contract } = await open(f);
  const unitId = 'plugin-turns/retry-outcome:Retried';
  const runId = 'retried-part-and-remainder';
  try {
    await succeeded(owner, runId, await run('Retried', runId, { limits: { retryDelayMs: 0 } }));
    const progress = await readProgress(owner, runId);
    expect(progress.filter(event => event.kind === 'unit-retried' && event.unitId === unitId).length).toBeGreaterThan(0);
    expect(progress.filter(event => event.kind === 'unit-published' && event.unitId === unitId)).toHaveLength(1);
    const outcome = (await readProducerOutcomes(owner, { runId })).find(one => one.kind === 'Retried');
    expect(outcome).toMatchObject({ outcome: 'completed', produced: 3, end: 'complete', problems: 0 });
    const rows = await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'Retried', ['text'], { contract }));
    expect(rows.map(row => String(row.key['id'])).sort(byCodePoint)).toEqual(['alpha', 'beta', 'gamma']);
    // The first attempt admitted two facts and the retry one; the outcome is the whole three, and no body repeats a key.
    expect(await admittedBodies(owner, unitId, outcome!.generation)).toEqual([['alpha', 'beta'], ['gamma']]);
  } finally { await owner.close(); }
}, 300_000);

test('a later run admits no fact of its own and does not inherit the earlier run\'s count', async () => {
  const f = fixture('repeat');
  const { owner, run, contract } = await open(f);
  const first = 'retry-outcome-first-run';
  const second = 'retry-outcome-second-run';
  const quietRun = 'retry-outcome-quiet-run';
  const unitId = 'plugin-turns/retry-outcome:Retried';
  try {
    await succeeded(owner, first, await run('Retried', first, { limits: { retryDelayMs: 0 } }));
    expect(await readProducerOutcomes(owner, { runId: first, unitId })).toEqual([
      expect.objectContaining({ generation: 1, outcome: 'completed', produced: 3 }),
    ]);
    f.advance();
    await succeeded(owner, second, await run('Retried', second));
    expect(await readProducerOutcomes(owner, { runId: second, unitId })).toEqual([
      expect.objectContaining({ generation: 2, outcome: 'unchanged', produced: 0, end: 'complete' }),
    ]);
    expect(await admittedBodies(owner, unitId, 2)).toEqual([]);

    await succeeded(owner, quietRun, await run('Quiet', quietRun));
    const quiet = (await readProducerOutcomes(owner, { runId: quietRun })).find(one => one.kind === 'Quiet');
    expect(quiet).toMatchObject({ outcome: 'empty', produced: 0, end: 'complete', problems: 0 });
    expect(await admittedBodies(owner, 'plugin-turns/retry-outcome:Quiet', quiet!.generation)).toEqual([]);
    const rows = await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'Retried', ['text'], { contract }));
    expect(rows.map(row => String(row.key['id'])).sort(byCodePoint)).toEqual(['alpha', 'beta', 'gamma']);
  } finally { await owner.close(); }
}, 300_000);

test('a deterministic profile refusal fails the real agent unit without retrying', async () => {
  const f = fixture('budget');
  const plugin = join(f.product, 'plugins/retry-outcome');
  const main = join(plugin, 'main.js');
  writeFileSync(main, readFileSync(main, 'utf8').replace("    const own = await context.graph.ownFacts({});", "    await context.agent();\n    const own = await context.graph.ownFacts({});"));
  const releaseHashes = [closureOf(plugin).hash];
  writeFileSync(join(f.product, 'madarch/plugins.lock'), stringify({ plugins: [{ id: 'retry-outcome', path: 'plugins/retry-outcome', version: '1.0.0', closure: releaseHashes[0] }] }));
  f.releaseHashes = releaseHashes;
  const { owner, run } = await open(f);
  const runId = 'profile-refusal';
  const unitId = 'plugin-turns/retry-outcome:Retried';
  const diagnostic = 'Fill profile refused for fixture: requires 19.5.1; initialize reported 19.5.2.';
  let attempts = 0;
  try {
    const result = await run('Retried', runId, {
      limits: { retryDelayMs: 0 },
      pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [] },
        connect: async () => { attempts++; throw new AcpFillProfileRefusal(diagnostic); },
      },
    });
    expect(attempts).toBe(1);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'failed', generation: 1, attempts: 1 });
    const events = (await readProgress(owner, runId)).filter(event => event.unitId === unitId);
    expect(events.filter(event => event.kind === 'unit-failed').map(event => event.summary)).toEqual([
      `${unitId} was stopped by its answer bound and is not retried: ${diagnostic}`,
    ]);
    expect(events.some(event => event.kind === 'unit-retried')).toBe(false);
  } finally { await owner.close(); }
});

test('a retry that crosses the token cap publishes the facts its generation already admitted', async () => {
  const f = fixture('budget');
  const script = join(f.root, 'agent-script.json');
  writeFileSync(script, JSON.stringify({ steps: [
    { call: { tool: 'submit', arguments: { end: { state: 'partial', cause: 'The agent left the search incomplete.' } } } },
    { end: { usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42 } } },
  ] }));
  const { owner, run } = await open(f);
  const runId = 'retry-outcome-budget';
  const pluginUnitId = 'retry-outcome:Retried';
  const unitId = `plugin-turns/${pluginUnitId}`;
  try {
    const result = await run('Retried', runId, {
      limits: { retryDelayMs: 0 }, tokenCap: 40,
      pluginAgent: {
        adapter: {
          id: 'fixture-acp', command: process.execPath,
          args: [join(import.meta.dir, 'fixtures/acp-fake-agent/acp-fake-agent.ts'), '--scenario', 'script', '--script', script],
        },
        connect: connectAcpAgent,
      },
    });
    await succeeded(owner, runId, result);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'published', generation: 1, attempts: 2 });
    expect(await readProducerOutcomes(owner, { runId, unitId })).toEqual([
      expect.objectContaining({ outcome: 'completed', produced: 3, end: 'complete' }),
    ]);
    expect(await admittedBodies(owner, unitId, 1)).toEqual([['alpha', 'beta', 'gamma']]);
    expect(await readAgentUsageRows(owner, runId, pluginUnitId)).toEqual([
      expect.objectContaining({ attempt: 2, stopped: 'tokens', totalTokens: 42 }),
    ]);
    expect((await readProgress(owner, runId)).some(event =>
      event.unitId === unitId && event.summary.includes('went over its bound after producing 3'))).toBe(true);
  } finally { await owner.close(); }
}, 120_000);

test('a retry cannot mark a kind inapplicable after its generation admitted facts', async () => {
  const f = fixture('inapplicable');
  const { owner, run, contract } = await open(f);
  const runId = 'retry-outcome-inapplicable';
  const unitId = 'plugin-turns/retry-outcome:Retried';
  try {
    const result = await run('Retried', runId, { limits: { retryDelayMs: 0 } });
    expect(result.ok && result.state).toBe('failed');
    const progress = await readProgress(owner, runId);
    expect(progress.some(event => event.kind === 'unit-retried' && event.unitId === unitId)).toBe(true);
    expect(await readProducerOutcomes(owner, { runId, unitId })).toEqual([
      expect.objectContaining({ outcome: 'failed', reason: expect.stringContaining('inapplicable result cannot contain instances') }),
    ]);
    expect(await admittedBodies(owner, unitId, 1)).toEqual([['alpha', 'beta', 'gamma']]);
    expect((await storedApplicability(owner, contract, await publishedFixtureApplicability(owner))).find(row => row.kind === 'Retried')?.state).not.toBe('inapplicable');
  } finally { await owner.close(); }
}, 120_000);
