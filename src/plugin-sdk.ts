/**
 * The TypeScript SDK of a madarch extraction plugin (decision 0035, item 8):
 * the protocol, the heartbeat, cancellation and batching, so the author
 * writes one function — `extract(unit, context)` — and nothing of the wire.
 *
 * A plugin's `main.ts` is:
 *
 *     import { definePlugin } from 'madarch-plugin-sdk';
 *
 *     await definePlugin({
 *       contract: { vertices: [{ kind: 'file', key: ['path'], fields: [{ name: 'path', type: 'text', meaning: 'the path', example: 'a.ts', required: true }, { name: 'size', type: 'integer', meaning: 'its size', example: 12, required: false }] }], edges: [] },
 *       extract(unit) {
 *         return { vertices: [{ kind: 'file', key: unit.key, values: { size: 12 } }], end: { state: 'complete' } };
 *       },
 *     });
 *
 * The function is called for every unit the host hands over, as many at once as
 * the contract's `limits.maxParallelUnits` allows; throwing is answered to the
 * host as that unit's failure with the error's message, and the returning of a
 * value is answered as its result. Nothing else is the author's to write: the
 * introduction, the heartbeats, the answers to pause, resume, stop and cancel
 * and the exit are the SDK's.
 */

import { createHash } from 'node:crypto';

/** The protocol version this SDK speaks. */
export const PROTOCOL_VERSION = 'madarch.plugins/4';

/** The reader's request, as the host names it (decision 0037): a repository root the plugin sees, a blob id and lines. */
export interface PluginReadRequest {
  readonly repository: string;
  readonly blob: string;
  readonly from?: number;
  readonly to?: number;
}

/** What a read answers: the lines' text, the blob's counts, and whether it is text at all. */
export interface PluginReadResult {
  readonly text: string;
  readonly lines: number;
  readonly bytes: number;
  readonly binary: boolean;
}

/** One graph read a plugin may declare. */
export type GraphReadName = 'ownFacts' | 'files' | 'value' | 'removedEnds' | 'unevidenced';

export type KeyValues = Readonly<Record<string, string | number | boolean>>;

/** One entity named by its kind and key values. */
export interface EntityRef {
  readonly keyEdges?: Readonly<Record<string, EntityRef>>;
  readonly kind: string;
  readonly key: KeyValues;
}

/** Where one value was read. */
export interface Evidence {
  readonly target: EntityRef;
  readonly source?: EntityRef;
  readonly commit?: string;
  readonly digest?: string;
  readonly path?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
}

/** One vertex a unit produced: its key, and the field values of one opinion with the evidence it stands on. */
export interface VertexResult {
  readonly keyEdges?: Readonly<Record<string, EntityRef>>;
  readonly kind: string;
  readonly key: KeyValues;
  readonly values?: Readonly<Record<string, unknown>>;
  readonly evidence?: Evidence;
}

/** One edge a unit produced: its ends, and the field values of one opinion with the evidence it stands on. */
export interface EdgeResult {
  readonly kind: string;
  readonly from: EntityRef;
  readonly to: EntityRef;
  readonly discriminator?: string;
  readonly values?: Readonly<Record<string, unknown>>;
  readonly evidence?: Evidence;
}

/** How one unit ended. */
export type UnitEnd = { readonly state: 'complete' } | { readonly state: 'partial'; readonly cause: string } | { readonly state: 'inapplicable'; readonly searched: string; readonly evidence: readonly Evidence[] };

/**
 * One place a unit could not read: a file, the line it stands on and the cause. The unit states everything else it read,
 * and the host records these as the unit's problems, so one unreadable file never costs the rest of the answer.
 */
export interface UnitProblem {
  /** The repository the file belongs to, when the product spans several. */
  readonly repository?: string;
  /** The repository-relative path of the file the problem stands in. */
  readonly path: string;
  /** The line the problem opens at, 1-based. */
  readonly line: number;
  /** The column the problem opens at, 1-based, when the reader has one. */
  readonly column?: number;
  /** What could not be read, in words a person can act on. */
  readonly message: string;
}

/** One unit's answer. */
export interface UnitResult {
  readonly vertices?: readonly VertexResult[];
  readonly edges?: readonly EdgeResult[];
  readonly removals?: readonly EntityRef[];
  /** The places the unit could not read; the answer's vertices and edges still stand. */
  readonly problems?: readonly UnitProblem[];
  readonly end: UnitEnd;
}

/** The covered source snapshot (decision 0039, items 18 and 26). */
export interface ReconciliationScope {
  /** Explicit parent identity bounding the covered source; no product kind is assumed. */
  readonly parent?: EntityRef;
  readonly repository?: string;
  readonly commit?: string;
}

/**
 * What one reconciliation read covered (0039 item 24): the subjects a missing position speaks for. The unit kind is
 * covered inside `keys` — every key of the kind when the read names no keys, and no key at all when a path bounded the
 * read, because such a read cannot enumerate the keys it looked at. An own-kind support the read resolved, and every
 * edge of the named kinds, carry their position in `revisions` instead. A subject outside this coverage is one the read
 * did not look at, so a batch makes no claim about it.
 */
export interface ReconciliationCoverage {
  readonly vertices?: { readonly kind: string; readonly keys?: readonly KeyValues[] };
  readonly edges: readonly string[];
}

/** Only the authenticated plugin's current facts in a covered scope. */
export interface OwnFacts {
  readonly vertices: readonly VertexResult[];
  readonly edges: readonly EdgeResult[];
  /**
   * The last recorded sequence of this source's stream for every subject the read covered, whether the subject stands
   * or was retracted (0039 item 24). Absent, the answer named none, and a batch decided from it carries no preconditions.
   */
  readonly revisions?: readonly SubjectRevision[];
  /**
   * The subjects the read covered. Absent, the answer claims no absence: a batch decided from it carries a precondition
   * only for a subject the answer named a position for.
   */
  readonly coverage?: ReconciliationCoverage;
  /** Immutable evidence targets (with optional bound source) referenced by prior facts whose upstream support was already withdrawn in the graph. */
  readonly withdrawnEvidenceTargets?: readonly (EntityRef | { readonly target: EntityRef; readonly source?: EntityRef })[];
  /** Declared evidence-support relation (target kind, support edge kind, and direction from target). */
  readonly evidenceSupport?: EvidenceSupportDeclaration;
}

/** Declared evidence-support binding used by writer and reconciliation packer. */
export interface EvidenceSupportDeclaration {
  readonly kind: string;
  readonly edgeKind: string;
  readonly direction: 'from' | 'to';
}

/** One subject a graph read and a batch name: a vertex by kind and key, an edge by kind and ends (0035, item 3). */
export type SubjectRef =
  | { readonly sort: 'vertex'; readonly kind: string; readonly key: KeyValues; readonly keyEdges?: Readonly<Record<string, EntityRef>> }
  | { readonly sort: 'edge'; readonly kind: string; readonly from: EntityRef; readonly to: EntityRef; readonly discriminator?: string };

/** The last recorded sequence of this source's stream for one subject, retracted subjects included. */
export interface SubjectRevision {
  readonly subject: SubjectRef;
  readonly recordedSequence: string;
}

/** One subject an operation touches, and the sequence the read that decided it saw; absent, this source asserted it never. */
export interface Precondition {
  readonly subject: SubjectRef;
  readonly recordedSequence?: string;
}

/** One explicit difference submitted to the one writer. */
export interface ReconciliationWrite {
  readonly operation: 'add' | 'update' | 'remove';
  readonly vertex?: VertexResult;
  readonly edge?: EdgeResult;
  readonly evidence?: Evidence;
}

export function codePointOrder(left: string, right: string): number {
  if (left === right) return 0;
  for (let at = 0; at < Math.min(left.length, right.length);) {
    const a = left.codePointAt(at)!;
    const b = right.codePointAt(at)!;
    if (a !== b) return a - b;
    at += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

/** Canonical JSON values; object field order is not a source change. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort(codePointOrder).map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The characters of a key or a group name a diagnostic reports before it states how much it left out (ALX-2170): the host
 * reads one message per line, so a refusal that carried a key of a megabyte would weigh more than the answer it travels
 * in and stop the whole plugin instead of failing the unit it names.
 */
const diagnosticKeyChars = 160;

function describeKey(text: string): string {
  if (text.length <= diagnosticKeyChars) return text;
  const runes = Array.from(text.slice(0, diagnosticKeyChars * 2));
  return `${runes.slice(0, diagnosticKeyChars).join('')}… (${String(Buffer.byteLength(text))} bytes, elided)`;
}

function presentValues(values: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== undefined));
}

/** The subject a vertex subject names: its kind, its key and its parent roles, with no uid (0035, item 3). */
function vertexSubject(fact: VertexResult | (EntityRef & { readonly evidence?: Evidence })): SubjectRef {
  const keyEdges = fact.keyEdges;
  return { sort: 'vertex', kind: fact.kind, key: fact.key, ...(keyEdges === undefined || Object.keys(keyEdges).length === 0 ? {} : { keyEdges }) };
}

/** The subject an edge subject names: its kind, its ends and what tells repeats apart, an empty discriminator no repeat. */
function edgeSubject(fact: EdgeResult): SubjectRef {
  return { sort: 'edge', kind: fact.kind, from: fact.from, to: fact.to, ...(fact.discriminator === undefined || fact.discriminator === '' ? {} : { discriminator: fact.discriminator }) };
}

/**
 * Decision 0039 item 24 (clarification of 2026-11-18): a batch carries the sequence its read saw for every subject it
 * touches, and the key of the operation is derived from the operation together with those preconditions. A subject of
 * the reconciled kind inside the read's keys, or an edge of a kind the read answered, that the answer named no position
 * for is one this source never asserted, and the batch states that absence — so a repeated `add` after a retraction
 * carries the retraction's sequence and becomes a different operation. A support of the unit kind outside the keys, a
 * support of another kind, and an edge of a kind the read did not answer are outside the read's coverage: the read said
 * nothing about them, so the batch claims nothing, while a position the answer does name is always stated.
 */
export function batchPreconditions(operation: FactsOperation, kind: string, facts: Pick<OwnFacts, 'revisions' | 'coverage'>): Precondition[] {
  return preconditionsFor(kind, facts)(operation);
}

function preconditionsFor(kind: string, facts: Pick<OwnFacts, 'revisions' | 'coverage'>): (operation: FactsOperation) => Precondition[] {
  const known = new Map((facts.revisions ?? []).map((revision) => [canonical(revision.subject), revision.recordedSequence]));
  const coverage = facts.coverage;
  const coveredKeys = coverage?.vertices?.keys === undefined ? undefined : new Set(coverage.vertices.keys.map(key => canonical(key)));
  const covers = (subject: SubjectRef): boolean => {
    if (coverage === undefined) return false;
    if (subject.sort === 'edge') return coverage.edges.includes(subject.kind);
    return coverage.vertices !== undefined && subject.kind === coverage.vertices.kind
      && (coveredKeys === undefined || coveredKeys.has(canonical(subject.key)));
  };
  return (operation) => {
    const conditions = new Map<string, Precondition>();
    const add = (subject: SubjectRef): void => {
      const held = canonical(subject);
      if (conditions.has(held)) return;
      const recordedSequence = known.get(held);
      if (recordedSequence !== undefined) { conditions.set(held, { subject, recordedSequence }); return; }
      if (covers(subject)) conditions.set(held, { subject });
    };
    for (const fact of operation.vertices ?? []) if (fact.kind === kind) add(vertexSubject(fact));
    for (const fact of operation.removals ?? []) if (fact.kind === kind) add(vertexSubject(fact));
    for (const fact of operation.edgeRemovals ?? []) add(edgeSubject(fact));
    for (const fact of operation.edges ?? []) add(edgeSubject(fact));
    return [...conditions.entries()].sort(([left], [right]) => codePointOrder(left, right)).map(([, condition]) => condition);
  };
}

/**
 * Decision 0039 items 18 and 26: reconcile only this source, never sweep an
 * incomplete scan. Evidence changes alone do not turn equal values into updates.
 */
export function reconcileFacts(source: UnitResult, current: OwnFacts, scope: ReconciliationScope, ownership?: { readonly kind: string; readonly keys: readonly KeyValues[] }, immutable?: ReadonlySet<string>): ReconciliationWrite[] {
  const writes: ReconciliationWrite[] = [];
  const selected = ownership === undefined ? undefined : new Set(ownership.keys.map(key => canonical(key)));
  const support = (fact: VertexResult | EdgeResult): boolean => ownership !== undefined && 'key' in fact && fact.kind === ownership.kind && !selected!.has(canonical(fact.key));
  if (scope.repository !== undefined && scope.parent === undefined) throw new Error(`${import.meta.filename}:1: repository reconciliation requires an explicit parent identity`);
  const underParent = (ref: EntityRef): boolean => canonical(ref) === canonical(scope.parent) || Object.values(ref.keyEdges ?? {}).some(underParent);
  const covered = (fact: VertexResult | EdgeResult): boolean => scope.parent === undefined || ('key' in fact ? underParent(fact) : underParent(fact.from) || underParent(fact.to));

  const index = <T extends VertexResult | EdgeResult>(type: 'vertex' | 'edge', facts: readonly T[], identity: (fact: T) => string): Map<string, T> => {
    const indexed = new Map<string, T>();
    for (const fact of facts.filter(covered)) {
      const key = identity(fact);
      if (indexed.has(key)) throw new Error(`${import.meta.filename}:1: duplicate ${type} identity in reconciliation: ${key}`);
      indexed.set(key, fact);
    }
    return indexed;
  };
  const withdrawnBoundPairs = new Set<string>();
  const withdrawnAnyTargets = new Set<string>();
  if (source.end.state === 'complete' && (source.problems?.length ?? 0) === 0) {
    for (const entry of current.withdrawnEvidenceTargets ?? []) {
      const target = 'target' in entry ? entry.target : entry;
      if (immutable !== undefined && !immutable.has(target.kind)) continue;
      const boundSource = 'target' in entry ? entry.source : undefined;
      withdrawnAnyTargets.add(canonical(target));
      if (boundSource !== undefined) withdrawnBoundPairs.add(canonical([target, boundSource]));
    }
    if (immutable !== undefined && immutable.size > 0) {
      const edgeId = (edge: EdgeResult): string => canonical([edge.kind, edge.from, edge.to, edge.discriminator ?? '']);
      for (const fact of source.edges ?? []) if (!covered(fact)) throw new Error(`${import.meta.filename}:1: source edge is outside the reconciliation parent scope`);
      const beforeEdges = index('edge', current.edges, edgeId);
      const afterEdges = index('edge', source.edges ?? [], edgeId);
      for (const [key, edge] of beforeEdges) {
        if (!afterEdges.has(key) && immutable.has(edge.from.kind)) {
          withdrawnBoundPairs.add(canonical([edge.from, edge.to]));
          withdrawnAnyTargets.add(canonical(edge.from));
        }
      }
    }
  }
  const compare = <T extends VertexResult | EdgeResult>(type: 'vertex' | 'edge', desired: readonly T[], existing: readonly T[], identity: (fact: T) => string): void => {
    for (const fact of desired) if (!covered(fact)) throw new Error(`${import.meta.filename}:1: source ${type} is outside the reconciliation parent scope`);
    const before = index(type, existing, identity), after = index(type, desired, identity);
    for (const key of [...after.keys()].sort(codePointOrder)) {
      const fact = after.get(key)!;
      const previous = before.get(key);
      if (previous !== undefined && support(fact)) continue;
      const sourceChanged = fact.evidence?.source !== undefined
        && (previous?.evidence?.source === undefined || canonical(previous.evidence.source) !== canonical(fact.evidence.source));
      const previousWithdrawn = previous?.evidence?.target !== undefined && (
        previous.evidence.source !== undefined
          ? withdrawnBoundPairs.has(canonical([previous.evidence.target, previous.evidence.source]))
          : withdrawnAnyTargets.has(canonical(previous.evidence.target))
      );
      const evidenceRetracted = previousWithdrawn && fact.evidence?.target !== undefined && (canonical(previous.evidence.target) !== canonical(fact.evidence.target) || sourceChanged);
      if (previous !== undefined && canonical(presentValues(previous.values)) === canonical(presentValues(fact.values)) && !evidenceRetracted && !sourceChanged) continue;
      writes.push({ operation: previous === undefined ? 'add' : 'update', [type]: fact, ...(fact.evidence === undefined ? {} : { evidence: fact.evidence }) });
    }
    if (source.end.state !== 'complete' || (source.problems?.length ?? 0) > 0) return;
    for (const key of [...before.keys()].sort(codePointOrder)) {
      if (!after.has(key)) {
        const fact = before.get(key)!;
        if (support(fact)) continue;
        // A kind the plugin declares immutable is evidence by its content, not a fact its producer holds up to date:
        // a stale one is no retirement candidate at all (decision 0039 item 28; `code.commit` is the standing case).
        // Its own stale edges are still reconciled normally — the exclusion is the vertex, never the relations.
        if (type === 'vertex' && immutable?.has(fact.kind) === true) continue;
        const evidence = fact.evidence;
        writes.push({ operation: 'remove', [type]: fact, ...(evidence === undefined ? {} : { evidence }) });
      }
    }
  };
  compare('vertex', source.vertices ?? [], current.vertices, (vertex) => canonical([vertex.kind, vertex.key, vertex.keyEdges ?? {}]));
  compare('edge', source.edges ?? [], current.edges, (edge) => canonical([edge.kind, edge.from, edge.to, edge.discriminator ?? '']));
  return writes;
}

/**
 * The bytes one protocol message may weigh, without the newline that delimits it: the host refuses a longer line and
 * its defaults take this number as they are (`src/plugin/host-limits.ts`), so this is the one bound both sides count
 * against. The packing target below stays half of it, which leaves room for the RPC envelope and operation metadata.
 */
export const PLUGIN_MESSAGE_BYTES = 1_048_576;
const reconciliationBytes = PLUGIN_MESSAGE_BYTES / 2;
const reconciliationFacts = 500;
/** One atomic group of a final reconciliation: its immutable body and the key that names it inside the receipt. */
export interface ReconciliationGroup {
  readonly key: string;
  readonly operation: FactsOperation;
}
/**
 * One atomic group as the final request carries it: its canonical key, its body and the revision terms the read that
 * decided it recorded. The terms are part of the key and part of the wire size, so a group is measured as it is sent.
 */
export interface DecidedReconciliationGroup extends ReconciliationGroup {
  readonly preconditions?: readonly Precondition[];
}

/**
 * Pack atomic dependency groups, not individual facts, into deterministic requests. The `terms` are the preconditions the
 * caller attaches to every operation it receives: they travel in the request beside the body, so a pack is measured with
 * them and two groups that each fit alone are never glued into one request their terms push past the bound (ALX-2170).
 */
export function* reconciliationBatches(writes: readonly ReconciliationWrite[], contract: ContractDeclaration, unit: Unit, terms?: (operation: FactsOperation) => readonly Precondition[], evidenceSupport?: EvidenceSupportDeclaration): Generator<FactsOperation> {
  for (const packed of reconciliationPacking(writes, contract, unit, false, undefined, terms, evidenceSupport)) yield packed as FactsOperation;
}

/**
 * The same groups, packed WHOLE: a final reconciliation hands the writer each atomic group as its own entry, so the
 * writer applies or defers a group and never splits one. The established packing keeps its bounds — 512 KiB and 500
 * facts — measured with the group metadata the request carries.
 */
export function* reconciliationGroupBatches(writes: readonly ReconciliationWrite[], contract: ContractDeclaration, unit: Unit, decide?: (group: ReconciliationGroup) => DecidedReconciliationGroup, evidenceSupport?: EvidenceSupportDeclaration): Generator<readonly DecidedReconciliationGroup[]> {
  for (const packed of reconciliationPacking(writes, contract, unit, true, decide, undefined, evidenceSupport)) yield packed as readonly DecidedReconciliationGroup[];
}

function* reconciliationPacking(writes: readonly ReconciliationWrite[], contract: ContractDeclaration, unit: Unit, whole: boolean, decide?: (group: ReconciliationGroup) => DecidedReconciliationGroup, terms?: (operation: FactsOperation) => readonly Precondition[], evidenceSupport?: EvidenceSupportDeclaration): Generator<FactsOperation | readonly DecidedReconciliationGroup[]> {
  const identity = (ref: EntityRef): string => canonical([ref.kind, ref.key, ref.keyEdges ?? {}]);
  const phases = ['vertices', 'edges', 'edgeRemovals', 'removals'] as const;
  type Phase = (typeof phases)[number];
  type Fact = VertexResult | EdgeResult | (EntityRef & { readonly evidence?: Evidence });
  type Batch = Partial<Record<Phase, Fact[]>>;
  const retired = new Set(writes.filter(write => write.operation === 'remove' && write.vertex !== undefined).map(write => identity(write.vertex!)));
  // Keep implicit retractions in dependency analysis: retiring an old target must stay with its replacement.
  const implicit = (write: ReconciliationWrite): boolean => write.edge !== undefined && write.operation === 'remove' && (retired.has(identity(write.edge.from)) || retired.has(identity(write.edge.to)));
  const roots = writes.map((_, index) => index);
  const root = (index: number): number => {
    if (roots[index] !== index) roots[index] = root(roots[index]!);
    return roots[index]!;
  };
  const join = (left: number, right: number): void => { roots[root(right)] = root(left); };
  const additions = new Map<string, number>();
  const removals = new Map<string, number>();
  writes.forEach((write, index) => {
    if (write.vertex !== undefined) (write.operation === 'remove' ? removals : additions).set(identity(write.vertex), index);
  });
  const keys = (unit.inputs as { keys?: readonly KeyValues[] } | undefined)?.keys;
  if (keys !== undefined) {
    const selected = new Set(keys.map(key => canonical(key)));
    const witnesses = new Map<string, number>();
    const candidates = writes.map((write, index) => ({ write, index })).filter(({ write }) => write.operation === 'add' && write.edge !== undefined && write.edge.from.kind === unit.kind && selected.has(canonical(write.edge.from.key)) && write.edge.to.kind === unit.kind)
      .sort((a, b) => codePointOrder(canonical([a.write.edge!.kind, a.write.edge!.from, a.write.edge!.to, a.write.edge!.discriminator ?? '']), canonical([b.write.edge!.kind, b.write.edge!.from, b.write.edge!.to, b.write.edge!.discriminator ?? ''])));
    for (const { write, index } of candidates) {
      const key = identity(write.edge!.to);
      if (!witnesses.has(key)) witnesses.set(key, index);
    }
    writes.forEach((write, index) => {
      if (write.operation !== 'add' || write.vertex === undefined || write.vertex.kind !== unit.kind || selected.has(canonical(write.vertex.key))) return;
      const key = identity(write.vertex);
      const witness = witnesses.get(key);
      if (witness === undefined) throw new Error(`${import.meta.filename}:246: reconciliation unit ${unit.unitId} support ${key} has no added edge from a selected key`);
      join(index, witness);
    });
  }
  const supportEdgesByPair = new Map<string, number[]>();
  const recordSupportEdge = (pairKey: string, index: number): void => {
    const list = supportEdgesByPair.get(pairKey);
    if (list === undefined) supportEdgesByPair.set(pairKey, [index]);
    else list.push(index);
  };
  writes.forEach((write, index) => {
    if (write.operation !== 'add' || write.edge === undefined) return;
    const fromId = identity(write.edge.from);
    const toId = identity(write.edge.to);
    if (evidenceSupport !== undefined) {
      if (write.edge.kind !== evidenceSupport.edgeKind) return;
      const pairKey = evidenceSupport.direction === 'from'
        ? canonical([fromId, toId])
        : canonical([toId, fromId]);
      recordSupportEdge(pairKey, index);
    } else {
      recordSupportEdge(canonical([fromId, toId]), index);
      recordSupportEdge(canonical([toId, fromId]), index);
    }
  });
  const constrained = new Map<string, number>();
  writes.forEach((write, index) => {
    const evidence = write.vertex?.evidence ?? write.edge?.evidence;
    if (write.operation === 'add' && evidence?.source !== undefined
      && (evidenceSupport === undefined || evidence.target.kind === evidenceSupport.kind)) {
      const supportIndices = supportEdgesByPair.get(canonical([identity(evidence.target), identity(evidence.source)]));
      if (supportIndices !== undefined) {
        for (const supportIndex of supportIndices) join(index, supportIndex);
      }
    }
    if (write.vertex !== undefined) {
      const vertices = write.operation === 'remove' ? removals : additions;
      for (const parent of Object.values(write.vertex.keyEdges ?? {})) {
        const dependency = vertices.get(identity(parent));
        if (dependency !== undefined) join(index, dependency);
      }
    }
    if (write.edge === undefined) return;
    const edge = write.edge;
    const declaration = contract.edges.find(kind => kind.kind === edge.kind);
    const required = declaration !== undefined && [declaration.cardinality.from, declaration.cardinality.to].some(bound => bound === 'one' || bound === 'some');
    for (const side of ['from', 'to'] as const) {
      const endpoint = edge[side];
      const added = additions.get(identity(endpoint));
      const bound = side === 'from' ? declaration?.cardinality.to : declaration?.cardinality.from;
      if (added !== undefined && required) join(index, added);
      const removed = removals.get(identity(endpoint));
      if (write.operation === 'remove' && removed !== undefined) join(index, removed);
      if (bound === undefined || bound === 'many') continue;
      const key = canonical([edge.kind, side, identity(endpoint)]);
      const previous = constrained.get(key);
      if (previous !== undefined) join(index, previous);
      constrained.set(key, index);
    }
  });
  // Existing unions describe atomicity. Endpoint existence is instead a directed
  // dependency, so an optional fan-out does not become one oversized operation.
  const produced = new Map<string, number>();
  writes.forEach((write, index) => {
    if (write.operation === 'add' && write.vertex !== undefined) produced.set(identity(write.vertex), root(index));
  });
  const dependencies = new Map<number, Set<number>>();
  const consumers = new Map<number, Set<number>>();
  for (let index = 0; index < writes.length; index++) {
    const id = root(index);
    if (!dependencies.has(id)) dependencies.set(id, new Set());
    if (!consumers.has(id)) consumers.set(id, new Set());
  }
  for (let index = 0; index < writes.length; index++) {
    const consumer = root(index);
    const write = writes[index]!;
    if (write.operation !== 'add' || write.edge === undefined) continue;
    for (const endpoint of [write.edge.from, write.edge.to]) {
      const producer = produced.get(identity(endpoint));
      if (producer === undefined || producer === consumer) continue;
      dependencies.get(consumer)!.add(producer);
      consumers.get(producer)!.add(consumer);
    }
  }
  // Condense strongly connected dependencies before packing. Iterative walks
  // also handle large independent answers without consuming the call stack.
  const visited = new Set<number>();
  const finished: number[] = [];
  for (const node of dependencies.keys()) {
    if (visited.has(node)) continue;
    const stack: [number, boolean][] = [[node, false]];
    while (stack.length > 0) {
      const [next, exiting] = stack.pop()!;
      if (exiting) { finished.push(next); continue; }
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push([next, true]);
      for (const child of consumers.get(next) ?? []) if (!visited.has(child)) stack.push([child, false]);
    }
  }
  const cyclic = new Set<number>();
  visited.clear();
  for (const node of finished.reverse()) {
    if (visited.has(node)) continue;
    const component: number[] = [];
    const stack = [node];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (visited.has(next)) continue;
      visited.add(next);
      component.push(next);
      for (const parent of dependencies.get(next) ?? []) if (!visited.has(parent)) stack.push(parent);
    }
    if (component.length > 1) {
      for (const member of component) join(node, member);
      cyclic.add(root(node));
    }
  }
  const grouped = new Map<number, ReconciliationWrite[]>();
  writes.forEach((write, index) => {
    const key = root(index);
    const group = grouped.get(key) ?? [];
    group.push(write);
    grouped.set(key, group);
  });
  const factKey = (write: ReconciliationWrite): string => write.vertex === undefined
    ? canonical([write.edge!.kind, write.edge!.from, write.edge!.to, write.edge!.discriminator ?? ''])
    : identity(write.vertex);
  const orderedVertices = (facts: Fact[], removing: boolean): Fact[] => {
    const byKey = new Map(facts.map(fact => [identity(fact as EntityRef), fact]));
    const children = new Map<string, Fact[]>();
    if (removing) for (const fact of facts) {
      for (const parent of Object.values((fact as EntityRef).keyEdges ?? {})) {
        const key = identity(parent);
        const dependents = children.get(key) ?? [];
        dependents.push(fact);
        children.set(key, dependents);
      }
    }
    const ordered: Fact[] = [];
    const visited = new Set<string>();
    const visit = (fact: Fact): void => {
      const key = identity(fact as EntityRef);
      if (visited.has(key)) return;
      visited.add(key);
      const dependencies = removing
        ? children.get(key) ?? []
        : Object.values((fact as EntityRef).keyEdges ?? {}).map(parent => byKey.get(identity(parent))).filter((parent): parent is Fact => parent !== undefined);
      dependencies.sort((a, b) => codePointOrder(identity(a as EntityRef), identity(b as EntityRef))).forEach(visit);
      ordered.push(fact);
    };
    facts.forEach(visit);
    return ordered;
  };
  const groups = [...grouped.entries()].map(([id, writes]) => {
    writes.sort((a, b) => codePointOrder(factKey(a), factKey(b)) || codePointOrder(canonical(a), canonical(b)));
    const operation: Batch = {};
    for (const write of writes) {
      // removeEntity retracts incident edges; explicit retractions would resolve retired endpoints.
      if (implicit(write)) continue;
      const phase = write.vertex !== undefined ? (write.operation === 'remove' ? 'removals' : 'vertices') : (write.operation === 'remove' ? 'edgeRemovals' : 'edges');
      const fact = write.vertex !== undefined && write.operation === 'remove'
        ? { kind: write.vertex.kind, key: write.vertex.key, ...(write.vertex.keyEdges === undefined ? {} : { keyEdges: write.vertex.keyEdges }), ...(write.vertex.evidence === undefined ? {} : { evidence: write.vertex.evidence }) }
        : write.vertex ?? write.edge!;
      (operation[phase] ??= []).push(fact);
    }
    for (const phase of ['vertices', 'removals'] as const) {
      if (operation[phase] !== undefined) operation[phase] = orderedVertices(operation[phase]!, phase === 'removals');
    }
    const phase = operation.vertices !== undefined ? 0 : operation.edges !== undefined ? 1 : operation.edgeRemovals !== undefined ? 2 : 3;
    let serialized: string | undefined;
    return { id, operation, phase, key: writes.some(write => write.vertex !== undefined) ? writes.filter(write => write.vertex !== undefined).map(factKey).sort(codePointOrder)[0]! : identity(writes[0]!.edge!.from), name: writes.some(write => write.vertex !== undefined) ? identity(writes.find(write => write.vertex !== undefined)!.vertex!) : canonical([writes[0]!.edge!.kind, writes[0]!.edge!.from, writes[0]!.edge!.to, writes[0]!.edge!.discriminator ?? '']), count: writes.filter(write => !implicit(write)).length, sortKey: () => serialized ??= canonical(operation) };
  }).sort((a, b) => a.phase - b.phase || codePointOrder(a.key, b.key) || codePointOrder(a.sortKey(), b.sortKey()));
  const byId = new Map(groups.map(group => [group.id, group]));
  const rank = new Map(groups.map((group, index) => [group.id, index]));
  const pending = new Map(groups.map(group => [group.id, new Set<number>()]));
  const following = new Map(groups.map(group => [group.id, new Set<number>()]));
  for (const [consumer, producers] of dependencies) for (const producer of producers) {
    const before = root(producer), after = root(consumer);
    if (before === after) continue;
    pending.get(after)!.add(before);
    following.get(before)!.add(after);
  }
  const ready = groups.filter(group => pending.get(group.id)!.size === 0);
  const ordered: typeof groups = [];
  while (ready.length > 0) {
    const group = ready.shift()!;
    ordered.push(group);
    for (const next of following.get(group.id)!) {
      const waiting = pending.get(next)!;
      waiting.delete(group.id);
      if (waiting.size !== 0) continue;
      const candidate = byId.get(next)!;
      let low = 0, high = ready.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (rank.get(ready[middle]!.id)! < rank.get(next)!) low = middle + 1;
        else high = middle;
      }
      ready.splice(low, 0, candidate);
    }
  }
  // Validate the entire answer before yielding even its first operation: a dependency cycle over the fact bound can never
  // travel, whatever the packing decides. A group over the packing target is not refused here — it travels alone — and a
  // request that outweighs one message is refused where it is formed, naming its id and its exact size, before any part
  // of the unit is written (ALX-2170).
  for (const group of ordered) {
    if (cyclic.has(group.id) && group.count > reconciliationFacts) {
      const bytes = Buffer.byteLength(JSON.stringify(group.operation));
      throw new Error(`${import.meta.filename}:543: reconciliation unit ${unit.unitId} ${unit.kind} ${describeKey(canonical(unit.key))} group ${describeKey(group.name)} has ${group.count} facts and ${bytes} serialized bytes; exceeds the ${reconciliationFacts} fact cycle limit`);
    }
  }
  if (whole) {
    // Whole groups, in the order the dependency graph decided them: a group the writer defers is deferred entire, and
    // a group after it that does not depend on it still travels in the same request. Each group is measured AS SENT —
    // its canonical key, its body and its revision terms, inside the request that carries it — so a group whose terms
    // push it past the packing target travels alone instead of being glued to a neighbour (ALX-2107, ALX-2170).
    const decidedOf = decide ?? ((group: ReconciliationGroup): DecidedReconciliationGroup => ({ key: group.key, operation: group.operation }));
    const envelope = factsApplyFrameBytes(unit.unitId, { key: `reconcile-final-${'0'.repeat(64)}`, reconciliation: 'final', groups: [] });
    // Only a group's own removals are classified, so a group that retires no vertex can never answer `deferred`. Adjacent
    // such groups travel as ONE group inside the same bounds: the writer admits and applies a whole run of them in one
    // call under the write lock, instead of one call per group — the facts keep the order the dependency graph decided,
    // and a group that retires anything is never merged, so every deferral stays one whole recorded group (ALX-2108: a
    // 2,603-fact fill paid 2,603 admissions for this, #415's cost).
    const deferrable = (operation: FactsOperation): boolean => (operation.removals?.length ?? 0) > 0;
    const coalesced = (left: FactsOperation, right: FactsOperation): FactsOperation => {
      const operation: Batch = {};
      for (const phase of ['vertices', 'edges', 'edgeRemovals'] as const) {
        const facts = [...((left[phase] ?? []) as Fact[]), ...((right[phase] ?? []) as Fact[])];
        if (facts.length > 0) operation[phase] = facts;
      }
      return operation as FactsOperation;
    };
    let held: DecidedReconciliationGroup[] = [];
    let heldBytes = 0;
    let heldCount = 0;
    let heldLast = 0;
    for (const group of ordered) {
      const body = group.operation as FactsOperation;
      const previous = held[held.length - 1];
      if (previous !== undefined && !deferrable(previous.operation) && !deferrable(body)) {
        const joined = decidedOf({ key: previous.key, operation: coalesced(previous.operation, body) });
        const size = Buffer.byteLength(JSON.stringify(joined));
        if (heldCount + group.count <= reconciliationFacts && envelope + heldBytes - heldLast + size + (held.length - 1) <= reconciliationBytes) {
          held[held.length - 1] = joined;
          heldBytes += size - heldLast;
          heldCount += group.count;
          heldLast = size;
          continue;
        }
      }
      const decided = decidedOf({ key: group.name, operation: body });
      const size = Buffer.byteLength(JSON.stringify(decided));
      // A group over the packing target is never coalesced with its neighbours and never split: it travels as its own
      // request, which is weighed whole — terms included — before it is written (ALX-2170).
      if (held.length > 0 && (heldCount + group.count > reconciliationFacts || envelope + heldBytes + (held.length - 1) + size > reconciliationBytes)) {
        yield held;
        held = [];
        heldBytes = 0;
        heldCount = 0;
        heldLast = 0;
      }
      held.push(decided);
      heldBytes += size;
      heldCount += group.count;
      heldLast = size;
    }
    if (held.length > 0) yield held;
    return;
  }
  let batch: Batch = {};
  let count = 0;
  let bytes = 2;
  let phase = -1;
  // The terms the caller attaches to a pack travel in the same request as its body, so every prospective pack is measured
  // with the preconditions of the groups it holds — each subject named once, as the request carries them — and a group
  // whose terms no longer fit the target opens the next pack instead of pushing this one over the message the host reads
  // (ALX-2170). The terms of a pack are the union of its groups' terms, which is exactly what the caller recomputes for
  // the operation it receives.
  const heldTerms = new Set<string>();
  let termsBytes = 2;
  const preconditionField = Buffer.byteLength(',"preconditions":');
  const grownTerms = (conditions: readonly Precondition[]): number => {
    let grown = termsBytes;
    let held = heldTerms.size;
    for (const condition of conditions) {
      const subject = canonical(condition.subject);
      if (heldTerms.has(subject)) continue;
      grown += Buffer.byteLength(JSON.stringify(condition)) + (held === 0 ? 0 : 1);
      held += 1;
    }
    return grown;
  };
  const keepTerms = (conditions: readonly Precondition[]): void => {
    for (const condition of conditions) {
      const subject = canonical(condition.subject);
      if (heldTerms.has(subject)) continue;
      heldTerms.add(subject);
      termsBytes += Buffer.byteLength(JSON.stringify(condition)) + (heldTerms.size === 1 ? 0 : 1);
    }
  };
  for (const group of ordered) {
    // Serialize each fact once. Add field names, separators and array brackets separately.
    const sizes = new Map(phases.filter(field => group.operation[field] !== undefined).map(field => [field, group.operation[field]!.reduce((sum, fact) => sum + Buffer.byteLength(JSON.stringify(fact)) + 1, 0)]));
    const growth = (target: Batch): number => {
      let added = 0;
      let fields = Object.keys(target).length;
      for (const [field, size] of sizes) {
        if (target[field] !== undefined) added += size;
        else {
          added += Buffer.byteLength(JSON.stringify(field)) + 3 + size - 1 + (fields > 0 ? 1 : 0);
          fields++;
        }
      }
      return added;
    };
    const groupTerms = terms?.(group.operation as FactsOperation) ?? [];
    const grown = grownTerms(groupTerms);
    const termsCost = grown === 2 ? 0 : grown + preconditionField;
    if (count > 0 && ((phase !== group.phase && group.phase >= 2) || count + group.count > reconciliationFacts || bytes + growth(batch) + termsCost > reconciliationBytes)) {
      yield batch as FactsOperation;
      batch = {};
      count = 0;
      bytes = 2;
      heldTerms.clear();
      termsBytes = 2;
    }
    bytes += growth(batch);
    keepTerms(groupTerms);
    for (const field of phases) if (group.operation[field] !== undefined) (batch[field] ??= []).push(...group.operation[field]!);
    count += group.count;
    phase = group.phase;
  }
  if (count > 0) yield batch as FactsOperation;
}

/** The facts one operation carries, in all four phases. */
function factsOf(operation: FactsOperation): number {
  return (operation.vertices?.length ?? 0) + (operation.edges?.length ?? 0) + (operation.removals?.length ?? 0) + (operation.edgeRemovals?.length ?? 0);
}

/** The unit the host hands a plugin. */
export interface Unit {
  readonly keyEdges?: Readonly<Record<string, EntityRef>>;
  readonly unitId: string;
  readonly kind: string;
  readonly key: KeyValues;
  readonly inputs?: unknown;
}

/** One vertex the host answers a graph query with: its kind and key values. */
export interface GraphVertex {
  readonly keyEdges?: Readonly<Record<string, EntityRef>>;
  readonly kind: string;
  readonly key: KeyValues;
}

/** One entity a host answer names: its kind, its key and a label a person reads. */
export interface GraphAddress {
  readonly keyEdges?: Readonly<Record<string, EntityRef>>;
  readonly kind: string;
  readonly key: KeyValues;
  readonly label: string;
}

/** One edge an unresolved reference or a removed end names, with the ends that stand. */
export interface GraphEdgeAddress {
  readonly kind: string;
  readonly from?: GraphAddress;
  readonly to?: GraphAddress;
  readonly discriminator?: string;
}

/** One edge whose end is removed. */
export interface GraphRemovedEnd {
  readonly edge: GraphEdgeAddress;
  readonly from: GraphAddress;
  readonly to: GraphAddress;
  readonly removed: readonly ('from' | 'to')[];
}

/** One open opinion of a field whose contract requires evidence and that states none. */
export interface GraphUnevidencedAssertion {
  readonly entity: GraphAddress;
  readonly field: string;
  readonly producer: string;
  readonly assertion: string;
}

/** One page asked of a consistency read: the cursor a previous page named, and a bound. */
export interface GraphPageQuery {
  readonly after?: string;
  readonly limit?: number;
}

/** One page answered by a consistency read, with the cursor of the next page when one stands. */
export interface GraphPage<T> {
  readonly rows: readonly T[];
  readonly next?: string;
}

/** The graph reads a plugin declares and asks for (decision 0035, item 15; madarch-stm0.7.1, pieces 2 and 4). */
export interface GraphReads {
  /** This source's current facts, including prior revisions, within the covered scope. */
  ownFacts(scope: ReconciliationScope): Promise<OwnFacts>;
  /** The file vertices whose path matches the pattern (a glossary document in any folder, say), in code point order. */
  files(pattern: string, paths?: readonly string[]): Promise<GraphVertex[]>;
  /** One field of one vertex: a file's content, as the files producer stored it, never a folder of the product. */
  value<T = unknown>(kind: string, key: KeyValues, field: string, keyEdges?: Readonly<Record<string, EntityRef>>): Promise<T>;
  /** One page of the edges one of whose ends is removed. */
  removedEnds(query?: GraphPageQuery): Promise<GraphPage<GraphRemovedEnd>>;
  /** One page of the open opinions of fields whose contract requires evidence and that state none. */
  unevidenced(query?: GraphPageQuery): Promise<GraphPage<GraphUnevidencedAssertion>>;
}

export function fileInOutputScope(path: string, paths: readonly string[] | undefined): boolean {
  return paths === undefined || paths.some(prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
}

/**
 * Pack file paths by their recorded byte size. A path shared by repositories
 * stays in one leaf, with the sum of its files' weights.
 */
export async function planFileOutput(files: readonly GraphVertex[], graph: Pick<GraphReads, 'value'>, budget: number, cursor?: string): Promise<OutputPlan> {
  const weights = new Map<string, number>();
  for (let offset = 0; offset < files.length; offset += 128) {
    await Promise.all(files.slice(offset, offset + 128).map(async file => {
      const path = file.key['path'];
      if (typeof path !== 'string') throw new Error(`${import.meta.filename}:1: file partition key has no path`);
      const bytes = await graph.value<number | null>(file.kind, file.key, 'bytes', file.keyEdges);
      weights.set(path, (weights.get(path) ?? 0) + Math.max(4 * 1024, bytes ?? 0));
    }));
  }
  const partitions: { keys: KeyValues[] }[] = [];
  let remaining = 0;
  for (const [path, weight] of [...weights].sort(([a], [b]) => codePointOrder(a, b))) {
    if (partitions.length === 0 || weight > remaining) {
      partitions.push({ keys: [] });
      remaining = budget;
    }
    partitions.at(-1)!.keys.push({ path });
    remaining -= weight;
  }
  const start = Number(cursor ?? 0);
  const page = [];
  let bytes = 0;
  for (const partition of partitions.slice(start)) {
    const size = Buffer.byteLength(JSON.stringify(partition)) + 1;
    if (page.length > 0 && bytes + size > PLUGIN_MESSAGE_BYTES / 2) break;
    page.push(partition);
    bytes += size;
  }
  const next = start + page.length;
  return { partitions: page, ...(next < partitions.length ? { next: String(next) } : {}) };
}

/** Prefetch file blob identities in bounded groups before starting the individual content reads. */
export async function graphFileBlobs(graph: Pick<GraphReads, 'value'>, files: readonly GraphVertex[]): Promise<(string | null)[]> {
  const blobs: (string | null)[] = [];
  const batchSize = 128;
  for (let offset = 0; offset < files.length; offset += batchSize) {
    const batch = files.slice(offset, offset + batchSize);
    blobs.push(...await Promise.all(batch.map(file => graph.value<string | null>(file.kind, file.key, 'blob', file.keyEdges))));
  }
  return blobs;
}

/** What `extract` is handed beside the unit: the way back to the host while it works. */
export interface FactsOperation {
  readonly vertices?: readonly VertexResult[];
  readonly edges?: readonly EdgeResult[];
  readonly removals?: readonly (EntityRef & { readonly evidence?: Evidence })[];
  readonly edgeRemovals?: readonly EdgeResult[];
}

export interface ExtractContext {
  /** Compare a covered source snapshot and immediately apply only differences. */
  reconcile(source: UnitResult, scope: ReconciliationScope): Promise<void>;
  /** Applies one atomic operation; retry the same logical key only with identical content. */
  readonly facts: { apply(key: string, operation: FactsOperation, options?: { readonly preconditions?: readonly Precondition[]; readonly contractVersion?: string }): Promise<unknown> };
  /** Set when the host asked the plugin to stop: a long read should give up at the next check. */
  readonly signal: AbortSignal;
  /** Says the plugin is alive while a long unit runs; the SDK sends one on a timer as well. */
  heartbeat(): void;
  /** Where the unit stands, in counts of what it reads. */
  progress(done: number, total?: number, note?: string): void;
  /** The graph the plugin asked the host for; a query of a plugin that declared no `graph` right is refused. */
  readonly graph: GraphReads;
  /** Runs the manifest's agent part through the host; adapters and credentials stay with the host. */
  agent(task?: unknown): Promise<UnitResult>;
  /**
   * A file's text, asked of the host (owner's decision, 2026-11-15; decision 0038): an ordinary plugin holds no
   * environment, names the repository and the blob id the graph holds, and the host routes the read to the core plugin
   * that owns git. A plugin whose capabilities name no "repository" is refused, with its name and the access.
   */
  read(request: PluginReadAsk): Promise<PluginReadResult>;
}

/** One file read a plugin asks of the host: a repository's name, the blob id the graph holds, and the lines it wants. */
export interface PluginReadAsk {
  readonly repository: string;
  readonly blob: string;
  readonly from?: number;
  readonly to?: number;
}

/** One field of a declared kind (decision 0035, item 18): its type, meaning, an example and whether it is required. */
export interface FieldDeclaration {
  readonly schema?: Readonly<Record<string, unknown>>;
  readonly name: string;
  readonly type: 'text' | 'integer' | 'bigint' | 'boolean' | 'timestamp' | 'json';
  /** What the field is, in plain words, for the person binding it in the product's manifest. */
  readonly meaning: string;
  /** One value the field holds. */
  readonly example: unknown;
  /** Whether the plugin cannot run without it: its kind's key and every field its reading needs. */
  readonly required: boolean;
  /** Whether an opinion of this field must carry evidence: the host reports one that states none. */
  readonly evidence?: boolean;
}

/** One ordered parent role in a natural key (0039 item 28). */
export interface KeyEdgeDeclaration { readonly role: string; readonly edge: string; readonly direction: 'from' | 'to'; readonly onDelete: 'restrict' | 'cascade' }

/** One vertex kind a plugin declares it produces. */
export interface VertexKindDeclaration {
  readonly evidence?: { readonly immutable: true; readonly digestField?: string; readonly contentField?: string; readonly digestAlgorithm?: 'sha256' };
  readonly keyEdges?: readonly KeyEdgeDeclaration[];
  readonly kind: string;
  readonly key: readonly string[];
  readonly fields?: readonly FieldDeclaration[];
}

/** One edge kind a plugin declares it produces. */
export interface EdgeKindDeclaration {
  readonly cardinality: { readonly from: 'one' | 'optional' | 'many' | 'some'; readonly to: 'one' | 'optional' | 'many' | 'some' };
  readonly labels: { readonly en: { readonly out: string; readonly in: string }; readonly ru: { readonly out: string; readonly in: string } };
  readonly kind: string;
  readonly from: string | readonly string[];
  readonly to: string | readonly string[];
  readonly fields?: readonly FieldDeclaration[];
}

/** The outputs a plugin declares: every kind, key field and edge kind a result may name. */
export interface ContractDeclaration {
  readonly vertices: readonly VertexKindDeclaration[];
  readonly edges: readonly EdgeKindDeclaration[];
}

/** One finite page of byte-aware output key partitions; no next cursor means complete. */
export interface OutputPlan {
  readonly partitions: readonly { readonly keys: readonly KeyValues[]; readonly data?: unknown }[];
  readonly next?: string;
}

/** What defining a plugin takes: its contract and the one function the author writes. */
export interface PluginDefinition {
  /** Read-only plugins do not reconcile their extraction results. */
  readonly readOnly?: boolean;
  /**
   * Declares that this plugin's answers may leave atomic groups deferred (`reconciliation: 'final'`) — never a right and
   * never a licence to write: the HOST decides per unit whether the run's plan holds the finalizing barrier that finishes
   * a deferred group, and the SDK asks for the final variant only where that signal stands and the answer is clean
   * (`complete` with no problem). A declaration of `false` lets a product refuse the deferral for a plugin that must not
   * use it; absent, the host's own signal decides alone.
   */
  readonly finalReconciliation?: boolean;
  readonly name: string;
  readonly version: string;
  readonly contract: ContractDeclaration;
  /** How many units the plugin takes at once; absent, one. */
  readonly maxParallelUnits?: number;
  /** How much one unit's answer may weigh; absent, the host's own bound. */
  readonly maxOutputBytes?: number;
  /** How often the SDK tells the host it is alive while a unit runs, in milliseconds; 250 unless named. */
  readonly heartbeatMs?: number;
  /** The repository snapshot at /repo this plugin reads; absent, it sees no repository, as the glossary does. */
  readonly filesystem?: boolean;
  /** Whether the plugin asks the host for graph reads (`context.graph`); absent, it may not. */
  readonly graph?: boolean;
  /** The graph reads the plugin asks for; absent, files and value. A read not named is refused by name. */
  readonly graphReads?: readonly GraphReadName[];
  /** What the plugin reads: one unit at a time ("unit", the default), or the whole graph once after every other plugin turn. */
  readonly reads?: 'unit' | 'whole-graph';
  /** The one function the author writes: the unit in, its answer out. */
  readonly planOutput?: (unit: Unit, context: ExtractContext, cursor?: string) => Promise<OutputPlan> | OutputPlan;
  readonly extract: (unit: Unit, context: ExtractContext) => Promise<UnitResult> | UnitResult;
  /**
   * The bytes one blob holds, read by the host on demand (decision 0037, madarch-u3vw.16): a page's «Текст» asks for
   * lines by blob id, and the agent's file reads ask the same way. A plugin that declares no read answers the host with
   * a refusal by name.
   */
  readonly read?: (request: PluginReadRequest) => Promise<PluginReadResult> | PluginReadResult;
}

/** The JSON-RPC id a message answers or asks by. */
type RpcId = string | number;

/**
 * How often one reconcile rereads the graph and replans when the writer refused a stale precondition (0039 item 24). A
 * changed decision is replanned, never replayed; a writer that keeps contending ends the unit rather than looping.
 */
const reconciliationAttempts = 3;

/** The refusal the one writer answers a stale precondition with, so a replan is not mistaken for a failure. */
const REVISION_CONFLICT = 'REVISION_CONFLICT';

/** A refusal the host answered, with the cause it named: `REVISION_CONFLICT` is the one a replan answers. */
class HostRefusal extends Error {
  readonly code: string | undefined;
  constructor(message: string, code: string | undefined) {
    super(message);
    this.name = 'HostRefusal';
    this.code = code;
  }
}

/** Whether the host refused with a stale precondition: the read is out of date and the graph has to be read again. */
function revisionConflict(error: unknown): boolean {
  return error instanceof HostRefusal && error.code === REVISION_CONFLICT;
}

/** The requests this plugin asked the host and has not been answered for, by their id. */
const pendingOfHost = new Map<RpcId, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let askedHost = 0;

/** One question the plugin will ask the host: the id it answers by, and the line it writes, weighed once. */
interface HostQuestion {
  readonly id: RpcId;
  readonly line: string;
}

/**
 * Prepares one question to the host (ALX-2170): the line it forms — its id, the method and the params — is weighed
 * against the same `PLUGIN_MESSAGE_BYTES` the host's reader holds. A line the host could not read whole is refused here,
 * naming the request, its exact size and the reason, instead of letting the host stop the whole plugin over a line its
 * reader drops; `description` says whose request it is, so the refusal is worth reading in the unit's own words. A caller
 * that forms several questions weighs them all before writing the first, so a unit the host can never answer fails
 * before any earlier part of it was published.
 */
type StdioOperation = typeof import('./operations/plugin-stdio.js').pluginStdioOperations[number];
type DeepReadonly<T> = T extends readonly (infer V)[] ? readonly DeepReadonly<V>[] : T extends object ? { readonly [P in keyof T]: DeepReadonly<T[P]> } : T;
type OperationInput = { [O in StdioOperation as O['id']]: DeepReadonly<import('zod').input<O['input']>> };
type OperationOutput = { [O in StdioOperation as O['id']]: import('zod').output<O['output']> };

function requestLine(id: string, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

/** Full operation frame size, using the longest SDK request ID for conservative planning. */
export function operationFrameBytes(method: string, unitId: string, input: unknown): number {
  return Buffer.byteLength(requestLine('plugin-9007199254740991', method, { unitId, input }));
}

/** Full facts.apply frame size, using the longest SDK request ID for conservative planning. */
export function factsApplyFrameBytes(unitId: string, input: OperationInput['facts.apply']): number {
  return Buffer.byteLength(requestLine('plugin-9007199254740991', 'facts.apply', { unitId, input }));
}

function operationQuestion<K extends keyof OperationInput>(method: K, unitId: string, input: OperationInput[K], description?: string): HostQuestion {
  return question(method, { unitId, input }, description);
}

function askOperation<K extends keyof OperationInput>(method: K, unitId: string, input: OperationInput[K]): Promise<OperationOutput[K]> {
  return askQuestion<OperationOutput[K]>(operationQuestion(method, unitId, input));
}

function question(method: string, params: unknown, description?: string): HostQuestion {
  const id = `plugin-${String((askedHost += 1))}`;
  const line = requestLine(id, method, params);
  const bytes = Buffer.byteLength(line);
  if (bytes > PLUGIN_MESSAGE_BYTES) {
    throw new Error(`${import.meta.filename}:654: ${description ?? `the ${method} request ${id}`} weighs ${String(bytes)} bytes as request ${id}, more than the ${String(PLUGIN_MESSAGE_BYTES)} byte message limit the host reads: an atomic group is never split and a message is never written over that limit, so the request is refused before it is written`);
  }
  return { id, line };
}

/** Asks a prepared question: its answer, or the failure the host named. */
function askQuestion<T>(prepared: HostQuestion): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pendingOfHost.set(prepared.id, { resolve: (value) => resolve(value as T), reject });
    sendLine(prepared.line);
  });
}

/** One question to the host over the protocol: its answer, or the failure the host named. */
function askHost<T>(method: string, params: unknown): Promise<T> {
  return askQuestion<T>(question(method, params));
}

/** One incoming message, as the SDK reads it. */
interface Incoming {
  readonly jsonrpc?: string;
  readonly id?: RpcId;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: { code: number; message: string; data?: { cause?: string; unitId?: string; error?: { code: string; path?: string; fixHint: string; retryable: boolean } } };
}

const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_PLUGIN_ERROR = -32000;

/** Writes one line to standard output: a message the plugin has weighed, flushed by the stream itself. */
function sendLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Writes one message to standard output: one line, flushed by the stream itself. */
function send(message: Record<string, unknown>): void {
  sendLine(JSON.stringify(message));
}

/** Reads standard input one line at a time, calling `onMessage` for each whole message. */
function readLines(onMessage: (message: Incoming) => void, onEnd: () => void): void {
  let held = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    held += chunk;
    let newline = held.indexOf('\n');
    while (newline !== -1) {
      const line = held.slice(0, newline);
      held = held.slice(newline + 1);
      if (line.trim() !== '') {
        try {
          onMessage(JSON.parse(line) as Incoming);
        } catch {
          // A line the host wrote and this plugin cannot read is the host's protocol failure, not a unit's: the
          // next heartbeat tells the host the plugin is alive, and the host answers the malformed exchange itself.
        }
      }
      newline = held.indexOf('\n');
    }
  });
  process.stdin.on('end', onEnd);
}

/** Positions the plugin's promises on the event loop, so a unit's failure is answered rather than thrown. */
function answer(id: RpcId, result: unknown): void {
  send({ jsonrpc: '2.0', id, result });
}

/**
 * The characters of a diagnostic an answer carries: the host reads one message per line, and a refusal that outweighs the
 * line stops the whole plugin instead of failing the unit it names (ALX-2170).
 */
const diagnosticChars = 16_384;

function describeFailure(text: string): string {
  return text.length <= diagnosticChars ? text : `${text.slice(0, diagnosticChars)}… (${String(text.length)} characters, elided)`;
}

/** Answers a request with a failure carrying the cause. */
function refuse(id: RpcId | undefined, code: number, message: string, cause?: string, unitId?: string): void {
  const data = cause === undefined && unitId === undefined ? undefined : { ...(cause === undefined ? {} : { cause }), ...(unitId === undefined ? {} : { unitId }) };
  send({ jsonrpc: '2.0', id: id ?? null, error: data === undefined ? { code, message: describeFailure(message) } : { code, message: describeFailure(message), data } });
}

/**
 * Defines the plugin and runs its loop: it introduces itself, takes units,
 * sends heartbeats, answers pause, resume and stop, and exits when the host
 * cancels it or its standard input closes. The promise settles when the
 * process should end.
 */
export async function definePlugin(definition: PluginDefinition): Promise<void> {
  const heartbeatMs = definition.heartbeatMs ?? 250;
  const running = new Map<RpcId, AbortController>();
  let paused = false;
  let stopping = false;

  const heartbeat = (): void => {
    const unitIds = [...running.values()].map((controller) => (controller as AbortController & { unitId?: string }).unitId).filter((unitId): unitId is string => unitId !== undefined);
    send(unitIds.length === 0 ? { jsonrpc: '2.0', method: 'heartbeat' } : { jsonrpc: '2.0', method: 'heartbeat', params: { unitId: unitIds[0] } });
  };
  const timer = setInterval(() => { if (!paused && !stopping) heartbeat(); }, heartbeatMs);

  const finish = (): never => {
    clearInterval(timer);
    process.exit(0);
  };

  const takeUnit = (id: RpcId, params: Record<string, unknown> | undefined, planning = false): void => {
    const unit = params?.['unit'] as Unit | undefined;
    if (unit === undefined || typeof unit.unitId !== 'string' || typeof unit.kind !== 'string' || typeof unit.key !== 'object' || unit.key === null) {
      refuse(id, RPC_INVALID_PARAMS, 'a unit stands under params.unit, with a unitId, a kind and a key');
      return;
    }
    const controller = new AbortController();
    (controller as AbortController & { unitId?: string }).unitId = unit.unitId;
    running.set(id, controller);
    void (async () => {
      try {
        const extract = planning ? definition.planOutput : definition.extract;
        if (extract === undefined) throw new Error('this plugin does not declare planOutput');
        const vertexIdentity = (vertex: EntityRef): string => canonical([vertex.kind, vertex.key, vertex.keyEdges ?? {}]);
        const edgeIdentity = (edge: EdgeResult): string => canonical([edge.kind, edge.from, edge.to, edge.discriminator ?? '']);
        const appliedVertices = new Set<string>();
        const appliedEdges = new Set<string>();
        const keys = (unit.inputs as { keys?: readonly KeyValues[] } | undefined)?.keys;
        const ownership = keys === undefined ? undefined : { kind: unit.kind, keys };
        // The kinds the plugin declares immutable are no retirement candidates: their content is the evidence, and a
        // stale one is not a fact the producer holds up to date (decision 0039 item 28).
        const immutableKinds = new Set((definition.contract.vertices ?? []).filter(kind => kind.evidence?.immutable === true).map(kind => kind.kind));
        // The groups the LAST successful reconcile pass left deferred, as references: the attempt's own answer, which a
        // completion confirms only when it succeeded completely.
        let lastDeferred: readonly { readonly operationKey: string; readonly groupKey: string }[] = [];
        const reconcile = async (source: UnitResult, scope: ReconciliationScope, retainApplied = false, final = false): Promise<void> => {
          // Discard the result intentionally: validate duplicates and scope before merging retained facts.
          if (retainApplied) reconcileFacts(source, { vertices: [], edges: [] }, scope, ownership, immutableKinds);
          await new Promise<void>(resolve => setImmediate(resolve));
          let desired = source;
          for (let attempt = 1; ; attempt += 1) {
            const current = await askOperation('graph.ownFacts', unit.unitId, { scope });
            desired = retainApplied ? {
              ...source,
              vertices: [...new Map([...current.vertices.filter(vertex => appliedVertices.has(vertexIdentity(vertex))), ...(source.vertices ?? [])].map(vertex => [vertexIdentity(vertex), vertex])).values()],
              edges: [...new Map([...current.edges.filter(edge => appliedEdges.has(edgeIdentity(edge))), ...(source.edges ?? [])].map(edge => [edgeIdentity(edge), edge])).values()],
            } : source;
            const planned = reconcileFacts(desired, current, scope, ownership, immutableKinds);
            await new Promise<void>(resolve => setImmediate(resolve));
            // Every pack in this attempt is decided from the same read. A conflict starts a fresh attempt and index.
            const terms = preconditionsFor(unit.kind, current);
            const deferredRefs: { operationKey: string; groupKey: string }[] = [];
            try {
              // A group is deferred only by the typed blockers of its OWN retirements (ALX-2107): a plan whose delta
              // retires no vertex can never leave a group deferred, so its final pass writes what an immediate one would
              // — the packed batches, one admission per pack instead of one per fact (ALX-2108, the cost #415 carried).
              if (final && planned.some(write => write.operation === 'remove' && write.vertex !== undefined)) {
                // The final pass hands the writer atomic groups: each is applied or deferred whole, and what a group
                // leaves deferred is not counted as applied, so a later read still sees it as a difference.
                // The terms are decided before the batch is packed: they change the group's canonical key and its wire
                // size, so the packer measures what is actually sent (ALX-2107).
                const decideGroup = (group: ReconciliationGroup): DecidedReconciliationGroup => {
                  const preconditions = terms(group.operation);
                  return { key: `group-${createHash('sha256').update(canonical({ operation: group.operation, preconditions })).digest('hex')}`, operation: group.operation, ...(preconditions.length === 0 ? {} : { preconditions }) };
                };
                // Every request of the pass is weighed before the first is written: a group the host could not read whole
                // fails the unit with its own request named, and never after an earlier pack of it was published.
                const prepared = [...reconciliationGroupBatches(planned, definition.contract, unit, decideGroup, current.evidenceSupport)].map((decided) => {
                  const request = { key: `reconcile-final-${createHash('sha256').update(canonical(decided)).digest('hex')}`, reconciliation: 'final' as const, groups: decided };
                  const facts = decided.reduce((sum, one) => sum + factsOf(one.operation), 0);
                  return { request, asked: operationQuestion('facts.apply', unit.unitId, request, `reconciliation unit ${unit.unitId} ${unit.kind} ${describeKey(canonical(unit.key))} group ${describeKey(decided.map(one => one.key).join(', '))} of ${String(facts)} facts`) };
                });
                for (const { request, asked } of prepared) {
                  if (controller.signal.aborted) throw new Error(`${import.meta.filename}:639: reconciliation cancelled for unit ${unit.unitId}`);
                  const answer = await askQuestion<{ groups?: readonly { readonly key: string; readonly status: string }[] }>(asked);
                  for (const group of request.groups) {
                    if (answer?.groups?.find(one => one.key === group.key)?.status === 'deferred') {
                      deferredRefs.push({ operationKey: request.key, groupKey: group.key });
                      continue;
                    }
                    for (const vertex of group.operation.vertices ?? []) appliedVertices.add(vertexIdentity(vertex));
                    for (const edge of group.operation.edges ?? []) appliedEdges.add(edgeIdentity(edge));
                    for (const vertex of group.operation.removals ?? []) appliedVertices.delete(vertexIdentity(vertex));
                    for (const edge of group.operation.edgeRemovals ?? []) appliedEdges.delete(edgeIdentity(edge));
                  }
                }
                lastDeferred = deferredRefs;
                break;
              }
              // 0039 item 24: the key is the digest of the canonical request, its preconditions included, so a batch
              // decided from a different read is a different operation and never the receipt of an earlier one. The terms
              // are also part of the packing bound, so the packs the caller receives are measured with them (ALX-2170),
              // and every request is weighed before the first is written.
              const prepared: { operation: FactsOperation; asked: ReturnType<typeof question> }[] = [];
              for (const operation of reconciliationBatches(planned, definition.contract, unit, terms, current.evidenceSupport)) {
                controller.signal.throwIfAborted();
                await new Promise<void>(resolve => setImmediate(resolve));
                const preconditions = terms(operation);
                const request = { key: `reconcile-${createHash('sha256').update(canonical({ operation, preconditions })).digest('hex')}`, operation, ...(preconditions.length === 0 ? {} : { preconditions }) };
                prepared.push({ operation, asked: operationQuestion('facts.apply', unit.unitId, request, `reconciliation unit ${unit.unitId} ${unit.kind} ${describeKey(canonical(unit.key))} operation ${request.key} of ${String(factsOf(operation))} facts`) });
              }
              for (const { operation, asked } of prepared) {
                if (controller.signal.aborted) throw new Error(`${import.meta.filename}:639: reconciliation cancelled for unit ${unit.unitId}`);
                await askQuestion(asked);
                for (const vertex of operation.vertices ?? []) appliedVertices.add(vertexIdentity(vertex));
                for (const edge of operation.edges ?? []) appliedEdges.add(edgeIdentity(edge));
                for (const vertex of operation.removals ?? []) appliedVertices.delete(vertexIdentity(vertex));
                for (const edge of operation.edgeRemovals ?? []) appliedEdges.delete(edgeIdentity(edge));
              }
              // This variant defers nothing: an attempt that replanned after a conflict never keeps an earlier attempt's
              // deferred references as its own answer.
              lastDeferred = [];
              break;
            } catch (error) {
              // The graph moved under the read this plan was decided from: reread and replan what still differs, never
              // replay the same decided batch. A writer that keeps contending ends the unit instead of looping for ever.
              if (attempt >= reconciliationAttempts || !revisionConflict(error)) throw error;
            }
          }
          // A successful reconciliation also confirms facts whose values did not need a write.
          for (const vertex of desired.vertices ?? []) appliedVertices.add(vertexIdentity(vertex));
          for (const edge of desired.edges ?? []) appliedEdges.add(edgeIdentity(edge));
        };
        let explicitlyReconciled = false;
        const result = await extract(unit, {
          reconcile: async (source, scope) => { await reconcile(source, scope); explicitlyReconciled = true; },
          signal: controller.signal,
          facts: { apply: async (key, operation, options) => {
            const response = await askOperation('facts.apply', unit.unitId, { key, operation, ...options });
            for (const vertex of operation.vertices ?? []) appliedVertices.add(vertexIdentity(vertex));
            for (const edge of operation.edges ?? []) appliedEdges.add(edgeIdentity(edge));
            for (const vertex of operation.removals ?? []) appliedVertices.delete(vertexIdentity(vertex));
            for (const edge of operation.edgeRemovals ?? []) appliedEdges.delete(edgeIdentity(edge));
            return response;
          } },
          agent: async (task) => await askHost<UnitResult>('agent.run', { unitId: unit.unitId, ...(task === undefined ? {} : { task }) }),
          heartbeat,
          progress: (done, total, note) => send({ jsonrpc: '2.0', method: 'progress', params: { unitId: unit.unitId, done, ...(total === undefined ? {} : { total }), ...(note === undefined ? {} : { note }) } }),
          read: async (request) => await askOperation('file.read', unit.unitId, request),
          graph: {
            ownFacts: async (scope) => await askOperation('graph.ownFacts', unit.unitId, { scope }),
            files: async (pattern, paths) => await askOperation('graph.files', unit.unitId, { pattern, ...(paths === undefined ? {} : { paths }) }).then((answer) => answer.files),
            value: async (kind, key, field, keyEdges) => await askOperation('graph.value', unit.unitId, { kind, key, field, ...(keyEdges === undefined ? {} : { keyEdges }) }).then((answer) => answer.value as never),
            removedEnds: async (query) => await askOperation('graph.removedEnds', unit.unitId, query ?? {}).then((answer) => ({ rows: answer.edges, ...(answer.next === undefined ? {} : { next: answer.next }) })),
            unevidenced: async (query) => await askOperation('graph.unevidenced', unit.unitId, query ?? {}).then((answer) => ({ rows: answer.assertions, ...(answer.next === undefined ? {} : { next: answer.next }) })),
          },
        }, typeof params?.['cursor'] === 'string' ? params['cursor'] : undefined);
        if (!running.has(id)) return;
        if (planning || definition.readOnly === true) answer(id, { unitId: unit.unitId, ...result });
        else {
          const produced = result as UnitResult;
          for (const vertex of produced.removals ?? []) appliedVertices.delete(vertexIdentity(vertex));
          if (!explicitlyReconciled || (produced.vertices?.length ?? 0) > 0 || (produced.edges?.length ?? 0) > 0 || (produced.removals?.length ?? 0) > 0) {
            // The final variant is a promise the run's barrier finishes: the SDK asks for it only where THIS unit's request
            // says the run's plan holds the finalizing barrier (the host's own signal, decision 0027) AND the answer is a
            // clean `complete` — a partial or problem-bearing turn never leaves a group nobody may replay (ALX-2107,
            // ALX-2108). A direct `facts.apply`, an explicit `reconcile` and a conformance probe (a run with no barrier)
            // all keep the immediate variant.
            const clean = produced.end.state === 'complete' && (produced.problems?.length ?? 0) === 0;
            const barrierPlanned = (unit.inputs as { finalReconciliation?: unknown } | undefined)?.finalReconciliation === true;
            await reconcile(produced, {}, true, barrierPlanned && definition.finalReconciliation !== false && clean);
          }
          if (!running.has(id)) return;
          const { vertices: _vertices, edges: _edges, removals: _removals, ...terminal } = produced;
          answer(id, { unitId: unit.unitId, ...terminal, ...(lastDeferred.length === 0 ? {} : { deferred: lastDeferred }) });
        }
      } catch (error) {
        if (!running.has(id)) return;
        const failed = error as Error & { cause?: string; file?: string; line?: number };
        refuse(id, RPC_PLUGIN_ERROR, failed.message ?? String(error), failed.cause ?? 'extract-failed', unit.unitId);
      } finally {
        running.delete(id);
        if (stopping && running.size === 0) finish();
      }
    })();
  };

  readLines((message) => {
    if (message.method !== undefined && message.id !== undefined) {
      if (message.method === 'unit' || message.method === 'planOutput') {
        if (stopping) refuse(message.id, RPC_PLUGIN_ERROR, 'the plugin is stopping and takes no unit', 'stopping');
        else takeUnit(message.id, message.params, message.method === 'planOutput');
        return;
      }
      if (message.method === 'read') {
        const request = message.params as unknown as PluginReadRequest | undefined;
        if (definition.read === undefined) { refuse(message.id, RPC_INVALID_PARAMS, 'this plugin declares no read: its contract answers no blob'); return; }
        if (request === undefined || typeof request.repository !== 'string' || typeof request.blob !== 'string') { refuse(message.id, RPC_INVALID_PARAMS, 'a read stands under params, with a repository and a blob id'); return; }
        void Promise.resolve(definition.read(request)).then(
          (result) => { answer(message.id!, result); },
          (error: unknown) => { refuse(message.id!, RPC_PLUGIN_ERROR, error instanceof Error ? error.message : String(error), 'read-failed'); },
        );
        return;
      }
      if (message.method === 'pause') { paused = true; answer(message.id, { paused: true }); return; }
      if (message.method === 'resume') { paused = false; answer(message.id, { paused: false }); return; }
      if (message.method === 'stop') {
        stopping = true;
        for (const controller of running.values()) controller.abort();
        answer(message.id, { stopping: true, units: running.size });
        if (running.size === 0) finish();
        return;
      }
      refuse(message.id, RPC_METHOD_NOT_FOUND, `the plugin knows introduce, unit, pause, resume and stop, and not "${message.method}"`);
      return;
    }
    if (message.method === 'cancel') {
      for (const controller of running.values()) controller.abort();
      for (const waiter of pendingOfHost.values()) waiter.reject(new Error('the host cancelled the plugin while a graph read stood open'));
      pendingOfHost.clear();
      finish();
      return;
    }
    // An answer to a request this plugin made (a graph read): the waiter takes it, or the cause it failed with.
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const waiter = pendingOfHost.get(message.id);
      if (waiter !== undefined) {
        pendingOfHost.delete(message.id);
        if (message.error === undefined) waiter.resolve(message.result);
        else {
          const detail = message.error.data?.error;
          const location = detail?.path ? ` at ${detail.path}` : '';
          const description = detail === undefined ? message.error.message : `${detail.code}${location}: ${message.error.message}`;
          waiter.reject(new HostRefusal(description, detail?.code ?? message.error.data?.cause));
        }
      }
      return;
    }
    // The host's answer to the introduction: nothing to do, the loop is already taking units.
  }, () => {
    for (const controller of running.values()) controller.abort();
    for (const waiter of pendingOfHost.values()) waiter.reject(new Error('The host closed the plugin transport.'));
    pendingOfHost.clear();
    finish();
  });

  const introduce = {
    jsonrpc: '2.0',
    id: 'introduce',
    method: 'introduce',
    params: {
      protocol: PROTOCOL_VERSION,
      ...(definition.read === undefined ? {} : { read: true }),
      name: definition.name,
      version: definition.version,
      rights: { network: 'none', ...(definition.graph === true || definition.readOnly !== true ? { graph: true } : {}), ...(definition.readOnly !== true ? { graphReads: [...new Set<GraphReadName>([...(definition.graphReads ?? ['files', 'value']), 'ownFacts'])] } : definition.graphReads === undefined ? {} : { graphReads: definition.graphReads }), ...(definition.filesystem === true ? { filesystem: true } : {}) },
      limits: {
        ...(definition.maxParallelUnits === undefined ? {} : { maxParallelUnits: definition.maxParallelUnits }),
        ...(definition.maxOutputBytes === undefined ? {} : { maxOutputBytes: definition.maxOutputBytes }),
      },
      outputs: definition.contract,
      ...(definition.planOutput === undefined ? {} : { planOutput: true }),
      reads: definition.reads ?? 'unit',
    },
  };
  send(introduce);
  // The promise settles when the process is over: the loop above exits the process, and this keeps the module alive
  // until then without a busy wait.
  await new Promise<void>((done) => { process.on('exit', () => done()); });
}
