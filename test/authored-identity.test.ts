import { afterAll, beforeAll, expect, test } from 'bun:test';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { callProductTool, agentSource } from './product-command-fixture.js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../src/server/http.js';
import { activateTestProduct, retainTestStorePreparationOwner } from './prepared-server.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { installSystemSources } from '../src/graph/system-installation.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { authoredEnv, authoredFixture, recordAuthoredFixtureFill } from './authored-fixture.js';

let work: string;
let server: StartedServer;
let home: string;
let folder: string;
let closePreparationOwner: (() => Promise<void>) | undefined;
const authorEnv = { ...authoredEnv, GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined };
const privateEmail = 'private-author@example.test';

function configureAuthor(name: string): void {
  execFileSync('git', ['config', '--local', 'user.name', name], { cwd: folder, env: authorEnv });
  execFileSync('git', ['config', '--local', 'user.email', privateEmail], { cwd: folder, env: authorEnv });
}

beforeAll(async () => {
  closePreparationOwner = await retainTestStorePreparationOwner();
  work = mkdtempSync(join(tmpdir(), 'authored-http-'));
  home = join(work, 'products');
  folder = await authoredFixture(home);
  configureAuthor('Acceptance Person');
  await activateTestProduct(folder, home);
  const app = join(work, 'app');
  mkdirSync(app); writeFileSync(join(app, 'index.html'), '<!doctype html><title>Fixture</title>');
  server = await startServer({ productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env: authorEnv, log: () => {} });
}, 60_000);

afterAll(async () => {
  try { await server?.stop(); } finally {
    try { await closePreparationOwner?.(); } finally {
      if (work) rmSync(work, { recursive: true, force: true });
    }
  }
});

async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${server.url}/products/authored/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  expect(response.status).toBe(200);
  const result = await response.json() as { data: T; errors?: unknown };
  expect(result.errors, JSON.stringify(result.errors)).toBeUndefined();
  return result.data;
}

interface Identity { readonly id: string; readonly label: string }
interface Journal {
  readonly entity: { readonly details: readonly {
    readonly name: string;
    readonly assertions: readonly { readonly selected: boolean; readonly source: Identity; readonly author: Identity }[];
  }[] };
}

const journalQuery = `query ($id: ID!) {
  entity(id: $id) { details { name assertions { selected source { id label } author { id label } } } }
}`;

test('local authors and the agent writer journal the configured person under one durable author ID', async () => {
  await graphql('{ allNote(first: 1) { totalCount } }');
  const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))), connectOnly: true });
  const oldLabel = 'fixture-machine-login';
  try {
    const contract = await readPinnedGraphContract(folder);
    await recordAuthoredFixtureFill(owner, contract);
    const { person } = await installSystemSources(owner, contract);
    await owner.transaction('write', async (tx) => {
      const installed = await startupBinding(tx, contract, 'system-installation');
      await publishGraphDrafts(tx, installed.contract, { vertices: [{
        kind: 'person', uid: person.uid, key: {}, values: { label: oldLabel, version: '1' }, producer: 'system', producerVersion: '1',
      }], removals: [] });
    });
    const personQuery = `query ($id: ID!) { entity(id: $id) { id label } }`;
    expect(await graphql<{ entity: Identity }>(personQuery, { id: person.uid })).toEqual({ entity: { id: person.uid, label: 'person' } });

    const local = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env: authorEnv });
    let createdUid: string;
    const wikiAuthor = { id: person.uid, label: 'Acceptance Person' };
    const renamedAuthor = { id: person.uid, label: 'Renamed Person' };
    try {
      const created = await local.authored('create', 'note', { values: { title: 'From the local author' } });
      expect(created.author).toEqual(wikiAuthor);
      createdUid = created.entity!.uid;
      const wiki = await graphql<Journal>(journalQuery, { id: createdUid });
      expect(wiki.entity.details).toContainEqual({ name: 'title', assertions: [{ selected: true, source: wikiAuthor, author: wikiAuthor }] });
      configureAuthor('Renamed Person');
      const changed = await local.authored('update', 'note', { uid: createdUid, values: { title: 'From the renamed local author' } });
      expect(changed.author).toEqual(renamedAuthor);
      expect(JSON.stringify(changed)).not.toContain(privateEmail);
    } finally {
      await local.close();
    }
    const journal = await graphql<Journal>(journalQuery, { id: createdUid });
    const title = journal.entity.details.find((detail) => detail.name === 'title');
    expect(title?.assertions).toEqual([
      { selected: true, source: renamedAuthor, author: renamedAuthor },
      { selected: false, source: renamedAuthor, author: renamedAuthor },
    ]);

    const snapshots = await graphql<{ allSystemContentSnapshot: { edges: { node: { id: string } }[] } }>('{ allSystemContentSnapshot(first: 1) { edges { node { id } } } }');
    const snapshot = snapshots.allSystemContentSnapshot.edges[0]?.node.id;
    expect(snapshot).toEqual(expect.any(String));
    const noteId = randomUUID();
    const supports = [{ target: { kind: 'system.content-snapshot', uid: snapshot, key: {} } }];
    const product = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env: authorEnv });
    try {
      const binding = await product.provisionAgentBinding('identity-fixture');
      const submitted = await callProductTool(product, { ...agentSource('fixture-client', 'identity-fixture'), operationId: 'publish-note' }, 'put_entity', {
        kind: 'note', id: noteId, values: { title: 'From the agent' }, evidence: supports,
      }, binding);
      expect(submitted.isError, JSON.stringify(submitted.answer)).toBe(false);
    } finally {
      await product.close();
    }
    const data = await graphql<Journal>(journalQuery, { id: noteId });
    const agent = data.entity.details.find((detail) => detail.name === 'title')?.assertions[0];
    expect(agent).toEqual({ selected: true, source: { id: expect.any(String), label: 'Local graph agent' }, author: renamedAuthor });
    expect(agent?.source.id).not.toBe(agent?.author.id);
    expect(JSON.stringify([journal, data])).not.toContain(oldLabel);
    expect(JSON.stringify([journal, data])).not.toContain(privateEmail);

    await installSystemSources(owner, contract);
    await owner.transaction('snapshot', async (tx) => {
      const { rows: [node] } = await tx.query<{ id: number }>('SELECT id FROM node WHERE uid = $1::uuid', [person.uid]);
      const labels = await loadAssertions(tx, 'vertex', 'person', ['label'], [Number(node!.id)]);
      expect(labels.map(({ value }) => value).sort()).toEqual(['Acceptance Person', 'Renamed Person', oldLabel]);
    });
    expect(await graphql<{ entity: Identity }>(personQuery, { id: person.uid })).toEqual({ entity: renamedAuthor });
  } finally {
    await owner.close();
  }
}, 30_000);
