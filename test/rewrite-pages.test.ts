/**
 * «Rewrite the pages» (ALX-3181): a fill may refuse to start — no adapter of the chosen agent on this machine, no code
 * repository to read — and the pages the agent wrote are still the reader's until the fill that writes them again is
 * admitted. A refusal leaves every page of the product exactly as it was.
 */
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { FakeGraph } from './fake-graph.js';

/**
 * A page kind the fixture declares: one that holds a body, the file it is written in and its producer. The starter
 * catalogue names no Markdown page kind (madarch-64o5.109), so a product that keeps pages declares its own.
 */
const NOTE_KIND = `id: fixture.note
purpose: understand
audience: [product, analyst, developer]
definition: A note is a piece of text the product keeps for its readers, such as a page about one part of it.
sources:
- https://arc42.org/overview
acquisition:
- conversation
- agent-from-graph
relation-constraints:
  out: []
  in: []
template-policy: page
source: graph
fields:
- name: body
  type: text
  producers:
  - agent
- name: file
  type: text
  producers:
  - agent
- name: producer
  type: text
  nullable: true
  producers:
  - agent
key:
- file
labels:
  en:
    one: Note
    many: Notes
  ru:
    one: Заметка
    many: Заметки
description:
  en: A note is a piece of text the product keeps for its readers, with the file it stands in.
  ru: Заметка — текст, который продукт хранит для своих читателей, вместе с файлом, в котором она стоит.
`;

const PAGE = '# A page the agent wrote\n\nIts every byte matters.\n';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/** A product holding one page the agent wrote, and a chosen agent the machine may or may not have an adapter for. */
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'madarch-rewrite-pages-')); folders.push(root);
  const product = join(root, 'product'); const store = join(root, 'sample');
  mkdirSync(product, { recursive: true }); mkdirSync(join(product, 'docs'), { recursive: true }); mkdirSync(store, { recursive: true });
  seedStarterSet(product);
  const file = 'docs/product.md';
  writeFileSync(join(product, file), PAGE);
  mkdirSync(join(product, 'madarch/kinds/documentation/document'), { recursive: true });
  writeFileSync(join(product, 'madarch/kinds/documentation/document/note.yaml'), NOTE_KIND);
  const graph = new FakeGraph();
  graph.add('note:sample', 'note', 'Sample', { body: PAGE, file, producer: 'agent' });
  const read = await readKinds(product);
  if (!read.present) throw new Error('the fixture manifest is absent');
  // The agent the reader chose for this product: the store's settings name it, and starting a fill reads that choice.
  writeFileSync(join(store, 'writer.json'), `${JSON.stringify({ agent: 'claude-code' })}\n`);
  return { root, product, store, graph, manifest: read.manifest, file };
}

/**
 * The product as its own methods see it: the graph, the store and the manifests are the fixture's, and nothing is read
 * from a database. Everything the rewrite itself does is the real method.
 */
function wired(f: Awaited<ReturnType<typeof fixture>>): KnowledgeProduct {
  return Object.assign(Object.create(KnowledgeProduct.prototype) as KnowledgeProduct, {
    options: { productFolder: f.product, storeRoot: f.root },
    // The product the manifest reader would answer: it links no code repository, so no fill of it could start here.
    product: () => ({ name: 'sample', id: 'sample', folder: f.product, repos: [] }),
    storeFolder: () => f.store,
    graphAndManifest: async () => ({ graph: f.graph.reader(), manifest: f.manifest }),
    notify: () => undefined,
  });
}

test('a rewrite whose fill is not admitted keeps every page byte for byte', async () => {
  const f = await fixture();
  const before = readFileSync(join(f.product, f.file));
  const done = await wired(f).rewritePages();
  expect(done.ok).toBe(false);
  expect(existsSync(join(f.product, f.file)), 'the page the agent wrote was removed before the fill was admitted').toBe(true);
  expect(readFileSync(join(f.product, f.file))).toEqual(before);
  expect(done.ok ? '' : done.message).toContain('did not start');
  // The refusal says what it did to the reader's pages: nothing was removed.
  expect(done.ok ? '' : done.message).toContain('nothing was removed');
});

test('POST /api/rewrite-pages answers the refusal and the pages stay', async () => {
  const f = await fixture();
  const before = readFileSync(join(f.product, f.file));
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, wired(f), () => []);
  const answer = await part.rewritePages(new Request('http://wiki.test/api/rewrite-pages', { method: 'POST' }));
  expect(answer.response.status).toBe(409);
  expect(await answer.response.json()).toMatchObject({ error: { message: expect.stringContaining('nothing was removed') } });
  expect(existsSync(join(f.product, f.file))).toBe(true);
  expect(readFileSync(join(f.product, f.file))).toEqual(before);
});

test('a rewrite whose fill starts removes the pages the agent wrote', async () => {
  const f = await fixture();
  const product = Object.assign(wired(f), {
    startFill: async () => ({ started: true, runId: 'fill-fixture', fill: { state: 'running' } }),
  });
  const done = await product.rewritePages();
  expect(done.ok).toBe(true);
  expect(done.ok ? done.plan.agentPages : []).toEqual([f.file]);
  expect(existsSync(join(f.product, f.file))).toBe(false);
});
