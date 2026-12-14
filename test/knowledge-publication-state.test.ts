import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { operationRequest } from './operation-request.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { manifestPublicationState, setManifestPublicationState, waitForManifestPublication } from '../src/product/manifest-publication-state.js';
import { fixture as fillFixture } from './plugin-fill-scenario-fixture.js';

const products: KnowledgeProduct[] = [];
const folders: string[] = [];
const owners: TestDatabaseOwner[] = [];
afterEach(async () => {
  for (const product of products.splice(0)) await product.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

afterAll(async () => {
  for (const owner of owners) await owner.close();
});

function fixture() {
  const work = mkdtempSync(join(tmpdir(), 'madarch-publication-'));
  folders.push(work);
  const { product: folder, home } = fillFixture('applicability');
  setManifestPublicationState(folder, { status: 'pending' });
  // These presses select a fixture adapter: admission sees the agent this fixture requires, but the queue spy
  // keeps publication tests from starting it. A launch would leave evidence and fail the assertion below.
  const launched = join(work, 'agent-launched');
  const adapter = join(work, 'claude-agent-acp');
  writeFileSync(adapter, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(launched)}, 'unexpected launch');
process.exit(1);
`);
  chmodSync(adapter, 0o700);
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: join(work, 'store'), fillQueued: true, env: { HOME: home, PATH: work } });
  products.push(product);
  const internals = product as unknown as { open(graphOnly?: boolean, publishedForPreparation?: boolean): Promise<TestDatabaseOwner>; runQueuedFill(): Promise<void> };
  const realOpen = internals.open.bind(product);
  const open = spyOn(internals, 'open').mockImplementation(async () => { throw new Error('unexpected store open'); });
  const queued = spyOn(internals, 'runQueuedFill').mockResolvedValue(undefined);
  return { folder, product, open, realOpen, queued, launched };
}

async function publishedOwner(folder: string): Promise<TestDatabaseOwner> {
  const validated = validateProductManifests(folder);
  if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
  const owner = await createTestDatabaseOwner({ graphContract: writeContractOf(validated.value.manifest) });
  owners.push(owner);
  await publishValidatedManifests(owner, validated.value);
  return owner;
}

async function fixtureWithPublishedCatalogue() {
  const current = fixture();
  const owner = await publishedOwner(current.folder);
  current.open.mockImplementation(async (graphOnly, allowPending) => {
    if (graphOnly === true && allowPending === true) return owner;
    throw new Error('unexpected store open');
  });
  return current;
}

test('readiness answers HTTP 200 in all catalogue states without opening an unfilled store', async () => {
  const { folder, product, open } = fixture();
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, product, () => []);
  const readStatus = async () => {
    const { response } = await part.status(new Request('http://wiki.test/api/status'));
    expect(response.status).toBe(200);
    return await response.json() as Awaited<ReturnType<KnowledgeProduct['status']>>;
  };
  const status = await readStatus();
  expect(status).toMatchObject({ publication: 'pending', manifest: 'not-filled', fill: { state: 'idle' }, filled: false, incomplete: false, kinds: [], groups: [], repositories: [], roles: {} });
  expect(status.product.id).toBeString();
  expect(status.bounds).toBeDefined();
  expect(status.writer).toBeDefined();
  unlinkSync(join(folder, 'madarch/catalog.yaml'));
  rmSync(join(folder, 'madarch/kinds'), { recursive: true });
  expect(await readStatus()).toMatchObject({ publication: 'pending', manifest: 'no-manifest' });
  setManifestPublicationState(folder, { status: 'failed', message: 'bad schema' });
  expect(await readStatus()).toMatchObject({ publication: 'failed', publicationMessage: 'bad schema', fill: { state: 'idle' } });
  expect(await product.startFill()).toMatchObject({ started: false, message: expect.stringContaining('bad schema') });
  setManifestPublicationState(folder, { status: 'published' });
  const ready = await readStatus();
  expect(ready).toMatchObject({ publication: 'published', manifest: 'no-manifest' });
  expect(ready.publicationMessage).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
});

test('pending publication does not bypass the declared plugin agent requirement', async () => {
  const { product, open, queued } = await fixtureWithPublishedCatalogue();
  expect(await product.startFill()).toMatchObject({ started: false, message: expect.stringContaining('to an agent, and none is chosen') });
  expect(open.mock.calls).toEqual([[true, true]]);
  expect(queued).not.toHaveBeenCalled();
});

test('one accepted fill waits for publication and dispatches through the existing queue once', async () => {
  const { folder, product, open, queued, launched } = await fixtureWithPublishedCatalogue();
  // A plan that runs the agent units carries the person's cap (madarch-64o5.63).
  expect(await product.startFill({ agent: 'claude-code', tokenCap: 1000 })).toMatchObject({ started: true, fill: { state: 'running' } });
  expect(await product.startFill()).toMatchObject({ started: false, message: 'a fill of this product is already running' });
  expect(open.mock.calls).toEqual([[true, true]]);
  expect(queued).not.toHaveBeenCalled();
  setManifestPublicationState(folder, { status: 'published' });
  await product.settled();
  expect(queued).toHaveBeenCalledTimes(1);
  expect(existsSync(launched)).toBe(false);
});

test('publication failure ends the waiting fill with diagnostics and never queues it', async () => {
  const { folder, product, open, queued } = await fixtureWithPublishedCatalogue();
  expect(await product.startFill({ agent: 'claude-code', tokenCap: 1000 })).toMatchObject({ started: true });
  setManifestPublicationState(folder, { status: 'failed', message: 'schema rejected' });
  await product.settled();
  expect(await product.status()).toMatchObject({ publication: 'failed', publicationMessage: 'schema rejected', fill: { state: 'failed', code: 'store', message: expect.stringContaining('schema rejected') } });
  expect(open.mock.calls).toEqual([[true, true]]);
  expect(queued).not.toHaveBeenCalled();
});

test('close cancels a waiting fill without waiting for daemon publication', async () => {
  const { product, queued } = await fixtureWithPublishedCatalogue();
  expect(await product.startFill({ agent: 'claude-code', tokenCap: 1000 })).toMatchObject({ started: true });
  const abort = spyOn(AbortController.prototype, 'abort');
  await product.close();
  expect(abort.mock.calls.some(([reason]) => reason instanceof Error && reason.message === 'the wiki is shutting down')).toBe(true);
  abort.mockRestore();
  await product.settled();
  expect(queued).not.toHaveBeenCalled();
});

test('publication wait settles on state transitions and supports cancellation', async () => {
  const folder = '/publication-promise-only';
  setManifestPublicationState(folder, { status: 'pending' });
  const abort = new AbortController();
  const waiting = waitForManifestPublication(folder);
  const cancelled = waitForManifestPublication(folder, abort.signal);
  const reason = new Error('the reader cancelled this request');
  abort.abort(reason);
  await expect(cancelled).rejects.toBe(reason);
  const alreadyCancelled = new AbortController();
  alreadyCancelled.abort();
  await expect(waitForManifestPublication(folder, alreadyCancelled.signal)).rejects.toBe(alreadyCancelled.signal.reason);
  setManifestPublicationState(folder, { status: 'published' });
  expect(await waiting).toEqual({ status: 'published' });
  expect(await waitForManifestPublication(folder)).toEqual({ status: 'published' });
});

test('the fill-plan route passes its request cancellation signal to the product', async () => {
  const { folder, product } = fixture();
  setManifestPublicationState(folder, { status: 'published' });
  writeFolderManifest(folder, 'kinds:\n  probe.summary: {description: {en: A summary}, source: graph, derives-from: []}\n');
  const planned = spyOn(product, 'fillPlan').mockResolvedValue({
    steps: [], runnableCount: 0, planningClosed: false,
    stepCounters: { total: 0, pending: 0, ready: 0, waiting: 0, running: 0, settled: 0 },
    planDigest: 'fixture', executor: { agent: null, model: null, reasoning: null },
    selectedKinds: ['probe.summary'], requestedKinds: ['probe.summary'], pluginsOnly: true,
    plugins: [], added: [], order: [], units: [], kinds: [], emptyKinds: [], needsAgent: [], errors: [], skipped: [],
  });
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, product, () => []);
  const controller = new AbortController();
  const request = new Request('http://wiki.test/api/fill-plans', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selected: ['probe.summary'], pluginsOnly: true }), signal: controller.signal,
  });
  expect((await operationRequest(part, request)).response.status).toBe(200);
  expect(planned).toHaveBeenCalledWith(['probe.summary'], true, request.signal, undefined, {});
});

test('aborting a fill-plan request cancels a publication wait without opening the store', async () => {
  const { folder, product, open } = fixture();
  writeFolderManifest(folder, 'kinds:\n  probe.summary: {description: {en: A summary}, source: graph, derives-from: []}\n');
  setManifestPublicationState(folder, { status: 'published' });
  const prepare = product.fillPlan.bind(product);
  let entered!: () => void;
  const planning = new Promise<void>(resolve => { entered = resolve; });
  // Publication can become pending after the HTTP guard and before the product's read.
  spyOn(product, 'fillPlan').mockImplementation((selected, pluginsOnly, signal, vertex, options) => {
    setManifestPublicationState(folder, { status: 'pending' });
    entered();
    return prepare(selected, pluginsOnly, signal, vertex, options);
  });
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, product, () => []);
  const controller = new AbortController();
  const response = operationRequest(part, new Request('http://wiki.test/api/fill-plans', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selected: ['probe.summary'], pluginsOnly: true }), signal: controller.signal,
  }));
  await planning;
  controller.abort(new Error('the reader cancelled the plan'));
  const cancelledBeforePublication = await Promise.race([
    response.then(() => true), delay(100).then(() => false),
  ]);
  // Release even a broken wait so a missing signal fails rather than leaving a pending test.
  setManifestPublicationState(folder, { status: 'published' });
  expect((await response).response.status).toBe(500);
  expect(cancelledBeforePublication).toBe(true);
  expect(open).not.toHaveBeenCalled();
});

async function selectedPress() {
  const { folder, product, open, realOpen } = fixture();
  writeFolderManifest(folder, 'kinds:\n  probe.summary: {description: {en: A summary}, source: graph, derives-from: []}\n');
  const owner = await publishedOwner(folder);
  open.mockImplementation(async () => {
    if (manifestPublicationState(folder)?.status !== 'published') return await realOpen();
    return owner;
  });
  const started = spyOn(product, 'startFill').mockResolvedValue({ started: true, runId: 'publication-run', fill: { state: 'running' } } as Awaited<ReturnType<KnowledgeProduct['startFill']>>);
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, product, () => []);
  const controller = new AbortController();
  const press = () => operationRequest(part, new Request('http://wiki.test/api/fill-runs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selected: ['probe.summary'], pluginsOnly: true }), signal: controller.signal,
  }));
  return { folder, product, open, started, controller, press };
}

test('a selected fill press waits for publication before opening the store and answers 202', async () => {
  const { folder, open, started, press } = await selectedPress();
  let answered = false;
  const response = press().then(answer => { answered = true; return answer.response; });
  await delay(10);
  expect(answered).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  setManifestPublicationState(folder, { status: 'published' });
  expect((await response).status).toBe(202);
  expect(open).toHaveBeenCalledTimes(1);
  expect(started).toHaveBeenCalledTimes(1);
});

test('aborting a selected fill request ends its publication wait without opening or starting', async () => {
  const { folder, open, started, controller, press } = await selectedPress();
  const response = press();
  await delay(10);
  expect(open).not.toHaveBeenCalled();
  controller.abort();
  expect((await response).response.status).toBe(500);
  setManifestPublicationState(folder, { status: 'published' });
  await delay(0);
  expect(open).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
});

test('a selected fill waiting on failed publication answers the same diagnostic as open', async () => {
  const { folder, open, started, press } = await selectedPress();
  const response = press();
  await delay(10);
  expect(open).not.toHaveBeenCalled();
  setManifestPublicationState(folder, { status: 'failed', message: 'schema rejected' });
  const answer = (await response).response;
  expect(answer.status).toBe(503);
  expect((await answer.json()).error.message).toBe('The catalogue could not be published: schema rejected');
  expect(open).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
});
