/** Per-product kind assertions and explicit absence propagation (0039 item 35). */
import { SQL_TRANSACTION_KINDS, type SqlExecutor } from '../sql-driver.js';
import type { GraphContract, EvidenceDraft, EntityRefDraft, VertexDraft } from './contract.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { PluginLockEntry } from '../plugin/lock.js';
import { byCodePoint } from '../model/order.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import { withSpan } from '../obs/trace.js';
import { readKindAssertions, readKindsAssertions } from './records.js';
import { bindWriteCapability, publishGraphDrafts, requireWriteCapability, writeAssertion } from './write.js';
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

/** Apply freshness to the latest assertion in each stream before selecting the kind's opinion. */
async function currentMarks(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<Map<string, CurrentMark>> {
  const now = await withSpan('graph.applicability.clock', {}, async () => (await tx.query<{now:string}>('SELECT clock_timestamp()::text AS now')).rows[0]!.now);
  const selectors = {validAt:now,recordedAt:now,contexts:[1]};
  const [kinds = [], links = [], marks = [], producers = []] = await readKindsAssertions(tx, [
    {sort:'vertex',kind:'manifest.kind',fields:['name']},
    {sort:'edge',kind:'system.applicability-kind',fields:[]},
    {sort:'vertex',kind:KIND,fields:['state','reason']},
    {sort:'vertex',kind:'plugin',fields:['installation']},
  ], {...selectors,contract});
  const byKind = new Map(kinds.map(row => [row.id, String(row.values.name)]));
  const targetOf = new Map(links.map(link => [link.from, byKind.get(link.to!)]));
  const installation = (producer: string) => JSON.stringify(['system-engine', producer]);
  const cascadeInstallation = installation(CASCADE_SOURCE);
  const names = new Map([...snapshot.locks.keys(), 'profile-markers'].map(name => [installation(name), name]));
  const producerOf = new Map(producers.map(row => [row.uid, row.values.installation]));
  const live = new Map<string, { kind: string; state: StoredAssertion }>();
  const derived = new Map<string, { kind: string; state: StoredAssertion; parent: string }>();
  const rows = new Map<string, typeof marks[number]>();
  for (const mark of marks) {
    const kind = targetOf.get(mark.id);
    if (kind === undefined || !snapshot.manifest.kinds.has(kind)) continue;
    rows.set(kind, mark);
    const byId = new Map(mark.assertions.filter(row => row.property === 'state').map(row => [row.id, row]));
    for (const {id} of selectAssertions([...byId.values()], selectors).candidates) {
      const state = byId.get(id)!;
      const installed = producerOf.get(state.source);
      if (installed === cascadeInstallation) {
        const parent = proofTarget(state, ANCESTOR_PROOF)?.targetUid;
        if (parent !== undefined && state.value === 'inapplicable') derived.set(id, {kind, state, parent});
        continue;
      }
      const producer = typeof installed === 'string' ? names.get(installed) : undefined;
      if (producer === undefined) continue;
      const proof = fingerprint(snapshot, state.source, producer, kind);
      if (proof !== undefined && proofTarget(state, SOURCE_PROOF)?.key.digest === canonicalJsonDigest(proof)) {
        live.set(id, {kind, state});
      }
    }
  }
  // A derived observation can stand only on its exact, still applicable absence evidence.
  let added = true;
  while (added) {
    added = false;
    for (const [id, entry] of derived) {
      const parent = live.get(entry.parent);
      if (parent?.state.value !== 'inapplicable' ||
        !snapshot.manifest.kinds.get(entry.kind)?.applicability?.dependencies.includes(parent.kind)) continue;
      live.set(id, entry);
      derived.delete(id);
      added = true;
    }
  }
  const candidates = new Map<string, StoredAssertion[]>();
  for (const {kind, state} of live.values()) {
    const entries = candidates.get(kind) ?? [];
    entries.push(state);
    candidates.set(kind, entries);
  }
  const result = new Map<string, CurrentMark>();
  for (const [kind, assertions] of candidates) {
    const {selected, contested} = selectAssertions(assertions, selectors);
    const state = assertions.find(row => row.id === selected?.id)!;
    const reason = selectAssertions(rows.get(kind)!.assertions.filter(row => row.property === 'reason' && row.source === state.source), selectors).selected?.value;
    const sourceProof = proofTarget(state, SOURCE_PROOF);
    const parent = proofTarget(state, ANCESTOR_PROOF);
    const ancestor = parent === undefined ? undefined : live.get(parent.targetUid)?.kind;
    result.set(kind, {
      id: state.id, kind, state: state.value === 'failed' ? 'unknown' : state.value as ApplicabilityState,
      reason: String(reason ?? ''), evidence: state.evidence.filter(uid => uid !== sourceProof?.targetUid),
      contested, ...(ancestor === undefined ? {} : {ancestor}),
    });
  }
  // A changed catalogue can expose a different live path before another fill materializes that path.
  const ordered = [...snapshot.manifest.kinds.values()].sort((a,b) => byCodePoint(a.name,b.name));
  added = true;
  while (added) {
    added = false;
    for (const kind of ordered) {
      if (result.get(kind.name)?.state === 'inapplicable') continue;
      const dependency = [...(kind.applicability?.dependencies ?? [])].sort(byCodePoint)
        .find(name => result.get(name)?.state === 'inapplicable');
      if (dependency === undefined) continue;
      const parent = result.get(dependency)!;
      const contested = result.delete(kind.name);
      result.set(kind.name, {
        id: parent.id, kind: kind.name, state: 'inapplicable', ancestor: dependency,
        reason: `Inapplicable because ${dependency} is inapplicable: ${parent.reason}`,
        evidence: [parent.id], contested, derived: { id: parent.id, kind: dependency },
      });
      added = true;
    }
  }
  return result;
}

export async function readApplicability(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<KindApplicability[]> {
  return await withSpan('graph.applicability.read', {}, async () =>
    [...(await currentMarks(tx, contract, snapshot)).values()]
      .sort((a,b) => byCodePoint(a.kind,b.kind))
      .map(({kind,state,reason,evidence,contested,ancestor}) =>
        ({kind,state,reason,evidence,contested,...(ancestor === undefined ? {} : {ancestor})})));
}

/** The host binds a direct observation to the producer and declaration the run pinned. */
export async function assertApplicability(tx: SqlExecutor, contract: GraphContract, kind: string, state: Exclude<ApplicabilityState,'not-searched'>, reason: string, evidence: readonly EvidenceDraft[], snapshot: ApplicabilitySnapshot, producer: string): Promise<string> {
  if (evidence.length === 0 || evidence.some(entry =>
    entry.locator?.path === SOURCE_PROOF || entry.locator?.path === ANCESTOR_PROOF)) {
    throw new Error(`${import.meta.path}:1: EVIDENCE_INVALID applicability requires searched evidence and reserves its service locators`);
  }
  const binding = requireWriteCapability(tx);
  const proof = fingerprint(snapshot, binding.sourceUid, producer, kind);
  if (proof === undefined) {
    throw new Error(`${snapshot.manifest.file}:1: ${producer} has no pinned vertex declaration for applicability of ${kind}`);
  }
  const target = {kind:'system.content-snapshot', key:{digest:canonicalJsonDigest(proof)}};
  try {
    bindWriteCapability(tx, {...binding, permissions: [
      ...binding.permissions, {kind:target.kind,properties:['*'],assert:true,retractOwn:false},
    ]});
    await publishGraphDrafts(tx, contract, {
      vertices: [{...target, values:{content:canonicalJson(proof)},producer:binding.sourceUid,producerVersion:binding.contractVersion}],
      edges: [], removals: [],
    });
  } finally {
    bindWriteCapability(tx, binding);
  }
  return await writeApplicability(tx,contract,kind,state,reason,[...evidence,{target,locator:{path:SOURCE_PROOF}}]);
}

/** Uses the authenticated source. A different producer adds a rival assertion, never overwrites it. */
async function writeApplicability(tx: SqlExecutor, contract: GraphContract, kind: string, state: Exclude<ApplicabilityState,'not-searched'>, reason: string, evidence: readonly EvidenceDraft[]): Promise<string> {
  return await withSpan('graph.applicability.assert', {'graph.kind':kind}, async () => {
    if (reason.trim() === '' || evidence.length === 0) throw new Error(`${import.meta.path}:35: EVIDENCE_INVALID applicability requires what was searched and graph evidence`);
    const binding = requireWriteCapability(tx);
    const product: EntityRefDraft = { kind:'system.product',uid:binding.productUid,key:{} };
    const target: EntityRefDraft = { kind:'manifest.kind',key:{name:kind} };
    const draft: VertexDraft = { kind:KIND,key:{},keyEdges:{[product.kind]:product,kind:target},values:{reason},producer:binding.sourceUid,producerVersion:binding.contractVersion,evidence };
    await publishGraphDrafts(tx,contract,{vertices:[draft],edges:[],removals:[]});
    const now = (await tx.query<{now:string}>('SELECT clock_timestamp()::text AS now')).rows[0]!.now;
    const kinds = await readKindAssertions(tx,'vertex','manifest.kind',['name']);
    const targetId = kinds.find(row => row.values['name'] === kind)?.id;
    const links = await readKindAssertions(tx,'edge','system.applicability-kind',[],{validAt:now,recordedAt:now});
    const markId = links.find(link => link.to === targetId)?.from;
    const [mark] = markId === undefined ? [] : await readKindAssertions(
      tx,'vertex',KIND,['state','reason'],{contract,validAt:now,recordedAt:now,subjectIds:[markId]},
    );
    if (!mark) throw new Error(`${import.meta.path}:46: TARGET_MISSING applicability ${kind}`);
    const selectors = {validAt:now,recordedAt:now,contexts:[1]};
    const own = mark.assertions.filter(row => row.source === binding.sourceUid);
    const latest = (property: string) => selectAssertions(own.filter(row => row.property === property),selectors).selected;
    const previousId = latest('state')?.id;
    const previous = own.find(row => row.id === previousId);
    // Evidence is part of this observation's identity. The graph's ordinary same-value reuse
    // would attach the new proof to the old assertion and revive paths that cite that exact UID.
    const supplied = evidence.at(-1)!;
    const proof = previous === undefined ? undefined : proofTarget(previous, String(supplied.locator?.path));
    const changedProof = supplied.target.uid === undefined
      ? proof?.key.digest !== supplied.target.key.digest
      : proof?.targetUid !== supplied.target.uid;
    const reasonAssertion = latest('reason');
    const changedReason = previous !== undefined && reasonAssertion !== null && reasonAssertion.recordedSequence > previous.recordedSequence;
    const append = previous?.value === state && (changedProof || changedReason);
    return await writeAssertion(tx,contract,{
      sort:'vertex',kind:KIND,subjectId:String(mark.id),property:'state',operation:'assert',value:state,evidence,
      ...(append ? { append:true } : {}),
    });
  });
}

/** Materialize newly derived paths for provenance, under the cascade's own source. */
export async function cascadeApplicability(tx: SqlExecutor, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<void> {
  await withSpan('graph.applicability.cascade',{},async () => {
    const marks = await currentMarks(tx,contract,snapshot);
    if (![...marks.values()].some(mark => mark.derived !== undefined)) return;
    const binding = requireWriteCapability(tx);
    const {startupBinding} = await import('./manifest-publication.js');
    const written = new Map<string, string>();
    try {
      await startupBinding(tx, contract, CASCADE_SOURCE);
      for (const mark of marks.values()) {
        const parent = mark.derived;
        if (parent === undefined) continue;
        const uid = written.get(parent.kind) ?? parent.id;
        written.set(mark.kind, await writeApplicability(tx,contract,mark.kind,'inapplicable',mark.reason,[
          {target:{kind:'system.assertion',uid,key:{}},locator:{path:ANCESTOR_PROOF}},
        ]));
      }
    } finally {
      bindWriteCapability(tx, binding);
    }
  });
}

export async function storedApplicability(owner: import('../adapters/database-owner.js').DatabaseOwner, contract: GraphContract, snapshot: ApplicabilitySnapshot): Promise<KindApplicability[]> {
  return await withSpan('graph.applicability.stored',{},async () => await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readApplicability(tx,contract,snapshot)));
}

/** A positive observation cites the immutable existence assertion, not a mutable entity. */
export async function assertProducedApplicability(tx: SqlExecutor, contract: GraphContract, kind: string, snapshot: ApplicabilitySnapshot, producer: string): Promise<void> {
  await withSpan('graph.applicability.instances',{},async () => {
    const now = (await tx.query<{now:string}>('SELECT clock_timestamp()::text AS now')).rows[0]!.now;
    const source = requireWriteCapability(tx).sourceUid;
    const records = await readKindAssertions(tx,'vertex',kind,[],{contract,validAt:now,recordedAt:now});
    const assertion = records.flatMap(record => record.selectedAssertions).find(row => row.property === '$exists' && row.source === source && row.value === true);
    if (assertion !== undefined) await assertApplicability(tx,contract,kind,'applicable','Producer found instances',[{target:{kind:'system.assertion',key:{},uid:assertion.id}}],snapshot,producer);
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
