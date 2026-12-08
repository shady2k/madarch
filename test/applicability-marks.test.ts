/**
 * Applicability marks and their cascade read the mark, kind and link sets once at a boundary and write
 * in batches (madarch-59r08): a pass of M marks and K dependents costs what one mark and one dependent
 * cost. The answers stay the mark's own: a rival producer adds a rival statement and never overwrites
 * the first, an ancestor chain cites the exact ancestor assertion, and a positive observation cites the
 * kind's existence assertion for its own source whatever pass wrote it.
 *
 * One catalogue answers every case — the store builds its schema from the contract, so a second kind
 * set would pay for a second schema and measure nothing (the reason the SQL-budget fixtures share one
 * product too).
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphContract } from '../src/graph/contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { publishValidatedManifests, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import {
  assertApplicability, assertApplicabilities, assertProducedApplicability, cascadeApplicability, storedApplicability,
  type ApplicabilitySnapshot, type KindApplicability, type MarkObservation,
} from '../src/graph/applicability.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import { sha256Hex } from '../src/graph/digest.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { countStatements } from './sql-statements.js';

const PRODUCER = 'fixture-producer';

/** A kind the pinned tree answers for: the profile marks it, and the cascade derives the kinds below it. */
function markedKind(name: string, dependencies: readonly string[] = []): string {
  return `  ${name}:\n    source: graph\n    applicability: {dependencies: [${dependencies.join(', ')}], markers: ['**/*.ts']}`;
}

/** A kind the fixture's producer fills with named instances, so a positive observation has a subject to cite. */
function producedKind(name: string): string {
  return `  ${name}:\n    source: graph\n    applicability: {dependencies: [], markers: ['**/*.md']}\n    key: [name]\n    fields:\n      - { name: name, type: text, producers: [${PRODUCER}] }`;
}

/**
 * The one catalogue every case reads: a root with six dependents and a two-level chain below it, a seven-level
 * chain of its own, five kinds the profile marks in one batch, and two kinds the fixture's producer fills.
 */
const CATALOGUE = `kinds:
${markedKind('root')}
${Array.from({ length: 6 }, (_, index) => markedKind(`dependent-${String(index)}`, ['root'])).join('\n')}
${markedKind('middle', ['root'])}
${markedKind('leaf', ['middle'])}
${markedKind('deep-0')}
${Array.from({ length: 7 }, (_, index) => markedKind(`deep-${String(index + 1)}`, [`deep-${String(index)}`])).join('\n')}
${Array.from({ length: 5 }, (_, index) => markedKind(`marker-${String(index)}`)).join('\n')}
${producedKind('sample-small')}
${producedKind('sample-big')}
`;

interface MarksFixture {
  readonly owner: TestDatabaseOwner;
  readonly contract: GraphContract;
  readonly snapshot: ApplicabilitySnapshot;
  /** The searched scope a mark cites: one pinned content snapshot of the fixture's own tree. */
  readonly evidence: readonly { target: { kind: string; key: { digest: string } } }[];
  close(): Promise<void>;
}

/** A product store over the shared catalogue, with the fixture's producer declared and locked. */
async function marksFixture(): Promise<MarksFixture> {
  const folder = mkdtempSync(join(tmpdir(), 'applicability-marks-'));
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFolderManifest(folder, CATALOGUE);
  writeFileSync(join(folder, 'main.ts'), 'export const value = 1;\n');
  const git = (...args: string[]): string => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' });
  git('init', '-q'); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture');
  const validated = validateProductManifests(folder);
  if (!validated.ok || validated.value === undefined) throw new Error(`${folder}/madarch/catalog.yaml:1: the fixture's manifest was refused: ${JSON.stringify(validated)}`);
  const { manifest } = validated.value;
  const declaration = parsePluginManifest(JSON.stringify({
    name: PRODUCER, version: '1.0.0', entry: 'index.ts', runtime: { name: 'bun', version: Bun.version },
    produces: [{ kind: 'sample-small', fields: '*' }, { kind: 'sample-big', fields: '*' }],
  }), join(folder, 'plugin.json'));
  const snapshot: ApplicabilitySnapshot = {
    manifest: {
      ...manifest,
      plugins: new Map([...(manifest.plugins ?? new Map()), [PRODUCER, {
        id: PRODUCER, version: '1.0.0', inputs: [], outputs: ['sample-small', 'sample-big'], closure: [], line: 1, declaration,
      }]]),
    },
    locks: new Map([[PRODUCER, { id: PRODUCER, version: '1.0.0', closure: 'a'.repeat(64), path: `plugins/${PRODUCER}`, line: 1 }]]),
  };
  const contract = withManifestContract(graphContractOf(manifest));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  await publishValidatedManifests(owner, validated.value, contract);
  const content = 'the fixture searched main.ts';
  const digest = sha256Hex(new TextEncoder().encode(content));
  await owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, contract, 'profile-markers');
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'system.content-snapshot', key: { digest }, values: { content }, producer: binding.sourceUid, producerVersion: binding.contractVersion }],
      edges: [], removals: [],
    });
  });
  return {
    owner, contract, snapshot,
    evidence: [{ target: { kind: 'system.content-snapshot', key: { digest } } }],
    close: async () => { await owner.close(); rmSync(folder, { recursive: true, force: true }); },
  };
}

const observation = (fixture: MarksFixture, kind: string): MarkObservation => ({
  kind, state: 'inapplicable', reason: `Searched all pinned files for **/*.ts; no marker found in ${kind}`,
  evidence: fixture.evidence.map((entry) => ({ target: entry.target })),
});

/**
 * One pass: the profile states a mark for `root` and for `markers` of the batch kinds, and the cascade
 * derives what stands below them. `root` carries six dependents over two levels, `middle` one dependent.
 */
async function measurePass(root: 'root' | 'middle', markers: number): Promise<{ statements: number; marks: readonly KindApplicability[] }> {
  const fixture = await marksFixture();
  try {
    const tally = countStatements(fixture.owner);
    await fixture.owner.transaction('write', async (tx) => {
      await startupBinding(tx, fixture.contract, 'profile-markers');
      await assertApplicabilities(tx, fixture.contract, [
        observation(fixture, root),
        ...Array.from({ length: markers }, (_, index) => observation(fixture, `marker-${String(index)}`)),
      ], fixture.snapshot, 'profile-markers');
      await cascadeApplicability(tx, fixture.contract, fixture.snapshot);
    });
    return { statements: tally.statements, marks: await storedApplicability(fixture.owner, fixture.contract, fixture.snapshot) };
  } finally { await fixture.close(); }
}

test('a pass reads and writes its marks and derived marks once, not once per mark and per dependent', async () => {
  const rootOne = await measurePass('root', 0);
  const middleOne = await measurePass('middle', 0);
  const rootSix = await measurePass('root', 5);
  // The root carries six dependents over two levels; the middle carries the leaf alone.
  expect(rootOne.marks.filter((mark) => mark.ancestor !== undefined).length).toBe(8);
  expect(middleOne.marks.filter((mark) => mark.ancestor === 'middle').map((mark) => mark.kind)).toEqual(['leaf']);
  expect(rootSix.marks.filter((mark) => mark.ancestor !== undefined).length).toBe(8);
  expect(rootSix.marks.filter((mark) => mark.state === 'inapplicable').length).toBe(14);
  // Every mark of one pass reads the sets once and states its assertion with its siblings: five more marks cost
  // this pass no statement at all.
  expect(rootSix.statements).toBe(rootOne.statements);
  // A dependent still costs the writer's own admission of its mark — one vertex publication and one state
  // statement — and nothing of the sets. Measured on this box 2026-12-08: eight derived marks over two levels
  // cost 23 statements more than one derived mark, where the per-dependent read and mark path this change
  // removes cost about 33 each (one dependent 122 statements, six 287).
  expect(rootOne.statements - middleOne.statements).toBeLessThanOrEqual(8 * 4);
});

/**
 * One cascade from the top of the deep chain (`deep-0`, seven levels) or from its sixth kind (`deep-6`, one level).
 * The marks of every level cite the level above, so the levels are written one after another.
 */
async function measureChain(from: string): Promise<{ statements: number; rows: number; marks: readonly KindApplicability[] }> {
  const fixture = await marksFixture();
  try {
    const tally = countStatements(fixture.owner);
    await fixture.owner.transaction('write', async (tx) => {
      await startupBinding(tx, fixture.contract, 'profile-markers');
      await assertApplicability(tx, fixture.contract, from, 'inapplicable', `Searched all pinned files for **/*.ts; no marker found in ${from}`, fixture.evidence, fixture.snapshot, 'profile-markers');
      await cascadeApplicability(tx, fixture.contract, fixture.snapshot);
    });
    return { statements: tally.statements, rows: tally.rows, marks: await storedApplicability(fixture.owner, fixture.contract, fixture.snapshot) };
  } finally { await fixture.close(); }
}

test('a cascade of seven levels reads its own marks a level at a time, not the whole set per level', async () => {
  const one = await measureChain('deep-6');
  const seven = await measureChain('deep-0');
  expect(one.marks.filter((mark) => mark.ancestor !== undefined).map((mark) => mark.kind)).toEqual(['deep-7']);
  expect(seven.marks.filter((mark) => mark.ancestor !== undefined).length).toBe(7);
  expect(seven.marks.find((mark) => mark.kind === 'deep-7')).toMatchObject({ ancestor: 'deep-6' });
  // Each level refreshes the index for the marks it has just published: six more levels read their own marks, not the
  // product's whole mark set. Measured on this box 2026-12-08: the level's own marks and links cost about 27 rows a
  // level, where reading the whole set per level cost 140 (840 rows over the six levels of this chain).
  expect(seven.rows - one.rows).toBeLessThanOrEqual(6 * 40);
  // The statements of a level are the writer's own publication and admission of that level's mark; the read is the
  // two targeted requests below, not the six statements of a whole-set read.
  expect(seven.statements - one.statements).toBeLessThanOrEqual(6 * 35);
});

/** One store for the answers that read a mark's own history: no statement count, so the two may share it. */
let shared: MarksFixture;
beforeAll(async () => { shared = await marksFixture(); });
afterAll(async () => { await shared.close(); });

test('a rival producer adds its own statement and never overwrites the first', async () => {
  await shared.owner.transaction('write', async (tx) => {
    await startupBinding(tx, shared.contract, 'profile-markers');
    await assertApplicability(tx, shared.contract, 'sample-small', 'inapplicable', 'Searched all pinned files for **/*.ts; no marker found', shared.evidence, shared.snapshot, 'profile-markers');
  });
  await shared.owner.transaction('write', async (tx) => {
    await startupBinding(tx, shared.contract, PRODUCER);
    await assertApplicability(tx, shared.contract, 'sample-small', 'applicable', 'Producer found instances of the sample', shared.evidence, shared.snapshot, PRODUCER);
  });
  // Both producers keep their own statement: the same slot holds two sources, and the mark says it is contested.
  const mark = (await shared.owner.run((tx) => readKindAssertions(tx, 'vertex', 'system.kind-applicability', ['state'], { contract: shared.contract })))
    .find((record) => record.selectedAssertions.some((assertion) => assertion.value === 'applicable'));
  const states = mark?.assertions.filter((assertion) => assertion.property === 'state') ?? [];
  expect(new Set(states.map((assertion) => assertion.source)).size).toBe(2);
  expect(states.map((assertion) => assertion.value).sort()).toEqual(['applicable', 'inapplicable']);
  expect((await storedApplicability(shared.owner, shared.contract, shared.snapshot)).find((row) => row.kind === 'sample-small'))
    .toMatchObject({ state: 'applicable', contested: true });
});

test('an ancestor chain cites the exact ancestor assertion, never the root', async () => {
  await shared.owner.transaction('write', async (tx) => {
    await startupBinding(tx, shared.contract, 'profile-markers');
    await assertApplicability(tx, shared.contract, 'root', 'inapplicable', 'Searched all pinned files for **/*.ts; no marker found', shared.evidence, shared.snapshot, 'profile-markers');
    await cascadeApplicability(tx, shared.contract, shared.snapshot);
  });
  const marks = await storedApplicability(shared.owner, shared.contract, shared.snapshot);
  const middle = marks.find((mark) => mark.kind === 'middle')!;
  const leaf = marks.find((mark) => mark.kind === 'leaf')!;
  expect(middle).toMatchObject({ state: 'inapplicable', ancestor: 'root' });
  expect(leaf).toMatchObject({ state: 'inapplicable', ancestor: 'middle' });
  expect(leaf.evidence).toHaveLength(1);
  // The leaf cites the mark its own parent made, not the root's: the chain keeps its exact lineage.
  expect(leaf.evidence[0]).not.toBe(middle.evidence[0]);
});

/** The statements one positive observation costs over a kind holding `instances` named instances. */
async function measureObservation(instances: number): Promise<{ statements: number; rows: number; evidence: readonly string[]; candidates: readonly string[] }> {
  const fixture = await marksFixture();
  try {
    const names = Array.from({ length: instances }, (_, index) => `instance-${String(index)}`);
    await fixture.owner.transaction('write', async (tx) => {
      const { binding } = await startupBinding(tx, fixture.contract, PRODUCER);
      await publishGraphDrafts(tx, fixture.contract, {
        vertices: names.map((name) => ({ kind: 'sample-small', key: { name }, values: { name }, producer: binding.sourceUid, producerVersion: binding.contractVersion })),
        edges: [], removals: [],
      });
    });
    const tally = countStatements(fixture.owner);
    await fixture.owner.transaction('write', async (tx) => {
      await startupBinding(tx, fixture.contract, PRODUCER);
      await assertProducedApplicability(tx, fixture.contract, 'sample-small', fixture.snapshot, PRODUCER);
    });
    // The observation's own cost: what the mark itself read and wrote, before the answers it is checked against.
    const observed = { statements: tally.statements, rows: tally.rows };
    const candidates = (await fixture.owner.run((tx) => readKindAssertions(tx, 'vertex', 'sample-small', ['$exists'], { contract: fixture.contract })))
      .flatMap((record) => record.selectedAssertions)
      .filter((assertion) => assertion.property === '$exists' && assertion.value === true)
      .map((assertion) => assertion.id);
    const mark = (await storedApplicability(fixture.owner, fixture.contract, fixture.snapshot)).find((row) => row.kind === 'sample-small');
    return { ...observed, evidence: mark?.evidence ?? [], candidates };
  } finally { await fixture.close(); }
}

test('a positive observation cites the kind’s own existence assertion, whatever pass wrote it', async () => {
  const few = await measureObservation(2);
  const many = await measureObservation(8);
  // The citation is the assertion the kind already holds for the producer's source, not one this pass accepted:
  // the answer is the one the mark gave before the read was batched, and the kind's size does not change it.
  expect(few.evidence).toHaveLength(1);
  expect(many.evidence).toHaveLength(1);
  expect(few.candidates).toContain(few.evidence[0]!);
  expect(many.candidates).toContain(many.evidence[0]!);
  // The store seeks the one assertion of the source, so neither the statements nor the rows follow the kind's size.
  expect(many.statements).toBe(few.statements);
  expect(many.rows).toBe(few.rows);
});
