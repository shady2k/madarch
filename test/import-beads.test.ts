import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf } from '../src/product/store.js';
import { workCommand } from '../src/product/work-cli.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { prepareTestProduct } from './prepared-server.js';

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
  const close = await prepareTestProduct(folder, home);
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env });
  async function run(args: string[], expected = 0, json = true) {
    const lines: string[] = [];
    const errors: string[] = [];
    const status = await workCommand([...args, '--home', home, '--product', folder, ...(json ? ['--json'] : [])], {
      product, readExport: readFile, output: line => lines.push(line), error: line => errors.push(line),
    });
    expect(status, [...errors, ...lines].join('\n')).toBe(expected);
    expect(lines, errors.join('\n')).toHaveLength(1);
    return json ? JSON.parse(lines[0]!) : lines[0]!;
  }
  const count = (number: number) => ({ inFile: number, inStore: number, skipped: 0, unmapped: 0 });
  const imported = ['import-beads', path];
  try {
    writeFileSync(path, fixture);
    const first = await run(imported);
    const relations = { 'parent-child': count(1), blocks: count(1), related: count(1), 'discovered-from': count(1) };
    expect(first).toMatchObject({
      ok: true, tasks: { ...count(4), created: 4, updated: 0 }, comments: { ...count(1), created: 1 },
      links: count(4), relations, diagnostics: [],
    });
    const items = await run(['list', '--details']);
    const child = items.find((item: { title: string }) => item.title === 'Child');
    const parent = items.find((item: { title: string }) => item.title === 'Parent');
    const removed = items.find((item: { title: string }) => item.title === 'Removed');
    const detail = await run(['show', child.uid]);
    expect(detail).toMatchObject({
      ready: false, parentItem: { uid: parent.uid }, blockedBy: [{ uid: removed.uid }],
      request: { text: '  Original request\n' },
      comments: [{ authorName: 'external-agent:worker@example.test', text: '  Source comment\n' }],
      values: { labels: ['migration'], issue_type: 'bug' },
    });
    expect(await run(['ready'])).toEqual([]);
    expect(await run(imported)).toMatchObject({
      ok: true, tasks: { ...count(4), created: 0, updated: 0 }, comments: { ...count(1), created: 0, updated: 0 },
      links: { ...count(4), created: 0 }, relations, diagnostics: [],
    });
    expect(await run(['list', '--details'])).toEqual(items);
    expect(await run(['show', child.uid])).toEqual(detail);
    expect(await run(imported, 0, false)).toContain('Tasks: 4 in file, 4 in store');

    const cyclic = fixture.replace('"close_reason":"Shipped"', '"close_reason":"Shipped","dependencies":[{"depends_on_id":"demo-child","type":"parent-child"}]');
    writeFileSync(path, cyclic.replace('"Child"', '"Renamed"') +
      '{"id":"unknown-status","title":"Bad status","status":"unknown","priority":1,"issue_type":"task"}\n' +
      '{"id":"unknown-type","title":"Bad type","status":"open","priority":1,"issue_type":"unknown"}\n' +
      '{"id":"bad-priority","title":"Bad priority","status":"open","priority":9,"issue_type":"task"}\n' +
      '{"id":"later","title":"Later","status":"open","priority":2,"issue_type":"task","dependencies":[{"depends_on_id":"missing","type":"related"}]}\n');
    const partial = await run(imported, 2);
    expect(partial).toMatchObject({
      ok: false, tasks: { inFile: 8, inStore: 5, created: 1, updated: 1, skipped: 0, unmapped: 3 },
      links: { inFile: 6, inStore: 4, skipped: 2, unmapped: 0 },
    });
    expect(partial.diagnostics).toEqual(expect.arrayContaining([
      expect.stringMatching(/:2: .*would create a cycle/u),
      expect.stringContaining(`${path}:5: `), expect.stringContaining(`${path}:6: `),
      expect.stringContaining(`${path}:7: `), expect.stringContaining(`${path}:8: `),
    ]));
    const renamed = await run(['show', child.uid]);
    expect(renamed).toMatchObject({ title: 'Renamed', request: detail.request, comments: detail.comments });
  } finally {
    await product.close();
    await close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
