/**
 * A publication changes what a stored decision was judged against: an evidence kind's own schema, or the home entity the
 * start states in its own operation. Either change leaves a resolution outside the publication's declarations, so the
 * publication must re-judge it (madarch-47vw.8).
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { validateProductManifests, publishValidatedManifests, startupBinding, type ValidatedManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { reconcileDisputes, resolveDispute } from '../src/graph/disputes.js';
import { readDispute } from '../src/graph/dispute-read.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { registerSystemSource } from '../src/graph/system-installation.js';
import { activateGraphProducer, bindGraphProducer, type ProducerBinding } from '../src/graph/producer-binding.js';
import type { GraphContract } from '../src/graph/contract.js';

/**
 * A product whose home states a title and which declares a `proof` evidence kind: a publication can change that kind's
 * own schema, and the resolutions that cite retained proof of it must be judged again.
 */
function evidenceFixture(contentField: 'body' | 'alternate_body') {
  const folder = mkdtempSync(join(tmpdir(), 'alx2117-evidence-'));
  mkdirSync(join(folder, 'madarch'));
  mkdirSync(join(folder, 'templates'));
  writeFileSync(join(folder, 'templates', 'term.md'), '# Term');
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: stable-id\nname: A\n');
  writeFolderManifest(folder, `kinds:
  product:
    source: graph
    title: title
    key: [slug]
    fields:
      - { name: slug, type: text, producers: [start] }
      - { name: title, type: text, producers: [start] }
  proof:
    source: graph
    key: [digest]
    fields:
      - { name: digest, type: text, producers: [start] }
      - { name: body, type: text, producers: [start] }
      - { name: alternate_body, type: text, producers: [start] }
    evidence: { immutable: true, digestField: digest, contentField: ${contentField}, digestAlgorithm: sha256 }
`);
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'fixture']);
  const read = validateProductManifests(folder);
  if (!read.ok || read.value === undefined) throw new Error(JSON.stringify(read));
  return { folder, validated: read.value as ValidatedManifests, contract: writeContractOf(read.value.manifest) };
}

/** The home's title dispute as a reader judges it at now. */
async function homeTitleDispute(owner: DatabaseOwner, contract: GraphContract) {
  return await owner.transaction('snapshot', async tx => readDispute(tx, contract, await loadAssertions(tx, 'vertex', 'product', ['title']),
    { validAt: new Date().toISOString(), recordedAt: new Date().toISOString(), contexts: [1] }));
}

/** An author whose title disagrees with the start's, and whose resolutions cite retained proof. */
async function homeAuthor(owner: DatabaseOwner, contract: GraphContract): Promise<ProducerBinding> {
  const scope = await owner.transaction('write', async tx => (await startupBinding(tx, contract, 'home-scenario')).binding.productUid);
  const identity = await registerSystemSource(owner, contract, { type: 'plugin', installationKey: 'home-author', scope, version: '1' });
  const binding = bindGraphProducer(owner, contract, { principal: identity.principal,
    vertices: { product: ['title'], proof: ['digest', 'body', 'alternate_body'] }, edges: {}, actions: ['assert', 'retract-own', 'resolve'] });
  await owner.transaction('write', async tx => {
    await activateGraphProducer(tx, contract, binding);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'product', key: { slug: 'stable-id' }, values: { title: 'Author' }, producer: 'fixture', producerVersion: '1' }], removals: [] });
    await reconcileDisputes(tx, contract);
  });
  return binding;
}

/** The author's title answered with retained proof: the decision both cases start from. */
async function answerHomeTitle(owner: DatabaseOwner, contract: GraphContract, author: ProducerBinding): Promise<void> {
  const body = 'Retained evidence body';
  const digest = createHash('sha256').update(body).digest('hex');
  await owner.transaction('write', async tx => {
    await activateGraphProducer(tx, contract, author);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'proof', key: { digest }, values: { body, alternate_body: 'other retained bytes' }, producer: 'fixture', producerVersion: '1' }], removals: [] });
  });
  const question = await homeTitleDispute(owner, contract);
  expect(question?.state).toBe('OPEN');
  const chosen = (await owner.transaction('snapshot', async tx => loadAssertions(tx, 'vertex', 'product', ['title'])))
    .find(row => row.source === author.sourceUid && row.operation === 'assert')!;
  await owner.transaction('write', async tx => {
    await activateGraphProducer(tx, contract, author);
    await resolveDispute(tx, contract, author, { questionUid: question!.id, chosenAssertionUid: chosen.id, expectedCandidates: question!.candidates,
      rationale: 'Reviewed against the retained bytes', evidence: [{ target: { kind: 'proof', key: { digest } } }] });
  });
  expect((await homeTitleDispute(owner, contract))?.state).toBe('RESOLVED');
}

test('a publication that changes an evidence kind\'s schema re-judges the resolution that cites it', async () => {
  const { validated, contract } = evidenceFixture('body');
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated);
    const author = await homeAuthor(owner, contract);
    await answerHomeTitle(owner, contract, author);
    // The same declaration again: no schema changed, so the decision stands.
    expect(await publishValidatedManifests(owner, validated)).toBe(0);
    expect((await homeTitleDispute(owner, contract))?.state).toBe('RESOLVED');
    // The kind reads its content field elsewhere now, and the bytes retained there do not match the keyed digest.
    await publishValidatedManifests(owner, evidenceFixture('alternate_body').validated);
    expect((await homeTitleDispute(owner, contract))?.state).toBe('OPEN');
    expect((await owner.transaction('snapshot', async tx => loadAssertions(tx, 'vertex', 'product', ['title'])))
      .some(row => row.operation === 'retract' && row.property === 'title')).toBe(true);
  } finally { await owner.close(); }
}, 30_000);

test('a renamed product home reconciles the dispute its start operation wrote', async () => {
  const { folder, validated, contract } = evidenceFixture('body');
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated);
    const author = await homeAuthor(owner, contract);
    await answerHomeTitle(owner, contract, author);
    // The product is renamed: the start states the new name in its own operation, after the declarations published.
    writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: stable-id\nname: B\n');
    const renamed = validateProductManifests(folder);
    if (!renamed.ok || renamed.value === undefined) throw new Error(JSON.stringify(renamed));
    await publishValidatedManifests(owner, renamed.value);
    // The decided candidates are no longer the slot's: the old answer cannot stand.
    expect((await homeTitleDispute(owner, contract))?.state).toBe('OPEN');
    expect((await owner.transaction('snapshot', async tx => loadAssertions(tx, 'vertex', 'product', ['title'])))
      .some(row => row.operation === 'retract' && row.property === 'title')).toBe(true);
  } finally { await owner.close(); }
}, 30_000);
