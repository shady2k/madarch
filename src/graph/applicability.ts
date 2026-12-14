/** Per-product kind assertions and explicit absence propagation (0039 item 35). */
import { SQL_TRANSACTION_KINDS, type SqlExecutor } from '../sql-driver.js';
import type { GraphContract, EvidenceDraft, EntityRefDraft } from './contract.js';
import { dependencyOrder, type KindsManifest } from '../product/manifest/kinds.js';
import type { PluginLockEntry } from '../plugin/lock.js';
import { byCodePoint } from '../model/order.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import { withSpan } from '../obs/trace.js';
import { readKindAssertions, readKindsAssertions, readSourceExistenceIn, type AssertionRecord } from './records.js';
import { bindWriteCapability, publishGraphDrafts, requireWriteCapability, writeAssertion, writeAssertions } from './write.js';
import { selectAssertions } from './assertion-selection.js';
import { producerClean } from '../fill/producer-outcomes.js';
import type { StoredAssertion } from './assertion-read.js';

export type ApplicabilityState = 'not-searched' | 'applicable' | 'empty' | 'unknown' | 'inapplicable';
export interface KindApplicability { readonly kind: string; readonly state: ApplicabilityState; readonly reason: string; readonly evidence: readonly string[]; readonly contested: boolean; readonly ancestor?: string; }
const KIND = 'system.kind-applicability';

const SOURCE_PROOF = 'madarch:applicability-source';
const ANCESTOR_PROOF = 'madarch:applicability-ancestor';
const CASCADE_SOURCE = 'system:applicability-cascade';

export interface ApplicabilitySnapshot {
  readonly manifest: KindsManifest;
  readonly locks: ReadonlyMap<string, PluginLockEntry>;
}

/** The rule revision that decides which stored applicability marks still apply. */
export function applicabilitySnapshotOf(manifest: KindsManifest): ApplicabilitySnapshot {
  return { manifest, locks: new Map((manifest.pluginLocks ?? []).map(entry => [entry.id, entry])) };
}

function fingerprint(snapshot: ApplicabilitySnapshot, sourceUid: string, producer: string, kind: string) {
  const declaration = snapshot.manifest.kinds.get(kind);
  if (declaration === undefined) return undefined;
  if (producer === 'profile-markers') {
    const markers = [...new Set(declaration.applicability?.markers ?? [])].sort(byCodePoint);
    if (markers.length === 0) return undefined;
    return { sourceUid, kind, markers, profile: declaration.applicability?.profile ?? null };
  }
  const lock = snapshot.locks.get(producer);
  const plugin = snapshot.manifest.plugins?.get(producer);
  const outputs = plugin?.declaration?.produces.filter(output =>
    (output.kind === '*' || output.kind === kind) && output.edgeOnly === undefined);
  if (lock === undefined || outputs === undefined || outputs.length === 0) return undefined;
  return { sourceUid, kind, version: lock.version, closure: lock.closure, outputs };
}

function proofTarget(state: StoredAssertion, path: string) {
  return state.evidenceAttachments.find(attachment => {
    const locator = JSON.parse(attachment.locator) as { locator?: { path?: string } };
    return locator.locator?.path === path;
  });
}

interface CurrentMark extends KindApplicability {
  readonly id: string;
  readonly derived?: { readonly id: string; readonly kind: string };
}

/** One answer a pass states, batched with its siblings: what was searched, and the mark it states. */
export interface MarkObservation {
  readonly kind: string;
  readonly state: Exclude<ApplicabilityState, 'not-searched'>;
  readonly reason: string;
  readonly evidence: readonly EvidenceDraft[];
}

/**
 * The mark, kind and link sets one boundary reads, indexed once for every pass over them
 * (madarch-59r08): a mark, a batch of marks and a cascade answer from this one read instead of
 * re-reading the sets each time, and the joins are maps, not searches over the arrays.
 */
interface MarkSets {
  readonly selectors: { readonly validAt: string; readonly recordedAt: string; readonly contexts: readonly number[] };
  /** The product's marks, in the order the store answered them. */
  readonly marks: readonly AssertionRecord[];
  readonly kindIds: ReadonlyMap<string, number>;
  readonly kindNames: ReadonlyMap<number, string>;
  /** The mark this product holds for a kind, and the kind a mark states. */
  readonly markIds: ReadonlyMap<string, number>;
  readonly markKinds: ReadonlyMap<number, string>;
  /** A mark's identity to its `state` assertions and to its `reason` ones, the latter by the source that stated them. */
  readonly states: ReadonlyMap<number, readonly StoredAssertion[]>;
  readonly reasons: ReadonlyMap<number, ReadonlyMap<string, readonly StoredAssertion[]>>;
  /** A producer vertex's identity to the installation it names, and an installation to the producer's own name. */
  readonly installations: ReadonlyMap<string, string>;
  readonly producers: ReadonlyMap<string, string>;
  /** A declared kind to the kinds it depends on, in code-point order. */
  readonly dependencies: ReadonlyMap<string, readonly string[]>;
}

const installationOf = (producer: string): string => JSON.stringify(['system-engine', producer]);

/** The store's answer to one boundary's questions, read once: the clock, the kinds, the links, the marks and the producers. */
async function readMarkSets(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<MarkSets> {
  const now = await withSpan('graph.applicability.clock', {}, async () => (await tx.query<{now:string}>('SELECT clock_timestamp()::text AS now')).rows[0]!.now);
  const selectors = {validAt:now,recordedAt:now,contexts:[1]};
  const [kinds = [], links = [], marks = [], plugins = []] = await readKindsAssertions(tx, [
    {sort:'vertex',kind:'manifest.kind',fields:['name']},
    {sort:'edge',kind:'system.applicability-kind',fields:[]},
    {sort:'vertex',kind:KIND,fields:['state','reason']},
    {sort:'vertex',kind:'plugin',fields:['installation']},
  ], {...selectors,contract});
  const kindNames = new Map<number, string>(kinds.map(row => [row.id, String(row.values.name)]));
  const kindIds = new Map<string, number>();
  for (const [id, name] of kindNames) if (!kindIds.has(name)) kindIds.set(name, id);
  const markIds = new Map<string, number>();
  const markKinds = new Map<number, string>();
  for (const link of links) {
    const kind = link.to === undefined ? undefined : kindNames.get(link.to);
    if (kind === undefined || link.from === undefined) continue;
    if (!markIds.has(kind)) markIds.set(kind, link.from);
    markKinds.set(link.from, kind);
  }
  const states = new Map<number, StoredAssertion[]>();
  const reasons = new Map<number, Map<string, StoredAssertion[]>>();
  for (const mark of marks) {
    const kind = markKinds.get(mark.id);
    if (kind === undefined || !snapshot.manifest.kinds.has(kind)) continue;
    indexMark(mark, {states, reasons});
  }
  return {
    selectors, marks, kindIds, kindNames, markIds, markKinds, states, reasons,
    installations: new Map(plugins.map(row => [row.uid, String(row.values.installation)])),
    producers: new Map([...snapshot.locks.keys(), 'profile-markers'].map(name => [installationOf(name), name])),
    dependencies: new Map([...snapshot.manifest.kinds.keys()].sort(byCodePoint).map(kind => [
      kind, [...(snapshot.manifest.kinds.get(kind)?.applicability?.dependencies ?? [])].sort(byCodePoint),
    ])),
  };
}

/** The current mark of each kind, resolved from the sets alone: freshness first, then the dependency pass. */
function resolveMarks(snapshot: ApplicabilitySnapshot, sets: MarkSets): Map<string, CurrentMark> {
  const selectors = sets.selectors;
  const cascadeInstallation = installationOf(CASCADE_SOURCE);
  const markRows = new Map<string, { readonly states: readonly StoredAssertion[]; readonly reasons: ReadonlyMap<string, readonly StoredAssertion[]> }>();
  const direct = new Map<string, StoredAssertion[]>();
  const derived = new Map<string, { state: StoredAssertion; parent: string }>();
  for (const mark of sets.marks) {
    const kind = sets.markKinds.get(mark.id);
    if (kind === undefined || !snapshot.manifest.kinds.has(kind)) continue;
    const stateRows = sets.states.get(mark.id) ?? [];
    const reasonRows = sets.reasons.get(mark.id) ?? new Map<string, StoredAssertion[]>();
    markRows.set(kind, {states:stateRows,reasons:reasonRows});
    const byId = new Map(stateRows.map(row => [row.id, row]));
    for (const {id} of selectAssertions(stateRows, selectors).candidates) {
      const state = byId.get(id)!;
      const installed = sets.installations.get(state.source);
      if (installed === cascadeInstallation) {
        const parent = proofTarget(state, ANCESTOR_PROOF)?.targetUid;
        if (parent !== undefined && state.value === 'inapplicable') derived.set(kind, {state, parent});
        continue;
      }
      const producer = installed === undefined ? undefined : sets.producers.get(installed);
      if (producer === undefined) continue;
      const proof = fingerprint(snapshot, state.source, producer, kind);
      if (proof !== undefined && proofTarget(state, SOURCE_PROOF)?.key.digest === canonicalJsonDigest(proof)) {
        const candidates = direct.get(kind) ?? [];
        candidates.push(state);
        direct.set(kind, candidates);
      }
    }
  }
  const result = new Map<string, CurrentMark>();
  // Resolve each parent before allowing its chosen assertion to support a dependent.
  for (const kind of dependencyOrder(sets.dependencies)) {
    const parents = sets.dependencies.get(kind);
    if (parents === undefined) continue;
    const persisted = derived.get(kind);
    const ancestor = parents.find(name => {
      const parent = result.get(name);
      return parent?.state === 'inapplicable' && parent.derived === undefined && parent.id === persisted?.parent;
    });
    const assertions = [...direct.get(kind) ?? [], ...(ancestor === undefined ? [] : [persisted!.state])];
    const {selected, contested} = selectAssertions(assertions, selectors);
    const state = assertions.find(row => row.id === selected?.id);
    if (state !== undefined) {
      const reason = selectAssertions(markRows.get(kind)?.reasons.get(state.source) ?? [], selectors).selected?.value;
      const sourceProof = proofTarget(state, SOURCE_PROOF);
      result.set(kind, {
        id: state.id, kind, state: state.value === 'failed' ? 'unknown' : state.value as ApplicabilityState,
        reason: String(reason ?? ''), evidence: state.evidence.filter(uid => uid !== sourceProof?.targetUid),
        contested, ...(ancestor === undefined || state !== persisted?.state ? {} : {ancestor}),
      });
    }
    if (ancestor !== undefined || state?.value === 'inapplicable') continue;
    // A changed selection can expose another path before a fill materializes it.
    const dependency = parents.find(name => result.get(name)?.state === 'inapplicable');
    if (dependency === undefined) continue;
    const parent = result.get(dependency)!;
    result.set(kind, {
      id: parent.id, kind, state:'inapplicable', ancestor:dependency,
      reason:`Inapplicable because ${dependency} is inapplicable: ${parent.reason}`,
      evidence:[parent.id], contested:state !== undefined, derived:{id:parent.id,kind:dependency},
    });
  }
  return result;
}

/** The marks one pass and its dependents state, and the current mark of every kind they leave behind. */
interface MarkPass { readonly sets: MarkSets; readonly marks: ReadonlyMap<string, CurrentMark>; }

/** Reads the boundary once and resolves the marks from it: what a read, a mark and a cascade all start from. */
async function readPass(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<MarkPass> {
  const sets = await readMarkSets(tx, contract, snapshot);
  return {sets, marks:resolveMarks(snapshot, sets)};
}

export async function readApplicability(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<KindApplicability[]> {
  return await withSpan('graph.applicability.read', {}, async () =>
    [...(await readPass(tx, contract, snapshot)).marks.values()]
      .sort((a,b) => byCodePoint(a.kind,b.kind))
      .map(({kind,state,reason,evidence,contested,ancestor}) =>
        ({kind,state,reason,evidence,contested,...(ancestor === undefined ? {} : {ancestor})})));
}

/** Publishes the mark vertices of one pass: the reason each mark states stands beside its state. */
async function publishMarkVertices(tx: SqlExecutor, contract: GraphContract, observations: readonly MarkObservation[]): Promise<void> {
  const binding = requireWriteCapability(tx);
  const product: EntityRefDraft = { kind:'system.product',uid:binding.productUid,key:{} };
  await publishGraphDrafts(tx,contract,{
    vertices: observations.map(observation => ({
      kind:KIND,key:{},keyEdges:{[product.kind]:product,kind:{kind:'manifest.kind',key:{name:observation.kind}}},
      values:{reason:observation.reason},producer:binding.sourceUid,producerVersion:binding.contractVersion,evidence:observation.evidence,
    })),
    edges:[],removals:[],
  });
}

/**
 * States the marks of one pass from the index the caller holds, in one call of the writer. A state that repeats its
 * value appends its own lineage when the reason or the proof is newer than the previous statement (madarch-59r08).
 */
async function writeMarkStates(tx: SqlExecutor, contract: GraphContract, sets: MarkSets, observations: readonly MarkObservation[]): Promise<string[]> {
  if (observations.length === 0) return [];
  const binding = requireWriteCapability(tx);
  const inputs = observations.map(observation => {
    const markId = sets.markIds.get(observation.kind);
    if (markId === undefined) throw new Error(`${import.meta.path}:46: TARGET_MISSING applicability ${observation.kind}`);
    const ownStates = (sets.states.get(markId) ?? []).filter(row => row.source === binding.sourceUid);
    const ownReasons = sets.reasons.get(markId)?.get(binding.sourceUid) ?? [];
    const previousId = selectAssertions(ownStates, sets.selectors).selected?.id;
    const previous = previousId === undefined ? undefined : ownStates.find(row => row.id === previousId);
    // Evidence is part of this observation's identity. The graph's ordinary same-value reuse
    // would attach the new proof to the old assertion and revive paths that cite that exact UID.
    const supplied = observation.evidence.at(-1)!;
    const proof = previous === undefined ? undefined : proofTarget(previous, String(supplied.locator?.path));
    const changedProof = supplied.target.uid === undefined
      ? proof?.key.digest !== supplied.target.key.digest
      : proof?.targetUid !== supplied.target.uid;
    const reasonAssertion = selectAssertions(ownReasons, sets.selectors).selected;
    const changedReason = previous !== undefined && reasonAssertion !== null && reasonAssertion.recordedSequence > previous.recordedSequence;
    const append = previous?.value === observation.state && (changedProof || changedReason);
    return {
      sort:'vertex' as const,kind:KIND,subjectId:String(markId),property:'state',operation:'assert' as const,
      value:observation.state,evidence:observation.evidence,...(append ? {append:true as const} : {}),
    };
  });
  return await writeAssertions(tx,contract,inputs);
}

/**
 * Publishes the marks of one pass and states all of them in one batch of the writer. The index is read
 * after the publication, so a state that repeats its value after a new reason appends its own lineage
 * instead of reusing the assertion an earlier observation made (madarch-59r08).
 */
async function writeObservations(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot, observations: readonly MarkObservation[]): Promise<string[]> {
  if (observations.length === 0) return [];
  await publishMarkVertices(tx, contract, observations);
  return await writeMarkStates(tx, contract, await readMarkSets(tx, contract, snapshot), observations);
}

/** One mark record's own statements, indexed as the boundary's read indexes them. */
function indexMark(record: AssertionRecord, sets: { readonly states: Map<number, readonly StoredAssertion[]>; readonly reasons: Map<number, ReadonlyMap<string, readonly StoredAssertion[]>> }): void {
  const ownStates: StoredAssertion[] = [];
  const ownReasons = new Map<string, StoredAssertion[]>();
  for (const assertion of record.assertions) {
    if (assertion.property === 'state') ownStates.push(assertion);
    else if (assertion.property === 'reason') {
      const stated = ownReasons.get(assertion.source) ?? [];
      stated.push(assertion);
      ownReasons.set(assertion.source, stated);
    }
  }
  sets.states.set(record.id, ownStates);
  sets.reasons.set(record.id, ownReasons);
}

/**
 * Brings one pass's own boundary up to date for the marks it has just published: the links that name a mark the pass
 * never carried, then only those marks' statements, read as the statement sees them so the new reason stands. A
 * cascade of many levels therefore reads each level's marks, not the product's whole mark set, per level.
 */
async function refreshMarkSets(tx: SqlExecutor, contract: GraphContract, sets: MarkSets, kinds: readonly string[]): Promise<MarkSets> {
  const index = {
    ...sets,
    markIds: new Map(sets.markIds),
    markKinds: new Map(sets.markKinds),
    states: new Map(sets.states),
    reasons: new Map(sets.reasons),
  };
  const missing = kinds.filter(kind => !index.markIds.has(kind));
  if (missing.length > 0) {
    // A mark this pass has never carried: the link the publication has just made is the only name it has.
    const targets = missing.flatMap(kind => { const id = sets.kindIds.get(kind); return id === undefined ? [] : [id]; });
    const [links = []] = targets.length === 0 ? [[]] : await readKindsAssertions(tx, [
      {sort:'edge',kind:'system.applicability-kind',fields:[],edgeEndpoints:{direction:'to',ids:targets}},
    ], {contract,currentStatement:true,contexts:sets.selectors.contexts});
    for (const link of links) {
      const kind = link.to === undefined ? undefined : sets.kindNames.get(link.to);
      if (kind === undefined || link.from === undefined || index.markIds.has(kind) || !missing.includes(kind)) continue;
      index.markIds.set(kind, link.from);
      index.markKinds.set(link.from, kind);
    }
  }
  const ids = kinds.flatMap(kind => { const id = index.markIds.get(kind); return id === undefined ? [] : [id]; });
  if (ids.length === 0) return index;
  for (const record of await readKindAssertions(tx,'vertex',KIND,['state','reason'],{contract,currentStatement:true,subjectIds:ids})) indexMark(record, index);
  return index;
}

/**
 * The host binds a direct observation to the producer and declaration the run pinned. A pass states every
 * observation it holds in one batch: one proof publication, one mark publication and one writer call answer
 * for all of them, so a batch of marks costs what one mark costs (madarch-59r08).
 */
export async function assertApplicabilities(tx: SqlExecutor, contract: GraphContract, observations: readonly MarkObservation[], snapshot: ApplicabilitySnapshot, producer: string): Promise<string[]> {
  if (observations.length === 0) return [];
  return await withSpan('graph.applicability.assert', {'graph.kind':observations.length === 1 ? observations[0]!.kind : '*'}, async () => {
    for (const observation of observations) {
      if (observation.reason.trim() === '' || observation.evidence.length === 0) throw new Error(`${import.meta.path}:35: EVIDENCE_INVALID applicability requires what was searched and graph evidence`);
      if (observation.evidence.some(entry => entry.locator?.path === SOURCE_PROOF || entry.locator?.path === ANCESTOR_PROOF)) {
        throw new Error(`${import.meta.path}:1: EVIDENCE_INVALID applicability requires searched evidence and reserves its service locators`);
      }
    }
    const binding = requireWriteCapability(tx);
    // The observation's own proof of what it searched: one pinned content snapshot per kind it answers for.
    const proofs = observations.map(observation => {
      const proof = fingerprint(snapshot, binding.sourceUid, producer, observation.kind);
      if (proof === undefined) {
        throw new Error(`${snapshot.manifest.file}:1: ${producer} has no pinned vertex declaration for applicability of ${observation.kind}`);
      }
      return proof;
    });
    const targets = proofs.map(proof => ({kind:'system.content-snapshot', key:{digest:canonicalJsonDigest(proof)}}));
    try {
      bindWriteCapability(tx, {...binding, permissions: [
        ...binding.permissions, {kind:targets[0]!.kind,properties:['*'],assert:true,retractOwn:false},
      ]});
      await publishGraphDrafts(tx, contract, {
        vertices: targets.map((target, index) => ({...target, values:{content:canonicalJson(proofs[index]!)}, producer:binding.sourceUid, producerVersion:binding.contractVersion})),
        edges: [], removals: [],
      });
    } finally {
      bindWriteCapability(tx, binding);
    }
    return await writeObservations(tx, contract, snapshot, observations.map((observation, index) => ({
      ...observation, evidence:[...observation.evidence,{target:targets[index]!,locator:{path:SOURCE_PROOF}}],
    })));
  });
}

/** One observation, as a caller that holds a single mark states it. */
export async function assertApplicability(tx: SqlExecutor, contract: GraphContract, kind: string, state: Exclude<ApplicabilityState,'not-searched'>, reason: string, evidence: readonly EvidenceDraft[], snapshot: ApplicabilitySnapshot, producer: string): Promise<string> {
  return (await assertApplicabilities(tx, contract, [{kind,state,reason,evidence}], snapshot, producer))[0]!;
}

/**
 * Materialize newly derived paths for provenance, under the cascade's own source. One pass over the
 * boundary's indexed sets decides every derived mark; a level cites the assertions of the level above
 * it, so the marks of one level are published and stated together instead of one at a time.
 */
export async function cascadeApplicability(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<void> {
  await withSpan('graph.applicability.cascade',{},async () => {
    const {sets, marks} = await readPass(tx,contract,snapshot);
    const derived = [...marks.values()].filter(mark => mark.derived !== undefined);
    if (derived.length === 0) return;
    const binding = requireWriteCapability(tx);
    const {startupBinding} = await import('./manifest-publication.js');
    // A derived mark cites its ancestor's assertion, so a level is written only after the level it cites stands.
    const levels = new Map<string, number>();
    const groups = new Map<number, CurrentMark[]>();
    for (const kind of dependencyOrder(sets.dependencies)) {
      const mark = marks.get(kind);
      if (mark?.derived === undefined) continue;
      const level = (levels.get(mark.derived.kind) ?? -1) + 1;
      levels.set(kind, level);
      const group = groups.get(level) ?? [];
      group.push(mark);
      groups.set(level, group);
    }
    const written = new Map<string, string>();
    // One boundary for the pass: each level then refreshes the index for the marks it has just published, so a chain
    // of levels reads its own marks a level at a time instead of the whole mark set per level (ALX-3203).
    let index = sets;
    try {
      await startupBinding(tx, contract, CASCADE_SOURCE);
      for (const level of [...groups.keys()].sort((left, right) => left - right)) {
        const group = groups.get(level)!;
        const observations: MarkObservation[] = group.map(mark => ({
          kind:mark.kind, state:'inapplicable', reason:mark.reason,
          evidence:[{target:{kind:'system.assertion',uid:written.get(mark.derived!.kind) ?? marks.get(mark.derived!.kind)!.id,key:{}},locator:{path:ANCESTOR_PROOF}}],
        }));
        await publishMarkVertices(tx, contract, observations);
        index = await refreshMarkSets(tx, contract, index, observations.map(observation => observation.kind));
        const ids = await writeMarkStates(tx, contract, index, observations);
        for (const [position, mark] of group.entries()) written.set(mark.kind, ids[position]!);
      }
    } finally {
      bindWriteCapability(tx, binding);
    }
  });
}

export async function storedApplicability(owner: import('../adapters/database-owner.js').DatabaseOwner, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<KindApplicability[]> {
  return await withSpan('graph.applicability.stored',{},async () => await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readApplicability(tx,contract,snapshot)));
}

/**
 * A positive observation cites the immutable existence assertion, not a mutable entity. The choice of assertion is
 * unchanged by madarch-59r08: the first existence assertion this source states for the kind, whatever pass wrote it —
 * the record the reader would choose first. The store seeks that one assertion instead of hydrating the kind's
 * records, so a kind of ten thousand instances costs one subject's rows (ALX-3203).
 */
export async function assertProducedApplicability(tx: SqlExecutor, contract: GraphContract, kind: string, snapshot: ApplicabilitySnapshot, producer: string): Promise<void> {
  await withSpan('graph.applicability.instances',{},async () => {
    const now = (await tx.query<{now:string}>('SELECT clock_timestamp()::text AS now')).rows[0]!.now;
    const source = requireWriteCapability(tx).sourceUid;
    const existence = await readSourceExistenceIn(tx, kind, source, {validAt:now, recordedAt:now, contexts:[1]});
    if (existence !== undefined) await assertApplicability(tx,contract,kind,'applicable','Producer found instances',[{target:{kind:'system.assertion',key:{},uid:existence.id}}],snapshot,producer);
  });
}

/** Terminal producer status cites its immutable outcome assertion as the searched scope. */
export async function assertOutcomeApplicability(tx: SqlExecutor, contract: GraphContract, outcome: import('../fill/producer-outcomes.js').ProducerOutcomeDraft, evidenceUid: string, scope: string, snapshot?: ApplicabilitySnapshot): Promise<void> {
  // A completion never restates what the turn already stated: an inapplicable answer asserted its own mark with the
  // places it searched and the agent's evidence, and a stored inapplicable mark stays as the turn found it.
  if (outcome.outcome === 'inapplicable' || snapshot === undefined) return;
  await withSpan('graph.applicability.outcome', {}, async () => {
    const {manifest} = snapshot;
    if (!manifest.kinds.has(outcome.kind)) return;
    // A relation-only producer says nothing about the applicability of its anchor vertex kind.
    const plugin = manifest.plugins?.get(outcome.plugin);
    if (!plugin?.declaration?.produces.some(output =>
      (output.kind === outcome.kind || output.kind === '*') && output.edgeOnly === undefined)) return;
    const unknown = outcome.outcome === 'failed' || outcome.outcome === 'abstained';
    // An incomplete or scoped zero says nothing about the whole kind. Its outcome remains on the unit.
    if (!unknown && outcome.produced === 0 && (outcome.wholeProduct !== true || !producerClean(outcome))) return;
    const state = unknown ? 'unknown'
      : outcome.outcome === 'empty' && plugin?.declaration?.agent === undefined ? 'inapplicable'
      : outcome.produced > 0 ? 'applicable' : 'empty';
    const reason = `Producer ${outcome.plugin}; searched ${scope}; outcome ${outcome.outcome}; ${outcome.produced} instances${outcome.reason === undefined ? '' : `: ${outcome.reason}`}`;
    await assertApplicability(tx,contract,outcome.kind,state,reason,[{target:{kind:'system.assertion',uid:evidenceUid,key:{}}}],snapshot,outcome.plugin);
    await cascadeApplicability(tx,contract,snapshot);
  });
}

export async function declareProducerScope(tx: SqlExecutor, contract: GraphContract, kind: string, plugin: string): Promise<void> {
  await withSpan('graph.applicability.scope', {}, async () => {
    const binding = requireWriteCapability(tx);
    const subject = (await tx.query<{id:string}>('SELECT id::text FROM node WHERE uid=$1::uuid',[binding.unitUid])).rows[0];
    if (subject === undefined) throw new Error(`${import.meta.path}:133: producer unit identity is missing`);
    for (const [property,value] of Object.entries({produced_kind:kind,producer:plugin})) await writeAssertion(tx,contract,{sort:'vertex',kind:'system.unit',subjectId:subject.id,property,operation:'assert',value});
  });
}
