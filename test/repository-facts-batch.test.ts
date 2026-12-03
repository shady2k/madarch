/**
 * Every repository's facts in one read (ALX-2081). The code records — the contains edges, the files, the directories —
 * belong to the product, not to one repository, so a product of two repositories read its whole file tree twice, once
 * per repository, on the path every page's frame takes. The batch answers each repository the same facts the single
 * read does, from one transaction.
 */
import { expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { bindsRepositoryRole, listRepositories, repositoryFacts, repositoryFactsAll } from '../src/graph/index.js';
import { repositoryCounts, repositoryPins } from '../src/graph/records.js';
import { readPublishedManifest } from '../src/graph/manifest-publication.js';
import { readStoreStamp } from '../src/graph/fill-state.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { GIT_KINDS } from '../src/fill/stages/git-contract.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { repositoryContract, repositoryEdgeReads, repositoryKindReads } from './repository-contract-fixture.js';
import { commitRef, createRecordOwner, fileRef, fixtureProducer, recordContractOf, recordGraph, repoRef } from './assertion-record-fixture.js';

/** A directory contains a file, so the fixture's contains edge may leave a repository or a directory (0039 item 1). */
const nested = { ...recordGraph, edge: recordGraph.edge.map(edge => edge.name === GIT_KINDS.contains
  ? { ...edge, from: [GIT_KINDS.repository, GIT_KINDS.directory], to: [GIT_KINDS.directory, GIT_KINDS.file] }
  : edge) };

/** An owner that counts the transactions opened on it: one read of all repositories opens one, one read each opens two. */
function counting(owner: DatabaseOwner): { owner: DatabaseOwner; transactions: () => number } {
  let count = 0;
  const wrapped = new Proxy(owner, {
    get(target, key, receiver) {
      if (key === 'transaction') {
        return async (...args: Parameters<DatabaseOwner['transaction']>): Promise<unknown> => {
          count += 1;
          return await (target.transaction as (...held: typeof args) => Promise<unknown>)(...args);
        };
      }
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as DatabaseOwner;
  return { owner: wrapped, transactions: () => count };
}

const file = (path: string) => ({ ...fileRef(path), values: { blob: 'b'.repeat(40), bytes: 1, form: 'text', lines: 1, language: 'TypeScript', languages: ['TypeScript'] }, ...fixtureProducer });
const directory = { kind: GIT_KINDS.directory, key: { path: 'src' } };
const head = commitRef('a'.repeat(40));
const previous = commitRef('b'.repeat(40));

/** Two repositories: the first holds a directory with a file in it, the second a file of its own. */
async function twoRepositories(includeHistory = false): Promise<DatabaseOwner> {
  const store = await createRecordOwner({ contract: nested });
  await store.transaction('write', tx => publishGraphDrafts(tx, nested, {
    vertices: [
      { ...repoRef('first'), values: { url: 'https://example.invalid/first', default_branch: 'main', tree_snapshot: 'tree-1', history_shallow: false }, ...fixtureProducer },
      { ...repoRef('second'), values: { url: 'https://example.invalid/second', default_branch: 'main', tree_snapshot: 'tree-1' }, ...fixtureProducer },
      { ...directory, ...fixtureProducer },
      file('src/a.ts'),
      file('src/b.ts'),
      ...(includeHistory ? [
        { ...head, values: { commit_date: '2026-01-03T04:05:06Z' }, ...fixtureProducer },
        { ...previous, ...fixtureProducer },
      ] : []),
    ],
    edges: [
      { kind: GIT_KINDS.contains, from: repoRef('first'), to: directory, ...fixtureProducer },
      { kind: GIT_KINDS.contains, from: directory, to: fileRef('src/a.ts'), ...fixtureProducer },
      { kind: GIT_KINDS.contains, from: repoRef('second'), to: fileRef('src/b.ts'), ...fixtureProducer },
      ...(includeHistory ? [
        { kind: GIT_KINDS.asIs, from: repoRef('first'), to: head, ...fixtureProducer },
        { kind: GIT_KINDS.history, from: repoRef('first'), to: head, values: { walk: 0 }, ...fixtureProducer },
        { kind: GIT_KINDS.history, from: repoRef('first'), to: previous, values: { walk: 1 }, ...fixtureProducer },
      ] : []),
    ],
    removals: [],
  }));
  return store;
}

test('a product of two repositories reads its code records once and states each repository as its own read does', async () => {
  const store = await twoRepositories(true);
  try {
    const once = counting(store);
    const all = await repositoryFactsAll(once.owner);
    expect(once.transactions()).toBe(1);
    expect(all.map(facts => facts.name)).toEqual(['first', 'second']);

    const each = counting(store);
    const first = await repositoryFacts(each.owner, 'first');
    const second = await repositoryFacts(each.owner, 'second');
    expect(each.transactions()).toBe(2);
    expect(all).toEqual([first!, second!]);
    // The counts are the repository's own contains tree: the second repository's file is not the first's.
    expect(first).toMatchObject({ fileCount: 1, directoryCount: 1, historyShallow: false, hasTree: true, url: 'https://example.invalid/first' });
    expect(second).toMatchObject({ fileCount: 1, directoryCount: 0, historyShallow: null, hasTree: true });
    expect(await repositoryCounts(store, 'first')).toEqual({files:1,folders:1,commits:2});
    expect(await repositoryCounts(store, 'second')).toEqual({files:1,folders:0,commits:0});
    expect(await repositoryCounts(store, 'missing')).toEqual({files:1,folders:1,commits:2});
    const manifest = await store.transaction('snapshot', tx => readPublishedManifest(tx));
    expect(manifest).toBeDefined();
    const pins = await repositoryPins(store, manifest!);
    expect(pins.map(pin => [pin.name, pin.commits])).toEqual([['first', 2], ['second', 0]]);
    expect(pins[0]).toMatchObject({head: head.key.hash, commit: head.key.hash, filledCommits: 2});
    const history = pins[0]!.historyWindow!;
    const counts = new Map(pins.map(pin => [Number(pin.scope), pin.commits]));
    const stamped = { stamp: await readStoreStamp(store), manifest: manifest!, history: { ...history, counts } };
    expect(await repositoryCounts(store, 'first', undefined, stamped)).toEqual({files:1,folders:1,commits:2});
    const expired = { ...stamped, history: { ...history, until: history.at, counts: new Map([[Number(pins[0]!.scope), 1]]) } };
    expect(await repositoryCounts(store, 'first', undefined, expired)).toEqual({files:1,folders:1,commits:2});
  } finally {
    await store.close();
  }
}, 30_000);

test('a product without a repository states no facts', async () => {
  const store = await createRecordOwner({ contract: nested });
  try {
    expect(await repositoryFactsAll(store)).toEqual([]);
  } finally {
    await store.close();
  }
}, 30_000);

test('a product that declares no repository kind states no repository rather than refusing the read', async () => {
  // A product of files and folders and no repository declares no `code.repository` kind at all, so it holds no repository
  // vertex and its read answers none instead of refusing by the manifest's own words (madarch-lr3x).
  const store = await createRecordOwner({ contract: nested, repositoryKind: false });
  try {
    expect(await listRepositories(store)).toEqual([]);
  } finally {
    await store.close();
  }
}, 30_000);

test('a product that declares a repository kind and binds no repository role reports the missing binding', async () => {
  // A product whose contract declares `code.repository` — disk writes one vertex per pin — and binds no `repository`
  // role holds repository vertices no role names. The read reports that rather than answering none (ALX-2319 review),
  // while the fill's finish asks `bindsRepositoryRole` and records no pin, so a fill that published every unit still
  // settles `succeeded` (madarch-lr3x, test/daemon-one-store.test.ts).
  const store = await createRecordOwner({ contract: nested, repositoryRole: false });
  try {
    expect(await bindsRepositoryRole(store)).toBe(false);
    await expect(listRepositories(store)).rejects.toThrow('semantic-bindings.repository is required by this read');
  } finally {
    await store.close();
  }
}, 30_000);

test('a product that binds the repository role to another kind reads its repositories', async () => {
  // A catalogue may name its repository kind otherwise than `code.repository` — a fixture's own kind, a product's own —
  // and bind the `repository` role to that name. The read follows the binding, not the engine's kind's name: the
  // product declares no `code.repository` at all and still holds repositories a reader opens (ALX-2319 review).
  const options = { contract: nested, repositoryKindName: 'fixture.repository' } as const;
  const store = await createRecordOwner(options);
  try {
    await store.transaction('write', tx => publishGraphDrafts(tx, recordContractOf(options), {
      vertices: [{ kind: 'fixture.repository', key: { name: 'fixture' }, values: { url: 'https://example.invalid/fixture', default_branch: 'main', tree_snapshot: 'tree-1' }, ...fixtureProducer }],
      edges: [],
      removals: [],
    }));
    expect(await bindsRepositoryRole(store)).toBe(true);
    expect((await listRepositories(store)).map(repository => repository.name)).toEqual(['fixture']);
  } finally {
    await store.close();
  }
}, 30_000);

test('the reader’s answer for every repository carries the page’s own addresses and counts', async () => {
  const store = await twoRepositories();
  try {
    const reader = new GraphReader(store, () => '', undefined, undefined, undefined, repositoryKindReads, repositoryEdgeReads, repositoryContract);
    const all = await reader.repositoryFactsAll();
    expect(all.map(facts => facts.id)).toEqual(['code.repository:first', 'code.repository:second']);
    expect(all[0]).toMatchObject({ name: 'first', counts: { files: 1, folders: 1 }, steps: { tree: true, history: false } });
    expect(await reader.repository('second')).toEqual(all[1]!);
  } finally {
    await store.close();
  }
}, 30_000);
