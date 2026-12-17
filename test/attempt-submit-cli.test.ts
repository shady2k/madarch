import { execFileSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import type { AcpSession, ConnectAcpOptions } from '../src/fill/acp.js';
import { fixtureGraphContract, runPublishedFixtureFill } from './fill-publication-fixture.js';
import { commitProduct, makeProduct } from './knowledge-fixture.js';
import { createTestDatabaseOwner, prepareTestStore, type TestDatabaseOwner } from './test-database.js';

interface ExampleVertex {
  kind: string;
  key: { name: string };
  values: { description: string };
  evidence: { path: string; lineStart: number; lineEnd: number };
  factId?: string;
}

async function submitFromHelp(binary: string, options: ConnectAcpOptions, owner: TestDatabaseOwner, runId: string) {
  const readCounts = async () => {
    const run = await readFillRunDetail(owner, runId, { now: Date.now() });
    if (run === null || !('recordCount' in run)) throw new Error(`Missing run ${runId}`);
    return run;
  };
  const before = await readCounts();
  async function cli(args: string[], input?: unknown) {
    const child = Bun.spawn([binary, ...args], {
      env: options.env, stdin: input === undefined ? 'ignore' : new Blob([JSON.stringify(input)]),
      stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(30_000),
    });
    const [code, output, error] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect(code, `madarch ${args.join(' ')}: ${error}\n${output}`).toBe(0);
    return output;
  }
  const help = await cli(['submit', '--help']);
  const { data } = JSON.parse(await cli(['describe', 'attempt.submit', '--json']));
  expect(help).toContain(data.example);
  expect(data.input.properties.vertices.items.properties.factId.description).toContain('server-issued');
  const shown = /printf '%s\\n' '([^']+)' \| madarch submit --stdin/.exec(data.example);
  if (!shown) throw new Error(`${binary}:1: Submit help has no JSON batch example.`);
  const batch = JSON.parse(shown[1]!) as { vertices: [ExampleVertex, ExampleVertex]; end: { state: string } };

  const evidenceByRange = new Map<string, Record<string, unknown>>();
  async function cite(row: ExampleVertex) {
    const { path, lineStart, lineEnd } = row.evidence;
    const range = `${path}:${lineStart}-${lineEnd}`;
    let base = evidenceByRange.get(range);
    if (base === undefined) {
      const read = JSON.parse(await cli(['cat', '--json', range]));
      base = read.data.files[0]?.evidenceBase;
      if (base === undefined) throw new Error(`Missing pinned evidence for ${range}`);
      evidenceByRange.set(range, base);
    }
    return { ...row, evidence: { ...base, lineStart, lineEnd } };
  }
  const first = await cite(batch.vertices[0]);
  const { factId: placeholder, ...correctable } = await cite(batch.vertices[1]);
  expect(placeholder).toBeDefined();
  // The distinguishable malformed row receives an ID while its valid neighbour commits.
  const input = { vertices: [first, { ...correctable, key: null }], end: batch.end };
  const initial = JSON.parse(await cli(['submit', '--stdin'], input));
  expect(initial.end).toBeUndefined();
  expect(initial.items).toEqual([
    expect.objectContaining({ index: 0, status: 'accepted', uid: expect.any(String) }),
    expect.objectContaining({ index: 1, status: 'rejected', factId: expect.any(String) }),
  ]);
  expect(await readCounts()).toMatchObject({
    phase: 'running', publishedUnits: before.publishedUnits,
    publishedEntities: before.publishedEntities + 1, publishedRelations: before.publishedRelations,
  });
  const replay = JSON.parse(await cli(['submit', '--stdin'], input));
  expect(replay.receipt).toBe(initial.receipt);
  expect((await readCounts()).publishedEntities).toBe(before.publishedEntities + 1);

  const { factId } = initial.items[1];
  const corrected = JSON.parse(await cli(['submit', '--stdin'], { vertices: [{ ...correctable, factId }] }));
  expect(corrected).toMatchObject({
    items: [{ index: 0, factId, status: 'accepted', uid: expect.any(String) }],
  });
  const live = await readCounts();
  expect(live).toMatchObject({
    phase: 'running', publishedUnits: before.publishedUnits,
    publishedEntities: before.publishedEntities + 2, publishedRelations: before.publishedRelations,
  });
  const final = JSON.parse(await cli(['submit', '--stdin'], { end: batch.end }));
  expect(final.end).toBe(batch.end.state);
  return { live, expected: [first, correctable].map(row => ({ node: { name: row.key.name, description: row.values.description } })) };
}

test('an attempt can build, submit and correct a batch using the CLI contract alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-submit-cli-'));
  try {
    const home = join(root, 'home');
    const repository = join(root, 'repository');
    mkdirSync(repository);
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repository });
    writeFileSync(join(repository, 'README.md'), 'The Orders area handles customer orders.\nThe Payments area processes payments.\n');
    commitProduct(repository, 'Add evidence for the example domains');
    const product = makeProduct(home, 'submission', repository);
    const domainPath = join(product, 'madarch/kinds/strategy/product/domain.yaml');
    const domain = parse(readFileSync(domainPath, 'utf8'));
    domain['derives-from'] = [...new Set([...(domain['derives-from'] ?? []), 'code.directory'])];
    domain.binding = { agent: 'Identify an area by its shared responsibilities.' };
    writeFileSync(domainPath, stringify(domain));
    commitProduct(product, 'Bind domain discovery to the agent');
    const binary = join(root, 'madarch');
    execFileSync(process.execPath, ['build', '--compile', 'scripts/madarch.ts', '--outfile', binary], { stdio: 'pipe' });
    const runId = 'submit-batches';
    let exercise: ReturnType<typeof submitFromHelp> | undefined;
    const owner = await createTestDatabaseOwner({ graphContract: fixtureGraphContract(product) });
    try {
      const failures: string[] = [];
      const run = await runPublishedFixtureFill({
        sink: event => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') failures.push(event.summary); },
        product, home, database: owner, runId, targets: { kinds: ['domain'], requested: ['domain'] },
        prepareContract: async contract => { await prepareTestStore(owner, { contract }); },
        steps: ['plugin-turns'], workers: 1, tokenCap: 10_000, unconfined: true, limits: { retries: 0 },
        pluginAgent: {
          adapter: { id: 'fixture-acp', command: binary },
          async connect(spec, options) {
            const session: AcpSession = {
              sessionId: 'fixture-session', model: null, configOptions: [], models: null, modes: null,
              modelState: () => ({ requested: null, confirmed: null, reported: null, effective: null }),
              async setConfigOption() { throw new Error('No fixture config options.'); },
              async setModel() { throw new Error('No fixture model.'); },
              cancel: async () => undefined, running: () => false,
              usage: () => ({ reported: false, turns: 1, reports: 0 }),
              async prompt() {
                exercise = submitFromHelp(binary, options, owner, runId);
                await exercise;
                return { stopReason: 'end_turn', text: '', updates: [] };
              },
            };
            return {
              spec, executable: binary, stderr: () => '', closed: new Promise<void>(() => undefined),
              initialize: async () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }),
              newSession: async () => session, close: async () => undefined,
            };
          },
        },
      });
      if (!run.ok) throw new Error(`${product}:1: ${run.reason}`);
      expect(exercise, JSON.stringify({ failures, units: run.units })).toBeDefined();
      const { live, expected } = (await exercise)!;
      expect(run.state, JSON.stringify(run.units)).toBe('succeeded');
      expect(run.units.find(unit => unit.unitId === 'plugin-turns/agent-fill:domain')?.state).toBe('published');
      const detail = await readFillRunDetail(owner, runId, { now: Date.now(), detail: true });
      if (detail === null || !('records' in detail)) throw new Error(`Missing detail for ${runId}`);
      expect([detail.records, detail.publishedEntities, detail.publishedRelations]).toEqual([
        live.recordCount, live.publishedEntities, live.publishedRelations,
      ]);
      const kinds = readKinds(product);
      if (!kinds.present) throw new Error(`${product}:1: Missing the fixture catalogue.`);
      const graph = await executeGraphql(owner, { manifest: kinds.manifest, folder: product }, {
        query: '{ allDomain(first: 10) { totalCount edges { node { name description } } } }',
      });

      expect(graph.status).toBe(200);
      expect(graph.body).toMatchObject({ data: { allDomain: { totalCount: 2, edges: expect.arrayContaining(expected) } } });
    } finally {
      await owner.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
