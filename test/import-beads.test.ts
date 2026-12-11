import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leaseStoreCluster } from '../src/adapters/database-owner.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { workCommand } from '../src/product/work-cli.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';
import { makeTestServerNonDurable } from './run-postgres.js';

test('beads import reconciles PostgreSQL, preserves provenance and isolates refusals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tracker-import-'));
  const home = join(root, 'products');
  mkdirSync(home);
  const path = join(root, 'issues.jsonl');
  const fixture = readFileSync(new URL('./fixtures/tracker-import/issues.jsonl', import.meta.url), 'utf8');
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
  async function run(args: string[], expected = 0, json = true, client = product) {
    const lines: string[] = [];
    const errors: string[] = [];
    const status = await workCommand([...args, '--home', home, '--product', folder, ...(json ? ['--json'] : [])], {
      product: client, readExport: readFile, output: line => lines.push(line), error: line => errors.push(line),
    });
    expect(status, [...errors, ...lines].join('\n')).toBe(expected);
    expect(lines, errors.join('\n')).toHaveLength(1);
    return json ? JSON.parse(lines[0]!) : lines[0]!;
  }
  const count = (number: number) => ({ inFile: number, inStore: number, skipped: 0, unmapped: 0 });
  const imported = ['import-beads', path];
  const store = await leaseStoreCluster(storeDatabasePath(productStoreFolder(folder, storeRoot)));
  try {
    await makeTestServerNonDurable(store.ref);
    writeFileSync(path, fixture);
    const first = await run(imported);
    const relations = { 'parent-child': count(1), blocks: count(1), related: count(1), 'discovered-from': count(1) };
    expect(Object.keys(first.relations)).toEqual(['blocks', 'discovered-from', 'parent-child', 'related']);
    expect(first).toMatchObject({
      ok: true, tasks: { ...count(4), created: 4, updated: 0 }, comments: { ...count(1), created: 1 },
      links: count(4), relations, diagnostics: [],
    });
    const ready = await run(['ready']);
    expect(ready).toMatchObject([{ title: 'Child', ready: true }]);
    const child = ready[0];
    const replay = openProduct();
    const trace = openTrace({ store: join(root, 'trace'), runId: 'import-replay' });
    const repeated = await runInTrace(trace, () => run(imported, 0, true, replay)).finally(async () => {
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
    const partial = await run(imported, 2, false);
    expect(partial).toContain('Tasks: 8 in file, 5 in store, 0 skipped, 3 unmapped, 1 created, 1 updated');
    expect(partial).toContain('Comments: 4 in file, 3 in store, 1 skipped, 0 unmapped, 2 created, 0 updated');
    expect(partial).toContain('Links: 6 in file, 4 in store, 2 skipped, 0 unmapped');
    expect(partial).toMatch(/:1: comment 3: .*(?:Unicode escape sequence|u0000)/iu);
    expect(partial).toMatch(/:2: .*would create a cycle/u);
    for (const line of [5, 6, 7, 8]) expect(partial).toContain(`${path}:${line}: `);
    const renamed = await run(['show', child.uid]);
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
  } finally {
    await product.close();
    await close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
