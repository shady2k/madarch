import { startBrowserServer as startServer, issueCliToken } from './browser-session.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leaseStoreCluster } from '../src/adapters/database-owner.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { parseBeadsExport } from '../src/product/beads-export.js';

import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';
import { makeTestServerNonDurable } from './run-postgres.js';

test('beads import reconciles PostgreSQL, preserves provenance and isolates refusals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-import-'));
  const home = join(root, 'products');
  mkdirSync(home);
  const path = join(root, 'issues.jsonl');
  const fixtureRows = readFileSync(new URL('./fixtures/tracker-import/issues.jsonl', import.meta.url), 'utf8')
    .trimEnd().split('\n').map(line => JSON.parse(line));
  const sourceCreated = '2026-01-01T00:00:00.502079276Z';
  const sourceUpdated = '2026-01-02T00:00:00.267999980Z';
  const closeReason = 'Kept the literal [[uid:legacy-task]] from the source.';
  Object.assign(fixtureRows[0], { created_at: sourceCreated, updated_at: sourceUpdated });
  fixtureRows[0].comments[0].id = 5109;
  fixtureRows[1].close_reason = closeReason;
  const fixture = fixtureRows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const env = gitEnv(SAMPLE_IDENTITY);
  const template = {
    ...starterTemplateOf('everything')!, id: 'import-test',
    kinds: ['task', 'native-task', 'feature', 'comment', 'external-reference', 'work-reservation', 'work-order-exception', 'person'],
  };
  const draft = createDraft({ home, name: 'import-demo', template: template.id, templates: [template], gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
  const folder = draft.folder;
  const close = await retainTestStorePreparationOwner();
  const storeRoot = knowledgeRootOf(home);
  const openProduct = () => new KnowledgeProduct({ productFolder: folder, storeRoot, env });
  const product = openProduct();
  function runImport(client = product) {
    return client.importBeads(path, parseBeadsExport(readFileSync(path)));
  }
  const count = (number: number) => ({ inFile: number, inStore: number, skipped: 0, unmapped: 0 });
  const store = await leaseStoreCluster(storeDatabasePath(productStoreFolder(folder, storeRoot)));
  try {
    await makeTestServerNonDurable(store.ref);
    writeFileSync(path, fixture);
    const first = await runImport();
    const relations = { 'parent-child': count(1), blocks: count(1), related: count(1), 'discovered-from': count(1) };
    expect(Object.keys(first.relations)).toEqual(['blocks', 'discovered-from', 'parent-child', 'related']);
    expect(first).toMatchObject({
      ok: true, tasks: { ...count(4), created: 4, updated: 0 }, comments: { ...count(1), created: 1 },
      links: count(4), relations, diagnostics: [],
    });
    const ready = await product.listWork({ ready: true });
    expect(ready).toMatchObject([{ title: 'Child', ready: true }]);
    const child = ready[0]!;
    expect(await product.listWork({ details: true })).toEqual(expect.arrayContaining([
      expect.objectContaining({
        uid: child.uid,
        values: expect.objectContaining({
          source_created_at: '2026-01-01T00:00:00.502Z', source_updated_at: '2026-01-02T00:00:00.267Z',
        }),
        externalReferences: [{ system: 'beads', externalId: 'demo-child' }],
        comments: [expect.objectContaining({ externalReferences: [{ system: 'beads:comment', externalId: '5109' }] })],
      }),
      expect.objectContaining({ title: 'Parent', values: expect.objectContaining({ close_reason: closeReason }) }),
    ]));
    const replay = openProduct();
    const trace = openTrace({ store: join(root, 'trace'), runId: 'import-replay' });
    const repeated = await runInTrace(trace, () => runImport(replay)).finally(async () => {
      closeTrace(trace);
      await replay.close();
    });
    const transactions = readFileSync(trace.file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(span => span.name === 'db.transaction')
      .map(span => span.attributes.find((attribute: { key: string }) => attribute.key === 'db.kind')?.value.stringValue);
    expect(transactions).toContain('snapshot');
    expect(transactions).not.toContain('write');
    expect(repeated).toMatchObject({
      ok: true, tasks: { ...count(4), created: 0, updated: 0 }, comments: { ...count(1), created: 0, updated: 0 },
      links: { ...count(4), created: 0 }, relations, diagnostics: [],
    });
    const rows = fixture.trimEnd().split('\n').map(line => JSON.parse(line));
    rows[0].title = 'Renamed';
    rows[0].description = 'Edited description';
    rows[1].dependencies = [{ depends_on_id: 'demo-child', type: 'parent-child' }];
    const sourceComment = rows[0].comments[0];
    // PostgreSQL refuses NUL in the graph writer after the batch has begun to write.
    rows[0].comments.push(...['Before', 'Invalid\0text', 'After'].map((text, index) =>
      ({ ...sourceComment, id: index + 2, text })));
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n' +
      '{"id":"unknown-status","title":"Bad status","status":"unknown","priority":1,"issue_type":"task"}\n' +
      '{"id":"unknown-type","title":"Bad type","status":"open","priority":1,"issue_type":"unknown"}\n' +
      '{"id":"bad-priority","title":"Bad priority","status":"open","priority":9,"issue_type":"task"}\n' +
      '{"id":"later","title":"Later","status":"open","priority":2,"issue_type":"task","dependencies":[{"depends_on_id":"missing","type":"related"}]}\n');
    const partial = await runImport();
    expect(partial).toMatchObject({ ok: false,
      tasks: { inFile: 8, inStore: 5, skipped: 0, unmapped: 3, created: 1, updated: 1 },
      comments: { inFile: 4, inStore: 3, skipped: 1, unmapped: 0, created: 2, updated: 0 },
      links: { inFile: 6, inStore: 4, skipped: 2, unmapped: 0 },
    });
    const diagnostics = partial.diagnostics.join('\n');
    expect(diagnostics).toMatch(/:1: comment 3: .*(?:Unicode escape sequence|u0000)/iu);
    expect(diagnostics).toMatch(/:2: .*would create a cycle/u);
    for (const line of [5, 6, 7, 8]) expect(diagnostics).toContain(`${path}:${line}: `);
    const renamed = (await product.workView(child.uid)).item!;
    expect(renamed).toMatchObject({
      title: 'Renamed', ready: true, parentItem: { title: 'Parent' }, blockedBy: [{ title: 'Removed', status: 'tombstone' }],
      request: { text: '  Original request\n' },
      values: { description: 'Edited description', labels: ['migration'], issue_type: 'bug' },
    });
    expect(renamed.comments).toContainEqual(expect.objectContaining({
      authorName: 'external-agent:worker@example.test', text: '  Source comment\n',
    }));
    expect(renamed.comments.map((comment: { text: string }) => comment.text).sort())
      .toEqual(['  Source comment\n', 'After', 'Before']);

    const checkout = join(root, 'checkout');
    mkdirSync(checkout);
    writeFileSync(join(checkout, 'workspace.yaml'), readFileSync(join(folder, 'workspace.yaml')));
    const git = Bun.spawnSync(['git', 'init', '-q'], { cwd: checkout, env });
    expect(git.exitCode, git.stderr.toString()).toBe(0);
    const app = join(root, 'app');
    mkdirSync(app);
    writeFileSync(join(app, 'index.html'), '<!doctype html>');
    const server = await startServer({ productHome: home, appFolder: app, knowledgeRoot: storeRoot, port: 0, env, fillProcess: false, log: () => {} });
    try {
      const token = await issueCliToken(server.url, home);
      const write = Bun.spawn([process.execPath, new URL('../scripts/madarch.ts', import.meta.url).pathname,
        'work', 'comment', child.uid, '--api-url', `${server.url}/products/import-demo`, '--json'], {
        cwd: checkout, env: { ...process.env, ...env, MADARCH_TOKEN: token }, stdin: new Blob(['A note from a checkout']), stderr: 'pipe',
      });
      const [exit, error] = await Promise.all([write.exited, new Response(write.stderr).text()]);
      expect(exit, error).toBe(0);
      expect((await product.workView(child.uid)).item?.comments).toContainEqual(expect.objectContaining({ text: 'A note from a checkout' }));
    } finally {
      await server.stop();
    }
  } finally {
    await product.close();
    await close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
