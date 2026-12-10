/**
 * The fixed fixtures the SQL budgets are measured on (madarch-uu83n): one fill
 * run of twelve units and one of forty-eight, the audit's two sizes, and the
 * phases a fill sends its statements in.
 *
 * A unit is a plugin turn of the fill, so a fill of forty-eight units is
 * forty-eight turns. The turns are not run here: a turn costs 8.4 s on the box
 * (measured, madarch-uu83n), and the budget's subject is the store work of the
 * phases, not the plugin process. The fixtures therefore hold what a fill's
 * store holds at each phase — the run, its planned units, its published units
 * and their scopes, its publication, its applicability marks — and each phase is
 * then measured through the function the product itself calls for it.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphContract } from '../src/graph/contract.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { bindWriteCapability, publishGraphDrafts, type WriteCapability } from '../src/graph/write.js';
import { publishValidatedManifests, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import { graphFileBlobIn } from './source-lookup-fixture.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { makeProduct } from './knowledge-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { createTestDatabaseOwner, prepareTestStore, type TestDatabaseOwner } from './test-database.js';
import { assertApplicability, readApplicability, type ApplicabilitySnapshot, type KindApplicability } from '../src/graph/applicability.js';
import { createRunIn, fillEdge, putFillVertexIn, readRunGraphUidIn, readRunUnitsIn } from '../src/graph/fill-state.js';
import { newUid } from '../src/graph/uid.js';
import { readRunPlans, recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { sha256Hex } from '../src/graph/digest.js';
import { captureRunSnapshots } from '../src/fill/plugin-turns.js';
import type { SnapshotSource } from '../src/plugin/repository-snapshot.js';
import { countStatements, type StatementTally } from './sql-statements.js';
import type { SqlBudgetUnit } from '../scripts/check/sql-budget/budget.js';
import { putEntityAssertion } from '../src/graph/graph-writes.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

/**
 * The sizes a successful read is measured at (ALX-3186, item 5): a repository of one file, and one of two hundred
 * files of the same kind and the same parent. A read that hydrates the whole kind again answers the same path with
 * the catalogue's rows while its statement count stays.
 */
export const SOURCE_READ_SIZES = [1, 200] as const;
export type SourceReadSize = typeof SOURCE_READ_SIZES[number];

/**
 * The counters `test/sql-budget-source.test.ts` measures. The fill's own file
 * names them as skipped, so an entry they hold is compared where they are
 * measured and never reported as one this run forgot.
 */
export const SOURCE_READ_ROW_COUNTERS: readonly string[] = SOURCE_READ_SIZES.map(size => `source.read.one-file.rows@${String(size)}`);
export const SOURCE_READ_COUNTERS: readonly string[] = ['source.read.one-file', ...SOURCE_READ_ROW_COUNTERS];

/**
 * The sizes one publication unit's mention dictionary is measured at (ALX-3434): entities of two naming kinds, written
 * in one transaction. The dictionary is one batched read whatever number of entities the unit writes, so a write that
 * reads a kind again for every write raises these numbers and the difference between them.
 */
export const MENTION_DICTIONARY_SIZES = [2, 8] as const;
export type MentionDictionarySize = typeof MENTION_DICTIONARY_SIZES[number];
export const MENTION_DICTIONARY_COUNTERS: readonly [string, string] = [
  `graph.write.mention-dictionary@${String(MENTION_DICTIONARY_SIZES[0])}`,
  `graph.write.mention-dictionary@${String(MENTION_DICTIONARY_SIZES[1])}`,
];

/** The counters `test/sql-budget.test.ts` measures: its file names these as skipped while the source read is measured. */
export const FILL_COUNTERS = [
  'fill.planning.read@12', 'fill.planning.read@48', 'fill.turn-read.units@12', 'fill.turn-read.units@48',
  'fill.snapshot.capture@12', 'fill.snapshot.capture@48', 'fill.snapshot.capture.rows@12', 'fill.snapshot.capture.rows@48',
  'fill.publication.unit-plan', 'fill.applicability.read',
  MENTION_DICTIONARY_COUNTERS[0], MENTION_DICTIONARY_COUNTERS[1],
] as const;

/** The scopes one snapshot counter captures: the distinct predecessors a turn reads, not every unit of the run. */
export const CAPTURE_SCOPES = 3;

/** The sizes the audit names, and the only two the budgets are measured at. */
export const BUDGET_SIZES = [12, 48] as const;
export type BudgetSize = typeof BUDGET_SIZES[number];

/** One counter's measurement: its number, what the number counts, and the spans the statements were sent in. */
export interface PhaseMeasure {
  readonly counter: string;
  /** The number held against the budget: statements, or rows for a counter whose unit says so. */
  readonly statements: number;
  /** The rows the phase's statements returned. */
  readonly rows: number;
  /** What `statements` counts. */
  readonly unit: SqlBudgetUnit;
  readonly bySpan: ReadonlyMap<string, number>;
}

/** One fixture run: its product, its run and the units its plan holds. */
export interface RunFixture {
  readonly product: string;
  readonly runId: string;
  readonly units: readonly string[];
}

/** The fixture runs the budgets are measured on. */
export interface BudgetFixtures {
  readonly sizes: Readonly<Record<BudgetSize, RunFixture>>;
  /** A run of one unplanned unit: the unit the publication phase publishes a plan for. */
  readonly publication: RunFixture;
  /** A run whose units are already published, the state a turn reads its predecessors' snapshots in. */
  readonly captures: Readonly<Record<BudgetSize, RunFixture>>;
}

/** Plans every fixture run the budgets are measured on, and completes the units a snapshot capture reads. */
export async function budgetFixtures(owner: DatabaseOwner): Promise<BudgetFixtures> {
  const sizes = {} as Record<BudgetSize, RunFixture>;
  const captures = {} as Record<BudgetSize, RunFixture>;
  for (const size of BUDGET_SIZES) {
    sizes[size] = await planRunFixture(owner, size);
    captures[size] = await writeRunFixture(owner, { product: `budget-capture-${String(size)}`, runId: `budget-capture-run-${String(size)}`, size, state: 'published' });
  }
  return { sizes, captures, publication: await planRunFixture(owner, 'publication') };
}

/**
 * Plans one fill run of `size` units in the store, the shape a fill's planning
 * boundary leaves. One transaction takes the run and its plan: the fixture is
 * setup, and what the budgets measure is the read and publication after it.
 */
export async function planRunFixture(owner: DatabaseOwner, size: BudgetSize | 'publication'): Promise<RunFixture> {
  return await writeRunFixture(owner, { product: `budget-${String(size)}`, runId: `budget-run-${String(size)}`, size, state: 'planned' });
}

/** What a fixture's units hold: a plan leaves them planned, a completed turn publishes them. */
type FixtureUnitState = 'planned' | 'published';

interface RunSpec {
  readonly product: string;
  readonly runId: string;
  readonly size: BudgetSize | 'publication';
  readonly state: FixtureUnitState;
}

/** Writes one run and `size` units of it in one transaction: the store a phase is measured on. */
async function writeRunFixture(owner: DatabaseOwner, spec: RunSpec): Promise<RunFixture> {
  const count = spec.size === 'publication' ? 1 : spec.size;
  // A unit's name is one name in the store, so one fixture's units are named apart from another's.
  const stem = spec.state === 'published' ? 'budget-capture' : 'budget';
  const units = Array.from({ length: count }, (_, position) => `plugin-turns/${stem}-${String(spec.size)}:Unit${String(position).padStart(3, '0')}`);
  const planned = spec.state === 'planned';
  await owner.transaction('write', async (tx) => {
    await createRunIn(tx, { runId: spec.runId, product: spec.product, at: 1 });
    const runUid = await readRunGraphUidIn(tx, spec.runId);
    if (runUid === undefined) throw new Error(`${import.meta.path}:1: the fixture's run was not written`);
    for (const [position, unitId] of units.entries()) {
      const unitUid = newUid();
      await putFillVertexIn(tx, 'system.unit', unitUid, {
        unit_name: unitId, product_name: spec.product, stage_name: 'plugin-turns', scope: unitId, generation: 1,
        state: spec.state, inputs_digest: 'budget', fence: 0, attempt: 0, retries_left: 0, retry_at: null,
        replacement_generation: null, skipped_because: null, published_at: planned ? null : 3 + position,
        stale_at: null, updated_at: 2 + position,
        ...(planned ? {
          plan_stage_name: 'plugin-turns', plan_stage_unit_name: unitId, plan_scope: unitId,
          plan_stage_position: 0, plan_position: position, planned_at: 2 + position,
        } : { outcome: 'completed', end_state: 'complete', problems: 0 }),
      }, [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid)]);
    }
  });
  return { product: spec.product, runId: spec.runId, units };
}

/** The measurement harness: one tally over the owner, reset before each phase it measures. */
export interface PhaseMeasurer {
  measure<T>(counter: string, work: () => Promise<T>): Promise<PhaseMeasure>;
  readonly tally: StatementTally;
}

/** Wraps `owner`'s executors once; every `measure` answers the statements of its own work. */
export function phaseMeasurer(owner: DatabaseOwner): PhaseMeasurer {
  const tally = countStatements(owner);
  return {
    tally,
    async measure<T>(counter: string, work: () => Promise<T>): Promise<PhaseMeasure> {
      tally.reset();
      await work();
      return { counter, statements: tally.statements, rows: tally.rows, unit: 'statements', bySpan: tally.bySpan() };
    },
  };
}

/**
 * Every fill phase the budgets cover on the plan the fixture leaves. Planning
 * reads its plan back, a plugin turn reads the run's units, and a publication
 * writes one unit's plan (the batch a turn publishes once per unit).
 */
export async function measureFillPhases(owner: TestDatabaseOwner, measurer: PhaseMeasurer, fixtures: BudgetFixtures): Promise<PhaseMeasure[]> {
  const measured: PhaseMeasure[] = [];
  for (const size of BUDGET_SIZES) {
    const fixture = fixtures.sizes[size];
    measured.push(await measurer.measure(`fill.planning.read@${String(size)}`, async () => await readRunPlans(owner, fixture.runId)));
    measured.push(await measurer.measure(`fill.turn-read.units@${String(size)}`, async () => await owner.transaction('snapshot', tx => readRunUnitsIn(tx, fixture.runId))));
  }
  // A publication is per unit, not per run: it is measured on a run of its own so the reads above keep the state
  // a plan leaves and their numbers do not follow the order the cases run in.
  const publication = fixtures.publication;
  const publishUnit = publication.units[0]!;
  measured.push(await measurer.measure('fill.publication.unit-plan', async () => await writeOrchestration(owner, tx => recordUnitPlanIn(tx, {
    unitId: publishUnit, generation: 1, runId: publication.runId, stageId: 'plugin-turns', stageUnitId: publishUnit, scope: publishUnit,
    stagePosition: 0, planPosition: 0, at: 9_000, cacheVersions: { a: '1', b: '2', c: '3' },
  }))));
  return measured;
}

/**
 * The boundary a plugin turn reads its predecessors at: `captureRunSnapshots` captures the scopes a turn names through
 * `successfulPluginSnapshots`, and a turn asks it once for its whole set of scopes — one snapshot of the run whatever
 * the number of distinct scopes (madarch-khdwz). Three scopes on the twelve-unit run and on the forty-eight-unit run are
 * measured, so a read that grows per unit or per scope, rather than per turn, leaves its budget. The counter measures the
 * capture a turn makes and not the read under it, so a fill that stops batching the scopes of one turn raises it.
 *
 * The statements are what one snapshot of the run costs: the run, its own and inherited membership, the properties a
 * unit is selected by for the units the scopes' value tables name, and the snapshot properties of those units. The rows
 * are those units' properties and the run's membership edges, never the whole run's — the read this task narrowed in
 * the store, after the audit's ALX-3167 lowered it from the whole-run hydration.
 */
export async function measureSnapshotCaptures(owner: TestDatabaseOwner, measurer: PhaseMeasurer, fixtures: BudgetFixtures): Promise<PhaseMeasure[]> {
  const measured: PhaseMeasure[] = [];
  for (const size of BUDGET_SIZES) {
    const fixture = fixtures.captures[size];
    const scopes = fixture.units.slice(0, CAPTURE_SCOPES);
    const captured = await measurer.measure(`fill.snapshot.capture@${String(size)}`, async () => {
      // The capture a turn makes, on a cache of its own, so the numbers are one turn's read and never a previous one's.
      await captureRunSnapshots({ owner, snapshots: { pins: async () => [] } as unknown as SnapshotSource }, fixture.runId, scopes);
    });
    measured.push(captured, { ...captured, counter: `fill.snapshot.capture.rows@${String(size)}`, statements: captured.rows, unit: 'rows' });
  }
  return measured;
}

/** A product store whose manifest declares kinds and whose marks were really written. */
export interface ApplicabilityFixture {
  readonly owner: TestDatabaseOwner;
  readonly contract: GraphContract;
  readonly snapshot: ApplicabilitySnapshot;
  /** The kinds the fixture marked, and the state it marked them with. */
  readonly marks: readonly { readonly kind: string; readonly state: string }[];
  close(): Promise<void>;
}

/**
 * A small catalogue and the marks a search wrote over it: the applicability read
 * is measured on declared kinds and stored marks, not on an empty snapshot, so a
 * read that stops resolving declarations or marks fails the budget instead of
 * measuring nothing.
 */
const APPLICABILITY_KINDS = `kinds:
  budget-marked:
    source: graph
    applicability: {dependencies: [], markers: ['**/*.ts']}
  budget-absent:
    source: graph
    applicability: {dependencies: [], markers: ['**/*.md']}
  budget-dependent:
    source: graph
    applicability: {dependencies: [budget-marked], markers: []}
`;

const APPLICABILITY_MARKS = [
  { kind: 'budget-marked', state: 'applicable', reason: 'Searched all pinned files for **/*.ts; src/main.ts' },
  { kind: 'budget-absent', state: 'inapplicable', reason: 'Searched all pinned files for **/*.md; no marker found' },
] as const;

/** Publishes the small catalogue, then writes its marks through the product's own writer. */
export async function applicabilityFixture(): Promise<ApplicabilityFixture> {
  const root = mkdtempSync(join(tmpdir(), 'madarch-sql-budget-applicability-'));
  mkdirSync(join(root, 'madarch'), { recursive: true });
  writeFolderManifest(root, APPLICABILITY_KINDS);
  // A product's manifest opinions are its checkout's: the fixture commits the catalogue before it is validated.
  const git = (...args: readonly string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'the fixture catalogue');
  const validated = validateProductManifests(root);
  if (!validated.ok || validated.value === undefined) throw new Error(`${root}/madarch/catalog.yaml:1: the fixture's manifest was refused: ${JSON.stringify(validated)}`);
  const { manifest } = validated.value;
  const contract = withManifestContract(graphContractOf(manifest));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  await publishValidatedManifests(owner, validated.value, contract);
  const snapshot: ApplicabilitySnapshot = { manifest, locks: new Map() };
  await owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, contract, 'profile-markers');
    // The searched scope the marks cite: the product's writer pins a content snapshot of its own for each
    // mark's freshness proof, and this one is the evidence a reader follows.
    const content = 'the applicability fixture searched src/main.ts';
    const digest = sha256Hex(new TextEncoder().encode(content));
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'system.content-snapshot', key: { digest }, values: { content }, producer: binding.sourceUid, producerVersion: binding.contractVersion }],
      edges: [], removals: [],
    });
    const evidence = [{ target: { kind: 'system.content-snapshot', key: { digest } } }];
    for (const mark of APPLICABILITY_MARKS) {
      await assertApplicability(tx, contract, mark.kind, mark.state, mark.reason, evidence, snapshot, 'profile-markers');
    }
  });
  return {
    owner, contract, snapshot, marks: APPLICABILITY_MARKS.map(({ kind, state }) => ({ kind, state })),
    close: async () => {
      await owner.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** The applicability read, and the marks it answered, so a case can hold both the budget and the answer. */
export async function measureApplicability(fixture: ApplicabilityFixture, measurer: PhaseMeasurer): Promise<{ readonly phase: PhaseMeasure; readonly marks: readonly KindApplicability[] }> {
  let marks: readonly KindApplicability[] = [];
  const phase = await measurer.measure('fill.applicability.read', async () => {
    marks = await fixture.owner.transaction('snapshot', tx => readApplicability(tx, fixture.contract, fixture.snapshot));
  });
  return { phase, marks };
}

/** One file the fixture's repository holds: its path, the mode that says what it is, and the blob a read answers. */
interface SourceFileDraft {
  readonly path: string;
  readonly mode: string;
  readonly blob?: string;
}

/**
 * A store prepared for the two kinds the source read walks, with one repository holding `files`, and the source
 * view's own read on it. The read is `ReadContext.fileBlob` — the function decision 0037 reads a file's
 * text through — with the reader's store opening answered by the case's owner, so no product store, cluster or
 * preparation service is opened for the number: what is measured is the read's own work.
 */
async function openSourceStore(root: string, name: string, files: readonly SourceFileDraft[]): Promise<{
  readonly owner: DatabaseOwner;
  read(repository: string, path: string): Promise<string | null | undefined>;
}> {
  const home = join(root, 'products');
  const linked = join(root, 'linked');
  mkdirSync(home, { recursive: true });
  mkdirSync(linked, { recursive: true });
  const folder = makeProduct(home, name, linked, 'budget-repo');
  const kinds = readKinds(folder);
  if (!kinds.present) throw new Error(`${import.meta.path}:1: the fixture product declares no manifest`);
  // The store is prepared for the two kinds the read walks, not for the whole catalogue the draft carries: the
  // fixture's subject is the read, and a schema of 189 kinds costs twenty seconds that measure nothing.
  const walked = { ...kinds.manifest, kinds: new Map([...kinds.manifest.kinds].filter(([name]) => name === 'code.file' || name === 'code.repository')) };
  const contract = withAssertionContract(withManifestContract(graphContractOf(walked)));
  // A database of the run's own server: the read's statements are the subject, and a store cluster of its own
  // would cost seven seconds and measure nothing. Two stores of one contract pay the schema once: the second
  // database clones the run's template of it.
  const owner = await createTestDatabaseOwner({ btreeGist: true });
  await prepareTestStore(owner, { contract });
  const repository = { kind: 'code.repository', key: { name: 'budget-repo' } };
  const producer = { producer: 'budget-source', producerVersion: '1' };
  await owner.transaction('write', async (tx) => {
    const installed = await startupBinding(tx, contract, 'budget-source');
    await publishGraphDrafts(tx, installed.contract, {
      vertices: [repository, ...files.map(file => ({
        kind: 'code.file', key: { path: file.path },
        values: { mode: file.mode, ...(file.blob === undefined ? {} : { blob: file.blob }) },
        keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'budget-repo' } } },
      }))].map(vertex => ({ ...vertex, ...producer })),
      edges: files.map(file => ({
        kind: 'code.file-repository',
        from: { kind: 'code.file', key: { path: file.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'budget-repo' } } } },
        to: { kind: 'code.repository', key: { name: 'budget-repo' } },
        ...producer,
      })),
      removals: [],
    });
  });
  return { owner, read: async (repositoryName, path) => await owner.transaction('snapshot', tx => graphFileBlobIn(tx, kinds.manifest, repositoryName, path)) };
}

/** One repository's files read through the product's own source read. */
export interface SourceReadFixture {
  /** The store the read is made on. */
  readonly owner: DatabaseOwner;
  readonly repository: string;
  readonly path: string;
  /** The source view's own read of one file: `ReadContext.fileBlob`, on the store this fixture published. */
  read(): Promise<string | null | undefined>;
  close(): Promise<void>;
}

/** The files the fixture's repository holds: one path the read refuses as a link, and many ordinary files. */
export const SOURCE_FILES = 40;

/**
 * A product's store with one repository of `SOURCE_FILES` files, and the source
 * view's own read of one of them, on the store a case prepared.
 *
 * The one file the case reads is a link (`mode` 120000): the read refuses it
 * after narrowing to it, which is the work the budget holds, and no blob is
 * asked of git.
 */
export async function sourceReadFixture(root: string): Promise<SourceReadFixture> {
  const paths = ['link.txt', ...Array.from({ length: SOURCE_FILES - 1 }, (_, index) => `file-${String(index).padStart(2, '0')}.txt`)];
  const store = await openSourceStore(root, 'budget-source', paths.map(path => ({ path, mode: path === 'link.txt' ? '120000' : '100644' })));
  return {
    owner: store.owner,
    repository: 'budget-repo',
    path: 'link.txt',
    read: async () => await store.read('budget-repo', 'link.txt'),
    close: async () => { await store.owner.close(); },
  };
}

/** The source read's statements: one repository, one path, whatever the kind holds. */
export async function measureSourceRead(fixture: SourceReadFixture, measurer: PhaseMeasurer): Promise<PhaseMeasure> {
  return await measurer.measure('source.read.one-file', async () => {
    const answer = await fixture.read();
    if (answer !== null) throw new Error(`${import.meta.path}:1: the fixture's link file was read as text, and this case measures the refusal`);
  });
}

/** The path a successful read asks for, and the blob the graph answers with it. */
export const SOURCE_READ_PATH = 'src/a.ts';
export const SOURCE_READ_BLOB = 'BLOB-A';

/** One repository size, and the source view's read of the file that size holds. */
export interface SourceReadSizeFixture {
  readonly owner: DatabaseOwner;
  readonly size: SourceReadSize;
  read(): Promise<string | null | undefined>;
  close(): Promise<void>;
}

/** A product's store with one repository of `size` files, one of them `SOURCE_READ_PATH` with a blob. */
export async function sourceReadSizeFixture(root: string, size: SourceReadSize): Promise<SourceReadSizeFixture> {
  const files = [SOURCE_READ_PATH, ...Array.from({ length: size - 1 }, (_, index) => `src/other-${String(index).padStart(3, '0')}.ts`)];
  const store = await openSourceStore(root, `budget-source-${String(size)}`, files.map(path => ({
    path, mode: '100644', blob: path === SOURCE_READ_PATH ? SOURCE_READ_BLOB : `BLOB-${path}`,
  })));
  return {
    owner: store.owner,
    size,
    read: async () => await store.read('budget-repo', SOURCE_READ_PATH),
    close: async () => { await store.owner.close(); },
  };
}

/**
 * The rows a successful read returns (ALX-3186, item 5): the measure a whole-kind hydration raises while the
 * statement count stays, so this is what holds the read to the path and the repository it was asked about.
 */
export async function measureSourceReadRows(fixture: SourceReadSizeFixture, measurer: PhaseMeasurer): Promise<PhaseMeasure> {
  const read = await measurer.measure(`source.read.one-file.rows@${String(fixture.size)}`, async () => {
    const answer = await fixture.read();
    if (answer !== SOURCE_READ_BLOB) throw new Error(`${import.meta.path}:1: the fixture's file was read as ${JSON.stringify(answer)} and not as its blob`);
  });
  return { ...read, statements: read.rows, unit: 'rows' };
}

/** A small catalogue of two naming kinds and the immutable payload a write's evidence cites. */
const MENTION_KINDS = `kinds:
  budget-term:
    source: graph
    origin: person
    title: title
    naming: {label: title, domain: domain}
    fields:
      - {name: title, type: text, producers: [person]}
      - {name: domain, type: text, nullable: true, producers: [person]}
      - {name: body, type: text, nullable: true, producers: [person]}
    key: []
  budget-area:
    source: graph
    origin: person
    title: name
    naming: {label: name, domain: field}
    fields:
      - {name: name, type: text, producers: [person]}
      - {name: field, type: text, nullable: true, producers: [person]}
    key: [name]
  budget-snapshot:
    source: graph
    origin: person
    title: title
    evidence: {immutable: true, digestField: digest, contentField: content, digestAlgorithm: sha256}
    fields:
      - {name: title, type: text, producers: [person]}
      - {name: digest, type: text, producers: [person]}
      - {name: content, type: text, producers: [person]}
    key: [digest]
`;

/** A product whose catalogue names entities of two kinds, and the evidence its measured writes cite. */
export interface MentionDictionaryFixture {
  readonly owner: TestDatabaseOwner;
  readonly contract: GraphContract;
  /** The producer's grant, bound again in each measured transaction: the measurement holds the writes, not the binding. */
  readonly binding: WriteCapability;
  readonly evidence: readonly { readonly target: { readonly kind: string; readonly key: Record<string, unknown> }; readonly locator: { readonly path: string } }[];
  close(): Promise<void>;
}

/**
 * A store with two naming kinds published, and one immutable payload to cite (ALX-3434). The dictionary a write builds
 * reads the naming kinds of the product's own manifest, so the measurement needs a published catalogue rather than a
 * contract alone.
 */
export async function mentionDictionaryFixture(): Promise<MentionDictionaryFixture> {
  const root = mkdtempSync(join(tmpdir(), 'madarch-sql-budget-mentions-'));
  mkdirSync(join(root, 'madarch'), { recursive: true });
  writeFolderManifest(root, MENTION_KINDS);
  const git = (...args: readonly string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'the fixture catalogue');
  const validated = validateProductManifests(root);
  if (!validated.ok || validated.value === undefined) throw new Error(`${root}/madarch/catalog.yaml:1: the fixture's manifest was refused: ${JSON.stringify(validated)}`);
  const contract = withManifestContract(graphContractOf(validated.value.manifest));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  await publishValidatedManifests(owner, validated.value, contract);
  const content = 'the mention dictionary fixture cited this conversation';
  const digest = sha256Hex(new TextEncoder().encode(content));
  const binding = await owner.transaction('write', async (tx) => {
    const bound = await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'budget-snapshot', key: { digest }, values: { title: 'Evidence', content }, producer: bound.sourceUid, producerVersion: '1' }],
      removals: [],
    });
    return bound;
  });
  return {
    owner, contract, binding, evidence: [{ target: { kind: 'budget-snapshot', key: { digest } }, locator: { path: 'conversation.txt' } }],
    close: async () => { await owner.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** How many dictionary units this process measured: the names of one measurement stand apart from the next one's. */
let generation = 0;

/**
 * One publication unit writing `size` entities of the two naming kinds in one transaction, the statement count a writer
 * that reads the catalogue's labels once for the unit holds however many entities it writes.
 */
export async function measureMentionDictionary(fixture: MentionDictionaryFixture, measurer: PhaseMeasurer, size: MentionDictionarySize): Promise<PhaseMeasure> {
  // Each measurement writes its own names: a repeated one inserts as fresh a unit as the first, so three measurements of
  // one fixture state the same count instead of a restatement that writes nothing.
  generation += 1;
  return await measurer.measure(`graph.write.mention-dictionary@${String(size)}`, async () => {
    await fixture.owner.transaction('write', async (tx) => {
      bindWriteCapability(tx, fixture.binding);
      const writer = { producer: fixture.binding.sourceUid, version: '1' };
      for (let index = 0; index < size; index++) {
        const one = `unit-${String(size)}-${String(generation)}-entity-${String(index)}`;
        if (index % 2 === 0) await putEntityAssertion(tx, writer, { kind: 'budget-term', values: { title: one, domain: 'Fixtures' }, evidence: fixture.evidence });
        else await putEntityAssertion(tx, writer, { kind: 'budget-area', key: { name: one }, values: { field: 'Fixtures' }, evidence: fixture.evidence });
      }
    });
  });
}
