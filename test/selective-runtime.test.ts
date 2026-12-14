import { operationRequest } from './operation-request.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { execFileSync } from 'node:child_process';
import { createTestDatabaseOwner } from './test-database.js';
import { fixture as fillFixture } from './plugin-fill-scenario-fixture.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';


const folder = mkdtempSync(join(tmpdir(), 'madarch-selected-agent-'));
mkdirSync(join(folder, 'madarch'));
mkdirSync(join(folder, 'templates'));
writeFileSync(join(folder, 'templates/summary.liquid'), '{{ title }}');
writeFolderManifest(folder, 'kinds:\n  probe.summary: {description: {en: A summary}, source: graph, derives-from: []}\n');
writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: selective-fixture\nname: selective fixture\n');
execFileSync('git', ['init', '-q', folder]);
execFileSync('git', ['-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'Fixture publication']);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function productWithPublication(productFolder: string) {
  const validated = validateProductManifests(productFolder);
  if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
  const owner = await createTestDatabaseOwner({ graphContract: writeContractOf(validated.value.manifest) });
  await publishValidatedManifests(owner, validated.value);
  const product = new KnowledgeProduct({ productFolder, storeRoot: join(folder, 'store'), fillQueued: true });
  Object.assign(product, { open: async () => owner });
  return { owner, product, async close() { await product.close(); await owner.close(); } };
}

test('a selected fill forwards agent and cap to the run without starting an adapter', async () => {
  const { product, close } = await productWithPublication(folder);
  try {
    const presses: Parameters<KnowledgeProduct['startFill']>[0][] = [];
    product.startFill = async press => {
      presses.push(press);
      return { started: true, runId: 'run-1', fill: { state: 'running', runId: 'run-1' } };
    };
    const part = createKnowledgePart({ json: (status, body) => Response.json(body, { status }), refused: (status, error) => ({ response: Response.json({ error }, { status }) }), errorLog: () => undefined }, product, () => []);
    const response = await operationRequest(part, new Request('http://wiki.test/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['probe.summary'], agent: 'scripted', tokenCap: 200 }) }));
    const body = await response.response.json();
    expect(response.response.status, JSON.stringify(body)).toBe(202);
    expect(body).toMatchObject({ runId: 'run-1', plan: { requestedKinds: ['probe.summary'] } });
    expect(presses).toEqual([{
      selected: ['probe.summary'], agent: 'scripted', tokenCap: 200, pluginsOnly: false, targetRevision: expect.any(String),
      targets: { kinds: ['probe.summary'], requested: ['probe.summary'], pluginsOnly: false },
    }]);
  } finally { await close(); }
});

test('the product refuses a disabled producer stage before queue acceptance', async () => {
  const { product: productFolder } = fillFixture('partitioned-repository');
  const workspace = join(productFolder, 'workspace.yaml');
  writeFileSync(workspace, readFileSync(workspace, 'utf8') + '\nfill:\n  stages:\n    plugin-turns:\n      enabled: false\n');
  const { product, close } = await productWithPublication(productFolder);
  try {
    const result = await product.startFill({ agent: null, targets: { kinds: ['File'] } });
    expect(result.started).toBe(false);
    if (result.started) throw new Error('the producer stage was disabled');
    expect(result.message).toContain('selected producer scenarios cannot run: plugin-turns is disabled; enable its producer stage');
  } finally { await close(); }
});

test('a publication during a press rebuilds the plan and explains the changed selection', async () => {
  const { product, owner, close } = await productWithPublication(folder);
  try {
    const prepare = product.resolveFillTargets.bind(product);
    product.resolveFillTargets = async (...args) => {
      const prepared = await prepare(...args);
      writeFolderManifest(folder, [
        'kinds:',
        '  probe.parent: {description: {en: A parent}, source: graph, derives-from: []}',
        '  probe.summary: {description: {en: A summary}, source: graph, derives-from: [probe.parent]}',
        '',
      ].join('\n'));
      const changed = validateProductManifests(folder);
      if (!changed.ok || changed.value === undefined) throw new Error(JSON.stringify(changed));
      await publishValidatedManifests(owner, changed.value);
      return prepared;
    };
    Object.assign(product, { runQueuedFill: async () => undefined });
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const { response } = await operationRequest(part, new Request('http://wiki.test/api/fill-runs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selected: ['probe.summary'], agent: null, pluginsOnly: true }),
    }));
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(202);
    expect(body).toMatchObject({
      fill: { message: expect.stringContaining('published again during preparation') },
      order: ['probe.parent', 'probe.summary'],
      plan: { requestedKinds: ['probe.summary'], added: [{ kind: 'probe.parent', neededBy: 'probe.summary' }] },
    });
    await product.settled();
  } finally {
    await close();
  }
});
