/**
 * The one way an agent's unit states its facts and how it ended (plan ALX-2178, PR 1, sections 3 and 4): a typed
 * `madarch fill` commands on the unit's own loopback listener, in bounded batches, each acknowledged only once its facts stand in
 * the graph, and one explicit final marker.
 *
 * The chat text is no channel for facts (owner's decision, 2026-11-15, restated by ALX-2178): a remark the agent writes
 * beside its work used to break the whole turn (`the agent answer is no JSON`), so the agent's answer is read from what
 * it submitted and from nothing else.
 *
 * What one call guarantees:
 *
 * - the batch is the plugin protocol's own `PluginFactsOperation`, validated by the one interpreter every other write
 *   goes through (`checkOperation` in `src/fill/plugin-turns.ts`), and committed by the graph's one writer under this
 *   unit's run and lease (`executeOperation`); the `ack` is written only after that commit returned, so a batch the
 *   agent was told about is a batch a later read already sees — never a buffer waiting for `end_turn`;
 * - an identical resubmit (a retry after a lost answer, a restarted attempt) answers the receipt the writer recorded for
 *   the same payload, without a second write and without advancing the unit's progress;
 * - an entry the contract or the graph cannot take is left out and named, and never costs the entries beside it what
 *   the agent got right: what stands is committed, what was left out is answered by its place and reason (owner's rule,
 *   2026-11-15);
 * - no batch and no `end_turn` proves coverage: only the explicit final marker does, and a unit without one never
 *   becomes an empty success.
 *
 * Where the final marker of a unit that lost entries says `complete`, the answer is a `partial` with those places named,
 * so a `complete` answer is never one whose entries were silently cut to fit.
 *
 * Two seams belong to the loop breaker of PR 1, section 2 (S2), and are wired there in one line: `onFactBatchCommitted`
 * is called once per NEWLY committed batch — never for a duplicate — so a checkpoint moves only when the graph did, and
 * `isToolAuthorityRevoked` is asked before a call does anything, so a unit whose authority was cut takes no new work.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import { byCodePoint } from '../model/order.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import { submissionEnvelope } from '../model/agent-submission.js';
import { canonicalEntity, validateUnitResult } from '../plugin/results.js';
import { PluginEdgeResult, PluginEntityRef, PluginRemoval, PluginUnitEnd, PluginUnitProblem, PluginVertexResult } from '../plugin/protocol.js';
import type { PluginContractDeclaration, PluginEdgeResult as EdgeResult, PluginEvidence, PluginFactsOperation, PluginUnitProblem as UnitProblem, PluginVertexResult as VertexResult } from '../plugin/protocol.js';
import type { VertexContract } from '../graph/contract.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { evidenceFormat } from '../fill/commands/types.js';

/** Where this module's own failures stand: its source path, never the path of the file the engine was bundled into. */
const WHERE = 'src/fill/agent-submit.ts';

/**
 * The bytes one `submit_result` call may carry: the plugin protocol's own message bound (`maxMessageBytes` in
 * `src/plugin/host-limits.ts`, `PLUGIN_MESSAGE_BYTES` in `src/plugin-sdk.ts`), never a smaller number of its own. An
 * agent with more facts than this sends another batch; oversized calls are never split.
 */
export const SUBMISSION_MESSAGE_BYTES = 1_048_576;

/** The unit's terminal status, as the protocol declares it. */
type UnitEnd = Static<typeof PluginUnitEnd>;
type FinishRequest =
  | { readonly status: 'complete' }
  | { readonly status: 'partial'; readonly cause: string }
  | { readonly status: 'inapplicable'; readonly searched: string; readonly evidence: readonly PluginEvidence[] };

type FinishReceipt = {
  readonly requestedStatus: UnitEnd['state'];
  readonly effectiveStatus: UnitEnd['state'];
  readonly cause?: string;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly retractions: { readonly applied: number; readonly dropped: number };
  readonly receipt?: string;
};

function commandFailure(code: string, message: string, fixHint: string, path?: string) {
  return { error: { code, message, fixHint, ...(path === undefined ? {} : { path }), retryable: false } };
}


/** One entry the submission left out, with the place in the call and the reason a person can act on. */
export interface LeftOutEntry {
  readonly where: string;
  readonly reason: string;
}

/** What the agent submitted, as the unit's answer reads it: what stands, what it stated, and how it ended. */
export interface AgentSubmissionView {
  readonly vertices: readonly VertexResult[];
  readonly edges: readonly EdgeResult[];
  readonly removals: readonly PluginRemoval[];
  readonly problems: readonly UnitProblem[];
  /** The final marker, with the places of left-out entries composed into it; absent until the agent states it. */
  readonly end: UnitEnd | undefined;
  readonly dropped: readonly LeftOutEntry[];
}

/**
 * The one writer's own refusal of a batch: a kind the contract does not declare, a key of the wrong fields, an entry
 * outside the unit's scope. It is answered to the agent as the tool's own failure, so the entries beside it and the
 * work already committed stand, and it never stands for a lost lease, which propagates and stops the unit.
 */
export class SubmissionRefused extends Error {
  constructor(message: string, readonly code?: 'CONFLICT') { super(message); }
}

/**
 * The graph writer's refusal of a fact, in the words a person can act on (`<file>:<line>: CODE ...`, `src/graph/write.ts`):
 * an entry the writer will not take — a required parent the graph does not hold, a key the kind does not declare, an
 * identity that conflicts — never a lost lease, a closed transaction or a database failure. Such a refusal answers as the
 * tool's own failure, so the agent corrects the batch or ends the unit instead of the whole turn dying on one entry
 * (ALX-3124).
 */
const WRITER_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'REQUIRED_PARENT', 'MISSING_ENDPOINT', 'KEY_EDGE_CYCLE', 'UID_IDENTITY_CONFLICT', 'INVALID_KEY',
  'INVALID_IDENTITY_SCOPE', 'UNKNOWN_KIND', 'UNKNOWN_KEY', 'UNKNOWN_KEY_EDGE_ROLE', 'SOURCE_FORBIDDEN', 'TYPE_MISMATCH', 'CARDINALITY_INVALID',
]);
export function writerRefusalOf(error: unknown): SubmissionRefused | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  if (message === undefined) return undefined;
  // The writer's place is `<file>:<line>: CODE …`, so the code is the first word after the place, read as text.
  const recognized = message.split(': ').slice(1).some(part => WRITER_REFUSAL_CODES.has(part.split(' ', 1)[0]!));
  return recognized ? new SubmissionRefused(message) : undefined;
}

/** What the submission commits through: the unit's own validation and the graph's one writer, with the S2 seams. */
export interface AgentSubmissionHost {
  /** The production host can record a parseable batch even when no application facts survive validation. */
  readonly durableBatches?: true;
  readonly loadReceipts?: () => Promise<readonly { readonly request: unknown; readonly answer: unknown }[]>;
  readonly incompleteCoverage?: string;
  readonly prepareGraphRows?: (operation: Pick<PluginFactsOperation, 'vertices' | 'edges'>) => Promise<void>;
  readonly validateRow?: (operation: PluginFactsOperation) => string | void | Promise<string | void>;
  readonly verifyEvidenceLocator?: (evidence: PluginEvidence) => Promise<boolean>;
  readonly unitId: string;
  /** The unit's contract, as the plugin declared it: the kinds and fields its facts may name. */
  readonly outputs: PluginContractDeclaration;
  /** The contract's vertex declarations, so an evidence target is the immutable content kind it names. */
  readonly evidenceContracts: readonly Pick<VertexContract, 'name' | 'evidence'>[];
  /** One text field of one entity, read from the graph so an evidence digest is checked against the content it cites. */
  readonly readValue: (kind: string, key: PluginEntityRef['key'], field: string, keyEdges?: PluginEntityRef['keyEdges']) => Promise<unknown>;
  /**
   * Commits one validated batch through the graph's one writer, under this unit's run and lease, and answers the receipt
   * it stands under. `duplicate` is true when the same payload already stands: nothing was written and nothing moved.
   */
  readonly commit: (operation: PluginFactsOperation, batch?: {
    readonly input: unknown;
    readonly requiredRelations?: readonly (readonly unknown[] | undefined)[];
    readonly rejected: readonly RejectedEntry[];
    readonly items: readonly SubmissionItem[];
    readonly uidIndices: readonly (number | undefined)[];
    readonly end?: UnitEnd;
    readonly retractionsDropped?: number;
    readonly retractionsHeld?: number;
    readonly replayOnly?: true;
  }) => Promise<{
    readonly receipt: string; readonly written: number; readonly duplicate: boolean; readonly deferredRetractions?: number;
    readonly requestId?: string;
    readonly rejected?: readonly RejectedEntry[];
    readonly items?: readonly SubmissionItem[];
    readonly end?: UnitEnd;
    readonly retractionsDropped?: number;
    readonly retractionsHeld?: number;
    /** The canonical uids of the vertices and edges the batch names, in the order the operation lists them (ALX-3329). */
    readonly uids?: readonly string[];
  }>;
  /** Called once per NEWLY committed batch, never for a duplicate: the checkpoint the loop breaker of S2 records. */
  readonly onFactBatchCommitted?: () => void;
  /** Asked before a call does anything: an authority that was cut takes no new work. */
  readonly isToolAuthorityRevoked?: () => boolean;
  readonly evidenceHint?: string;
}

/** The one client-visible refusal, as the model reads it: a tool's own failure, never a protocol error. */
function refused(message: string, code = 'refused'): UnitToolAnswer {
  return { answer: { error: { code, message: `${WHERE}: ${message}` } }, isError: true };
}

const factLists = { vertices: PluginVertexResult, edges: PluginEdgeResult, removals: PluginRemoval, edgeRemovals: PluginEdgeResult };
type FactList = keyof typeof factLists;
type FactEntry<Name extends FactList> = Static<(typeof factLists)[Name]>;
interface EntityBatchRow {
  readonly vertex: unknown;
  readonly requiredRelations?: readonly unknown[];
}

type RejectedEntry = LeftOutEntry & { readonly factId?: string; readonly identity?: string; readonly path?: string; readonly code?: 'INVALID_ARGUMENT' | 'EVIDENCE_INVALID' | 'CONFLICT' };
type SubmissionList = FactList | 'problems';
type SubmissionItem = Omit<BatchItem, 'key'> & { readonly list: SubmissionList; readonly factId: string };
interface SubmissionRow {
  readonly index: number;
  readonly list: SubmissionList;
  readonly where: string;
  readonly factId: string;
  readonly identity?: string;
  readonly payload: string;
  readonly duplicate: boolean;
}
type BatchItem = {
  readonly index: number;
  readonly key: string;
  readonly status: 'accepted' | 'duplicate' | 'held' | 'rejected';
  /** The canonical identity of an accepted or repeated row, stated once the graph holds it (ALX-3329). */
  readonly uid?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly fixHint?: string;
  readonly path?: string;
};
const batchPaths: Readonly<Record<FactList, string>> = { vertices: 'entities', edges: 'relations', removals: 'entities', edgeRemovals: 'relations' };
const submissionLists = ['vertices', 'edges', 'removals', 'edgeRemovals', 'problems'] as const;

function rowPayload(list: SubmissionList, entry: unknown, relations: readonly unknown[] = []) {
  return canonicalJson([list, entry, relations.map(relation => canonicalJson(relation)).sort(byCodePoint)]);
}

function withoutFactId(value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'factId')) return value;
  const { factId: _, ...entry } = value as Record<string, unknown>;
  return entry;
}

/** An entry can have a usable identity even if its evidence or values do not match the protocol. */
function identityOf(name: FactList, entry: unknown): string | undefined {
  if (entry === null || typeof entry !== 'object') return undefined;
  const { kind, key, keyEdges, from, to, discriminator } = entry as Record<string, unknown>;
  if (name === 'vertices' || name === 'removals') {
    const ref = { kind, key, ...(keyEdges === undefined ? {} : { keyEdges }) };
    return Value.Check(PluginEntityRef, ref) ? JSON.stringify([name, canonicalEntity(ref)]) : undefined;
  }
  const edge = { kind, from, to, ...(discriminator === undefined ? {} : { discriminator }) };
  return Value.Check(PluginEdgeResult, edge)
    ? JSON.stringify([name, edge.kind, canonicalEntity(edge.from), canonicalEntity(edge.to), edge.discriminator ?? ''])
    : undefined;
}

/** An evidence target a client wrote as a uid or a `{uid}` ref instead of the pinned read's `evidenceBase`. */
function namesBareReference(entry: unknown): boolean {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const evidence = (entry as { readonly evidence?: unknown }).evidence;
  if (evidence === null || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  const target = (evidence as { readonly target?: unknown }).target;
  const source = (evidence as { readonly source?: unknown }).source;
  const bare = (value: unknown) => typeof value === 'string' || (value !== null && typeof value === 'object' && !Array.isArray(value) && 'uid' in value && !('kind' in value));
  return bare(target) || bare(source);
}

/** The words the left-out entries are named in, as the answer and the run's record carry them. */
function leftOutText(dropped: readonly LeftOutEntry[]): string {
  return `${String(dropped.length)} ${dropped.length === 1 ? 'entry was' : 'entries were'} left out: ${dropped.map((one) => `${one.where}: ${one.reason}`).join('; ')}`;
}

/**
 * What the tool answers one call with: the receipt the batch stands under, every entry it left out, and what stands
 * over from this call — the retractions a final marker has not yet completed, and the retractions a partial end drops.
 */
function ack(receipt: string | null, written: number, duplicate: boolean, dropped: readonly LeftOutEntry[], end: UnitEnd | undefined, holding: { readonly retractions?: number; readonly droppedRetractions?: number; readonly deferredRetractions?: number } = {}, items: readonly SubmissionItem[] = [], requestId?: string): UnitToolAnswer {
  return {
    answer: {
      receipt,
      ...(requestId === undefined ? {} : { requestId }),
      committed: written,
      duplicate,
      ...(items.length === 0 ? {} : { items }),
      ...(dropped.length === 0 ? {} : { dropped: dropped.map((one) => `${one.where}: ${one.reason}`) }),
      ...(holding.retractions === undefined || holding.retractions === 0 ? {} : { retractionsHeld: holding.retractions }),
      ...(holding.deferredRetractions === undefined ? {} : { deferredRetractions: holding.deferredRetractions }),
      ...(holding.droppedRetractions === undefined || holding.droppedRetractions === 0 ? {} : { retractionsDropped: holding.droppedRetractions }),
      ...(end === undefined ? {} : { end: end.state }),
    },
    isError: false,
  };
}

/**
 * One unit's submission: the facts its agent stated through `submit_result`, and the final marker it ended with. The
 * state lives as long as the unit's turn: every committed batch is in the graph, so a pause, a stop, an error, a
 * cancellation or a restart finds it there, never in this module.
 */
export function createAgentSubmission(host: AgentSubmissionHost) {
  const evidenceHint = host.evidenceHint ?? evidenceFormat;
  const vertices: VertexResult[] = [];
  const edges: EdgeResult[] = [];
  const removals: PluginRemoval[] = [];
  // A retraction is sound only under a complete answer (0039 item 24: a partial unit never deletes what it did not
  // see), so a batch holds its retractions until the final marker, and a partial end drops them, named in the answer.
  const heldRemovals: PluginRemoval[] = [];
  const heldEdgeRemovals: EdgeResult[] = [];
  const problems: UnitProblem[] = [];
  let dropped: RejectedEntry[] = [];
  type AcceptedEntry = { readonly where: string; readonly payload: string };
  const firstAt = new Map<string, AcceptedEntry>();
  /** The canonical uid the commit answered for each accepted identity, so a replay states the same row's uid. */
  const identityUids = new Map<string, string>();
  const acceptedIds = new Map<string, string>();
  const acceptedFactIds = new Map<string, string>();
  const issuedIds = new Set<string>();
  const statedBatches = new Map<string, { receipt: string | null; written: number; leftOut: readonly RejectedEntry[]; items: readonly SubmissionItem[] }>();
  // Cache only text that exists. A missing target can still be supplied later in this turn.
  const verifiedLocators = new Set<string>();
  const evidenceContents = new Map<string, { lines: number; digest?: string }>();
  let end: UnitEnd | undefined;
  let previous = Promise.resolve();
  let finalReceipt: { readonly key: string; readonly receipt: FinishReceipt } | undefined;
  let restoration: Promise<void> | undefined;

  async function restore() {
    const latest = new Map<string, { order: number; item: SubmissionItem; entry: unknown; relations: readonly unknown[] }>();
    let endOrder = 0;
    for (const receipt of await host.loadReceipts?.() ?? []) {
      const request = receipt.request as { submission?: unknown; requiredRelations?: readonly (readonly unknown[])[] };
      const parsed = submissionEnvelope.safeParse(request?.submission);
      if (!parsed.success) continue;
      const answer = receipt.answer as { confirmationOrder?: number; items?: readonly SubmissionItem[]; end?: UnitEnd } | undefined;
      const order = answer?.confirmationOrder;
      if (typeof order !== 'number' || !Number.isSafeInteger(order) || !Array.isArray(answer?.items)) continue;
      if (order > endOrder && Value.Check(PluginUnitEnd, answer?.end)) {
        end = answer.end;
        endOrder = order;
      }
      for (const item of answer.items as readonly SubmissionItem[]) {
        if (!submissionLists.includes(item.list) || typeof item.factId !== 'string' ||
          !Number.isSafeInteger(item.index) || item.index < 0 ||
          !['accepted', 'duplicate', 'held', 'rejected'].includes(item.status) || (latest.get(item.factId)?.order ?? 0) >= order) continue;
        const entry = withoutFactId(parsed.data[item.list]?.[item.index]);
        if (entry === undefined) continue;
        const relations = item.list === 'vertices' ? request.requiredRelations?.[item.index] ?? [] : [];
        latest.set(item.factId, { order, item, entry, relations });
      }
    }
    for (const { item, entry, relations } of [...latest.values()].sort((a, b) => a.order - b.order)) {
      const { factId, list, index } = item;
      const where = `${list}[${index}]`;
      issuedIds.add(factId);
      const identity = list === 'problems' ? undefined : identityOf(list, entry);
      if (item.status === 'rejected') {
        dropped.push({ where, factId, identity, reason: item.reason ?? 'The row was refused.', path: item.path });
        continue;
      }
      const payload = rowPayload(list, entry, relations);
      acceptedIds.set(factId, payload);
      if (!acceptedFactIds.has(payload)) acceptedFactIds.set(payload, factId);
      const first = identity === undefined ? undefined : firstAt.get(identity);
      if (identity !== undefined) {
        firstAt.set(identity, { where, payload: canonicalJson([entry, relations.map(relation => canonicalJson(relation)).sort(byCodePoint)]) });
        if (item.uid !== undefined) identityUids.set(identity, item.uid);
      }
      if (list === 'vertices' && first === undefined && Value.Check(PluginVertexResult, entry)) {
        vertices.push(entry);
        for (const relation of relations) {
          if (!Value.Check(PluginEdgeResult, relation)) continue;
          const edgeIdentity = identityOf('edges', relation)!;
          if (firstAt.has(edgeIdentity)) continue;
          firstAt.set(edgeIdentity, { where, payload: canonicalJson([relation, []]) });
          edges.push(relation);
        }
      }
      if (list === 'edges' && first === undefined && Value.Check(PluginEdgeResult, entry)) edges.push(entry);
      if (list === 'problems' && Value.Check(PluginUnitProblem, entry)) problems.push(entry);
      if (list === 'removals' && first === undefined && Value.Check(PluginRemoval, entry)) {
        if (end === undefined) heldRemovals.push(entry);
        else if (end.state === 'complete') removals.push(entry);
      }
      if (list === 'edgeRemovals' && end === undefined && Value.Check(PluginEdgeResult, entry)) heldEdgeRemovals.push(entry);
    }
  }

  function issueFactId(): string {
    let id: string;
    do { id = randomBytes(9).toString('base64url'); } while (issuedIds.has(id));
    issuedIds.add(id);
    return id;
  }

  const evidenceReason = async (evidence: PluginEvidence | undefined): Promise<string | undefined> => {
    const descriptor = host.evidenceContracts.find((kind) => kind.name === evidence?.target?.kind && kind.evidence?.immutable === true)?.evidence;
    const missing = `it is not a citation: ${evidenceHint}`;
    if (evidence?.target === undefined || evidence.lineStart === undefined || evidence.lineEnd === undefined || descriptor?.contentField === undefined) return missing;
    const { target, lineEnd } = evidence;
    if (evidence.lineStart > lineEnd) return 'its evidence line range is reversed';
    const entity = canonicalEntity(target);
    const cacheKey = JSON.stringify([entity, descriptor.contentField]);
    let cached = evidenceContents.get(cacheKey);
    if (cached === undefined) {
      const content = await host.readValue(target.kind, target.key, descriptor.contentField, target.keyEdges);
      if (typeof content !== 'string') return missing;
      cached = { lines: content.split('\n').length, digest: createHash('sha256').update(content).digest('hex') };
      evidenceContents.set(cacheKey, cached);
    }
    if (descriptor.digestField !== undefined && target.key[descriptor.digestField] !== cached.digest) return 'its immutable evidence digest does not match the graph content';
    if (evidence.digest !== undefined && evidence.digest !== cached.digest) return 'its stated digest does not match the graph content';
    if (host.verifyEvidenceLocator !== undefined) {
      const locator = JSON.stringify([entity, evidence.source === undefined ? null : canonicalEntity(evidence.source), evidence.path, evidence.commit, evidence.digest]);
      if (!verifiedLocators.has(locator)) {
        if (!await host.verifyEvidenceLocator(evidence)) return 'its locator does not match the authorized pinned source';
        verifiedLocators.add(locator);
      }
    }
    if (lineEnd > cached.lines) return 'its evidence line range is outside the graph file';
    return undefined;
  };

  /** The entries of one list this submission can take, the rest named by their place and reason. */
  const take = async <Name extends FactList>(
    name: Name, list: readonly unknown[], leftOut: RejectedEntry[], pending: Map<string, AcceptedEntry>,
    attached?: { readonly byRow: readonly (readonly unknown[] | undefined)[]; readonly kept: EdgeResult[]; readonly observed: EdgeResult[] },
    blockedRows?: ReadonlySet<string>,
    duplicates?: Set<string>,
    observed?: FactEntry<Name>[],
  ): Promise<FactEntry<Name>[]> => {
    const kept: FactEntry<Name>[] = [];
    const retracts = name === 'removals' || name === 'edgeRemovals';
    const resultList = name === 'edgeRemovals' ? 'edges' : name;
    for (const [index, entry] of list.entries()) {
      const where = `${name}[${String(index)}]`;
      if (blockedRows?.has(where)) continue;
      const identity = identityOf(name, entry);
      if (!Value.Check(factLists[name], entry) || identity === undefined) {
        if (namesBareReference(entry)) {
          leftOut.push({ where, identity, code: 'EVIDENCE_INVALID', path: `/${batchPaths[name]}/${String(index)}/evidence`, reason: `its evidence.target is a bare uid: ${evidenceHint}` });
          continue;
        }
        leftOut.push({ where, identity, reason: 'it does not match the protocol for this list' });
        continue;
      }
      const checked = validateUnitResult(host.outputs, { unitId: host.unitId, [resultList]: [entry], end: { state: 'complete' } });
      if (!checked.ok) {
        const field = checked.refusal.where.slice(`${resultList}[0].`.length);
        const detail = checked.refusal.message.slice(checked.refusal.where.length + 2);
        leftOut.push({ where, identity, reason: field === '' ? detail : `${field}: ${detail}` });
        continue;
      }
      const reason = retracts ? undefined : await evidenceReason(entry.evidence);
      if (reason !== undefined) {
        leftOut.push({ where, identity, reason, code: 'EVIDENCE_INVALID' });
        continue;
      }
      const relations = attached?.byRow[index] ?? [];
      const payload = canonicalJson([entry, relations.map(relation => canonicalJson(relation)).sort(byCodePoint)]);
      const first = pending.get(identity) ?? firstAt.get(identity);
      if (first !== undefined) {
        if (retracts || first.payload === payload) {
          duplicates?.add(where);
          continue;
        }
        leftOut.push({ where, code: 'CONFLICT', reason: `it is a duplicate of ${first.where}: the same ${name === 'vertices' ? 'kind and key' : 'ends and discriminator'}` });
        continue;
      }
      let uid: string | void;
      try {
        uid = await host.validateRow?.({ [name]: [entry] });
      } catch (error) {
        if (!(error instanceof SubmissionRefused)) throw error;
        leftOut.push({ where, identity, reason: error.message, code: error.code });
        continue;
      }
      if (attached !== undefined && relations.length > 0) {
        // An attached relation never survives refusal of its entity, or vice versa.
        const staged = new Map(pending);
        const invalid: RejectedEntry[] = [];
        const observedEdges: EdgeResult[] = [];
        const edges = await take('edges', relations, invalid, staged, undefined, undefined, undefined, observedEdges);
        const issue = invalid[0];
        if (issue !== undefined) {
          const relationIndex = issue.where.slice('edges['.length, -1);
          leftOut.push({ ...issue, where, identity, path: `/entities/${index}/requiredRelations/${relationIndex}` });
          continue;
        }
        for (const [key, held] of staged) pending.set(key, held);
        attached.kept.push(...edges);
        attached.observed.push(...observedEdges);
      }
      pending.set(identity, { where, payload });
      if (uid === undefined) kept.push(entry as FactEntry<Name>);
      else {
        identityUids.set(identity, uid);
        duplicates?.add(where);
        observed?.push(entry as FactEntry<Name>);
      }
    }
    return kept;
  };

  const accept = async (
    input: unknown, rejected?: (entries: readonly RejectedEntry[]) => void,
    requiredRelations?: readonly (readonly unknown[] | undefined)[],
  ): Promise<UnitToolAnswer> => {
    if (host.isToolAuthorityRevoked?.() === true) return refused('this unit\'s authority was revoked, so it takes no new work', 'revoked');
    if (end !== undefined && host.durableBatches !== true) return refused(`the unit already ended with ${JSON.stringify(end.state)}: a final marker is stated once, and no batch follows it`);
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return refused('the arguments are one object naming vertices, edges, removals, edgeRemovals, problems and end');
    // A collection that is no list is a malformed call, never an empty complete one: it names nothing, so it states
    // nothing, and the agent is told which field it wrote wrong.
    for (const name of ['vertices', 'edges', 'removals', 'edgeRemovals', 'problems'] as const) {
      const value = (input as Record<string, unknown>)[name];
      if (value !== undefined && !Array.isArray(value)) return refused(`the submission's ${JSON.stringify(name)} is no list`);
    }
    const parsed = submissionEnvelope.safeParse(input);
    if (!parsed.success) {
      return refused(`the arguments are not one submission: ${parsed.error.issues[0]!.message}`);
    }
    const bytes = Buffer.byteLength(canonicalJson(requiredRelations === undefined ? input : [input, requiredRelations]), 'utf8');
    if (bytes > SUBMISSION_MESSAGE_BYTES) return refused(`this call weighs ${String(bytes)} bytes, past the ${String(SUBMISSION_MESSAGE_BYTES)} byte message the unit's server reads: send the facts in another batch, and nothing is split or queued for you`);
    const held = parsed.data;
    await (restoration ??= restore());
    const leftOut: RejectedEntry[] = [];
    // A batch stated before, word for word, answers the receipt it stands under: no second write, no second progress,
    // and no second naming of its entries. A call that states the final marker is never short-circuited by this.
    const payloadKey = held.end === undefined
      ? canonicalJsonDigest({ vertices: held.vertices ?? [], edges: held.edges ?? [], removals: held.removals ?? [], edgeRemovals: held.edgeRemovals ?? [], problems: held.problems ?? [], ...(requiredRelations === undefined ? {} : { requiredRelations }) })
      : undefined;
    const holding = () => ({ retractions: heldRemovals.length + heldEdgeRemovals.length });
    if (payloadKey !== undefined) {
      const standing = statedBatches.get(payloadKey);
      if (standing !== undefined) {
        rejected?.(standing.leftOut);
        return ack(standing.receipt, standing.written, true, standing.leftOut, end, holding(), standing.items);
      }
    }

    const rows: SubmissionRow[] = [];
    const claimedIds = new Set<string>();
    const openIds = new Set(dropped.map(row => row.factId));
    function prepare(list: SubmissionList, entries: readonly unknown[]) {
      return entries.map((raw, index) => {
        const where = `${list}[${index}]`;
        const object = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
        const supplied = object !== undefined && Object.hasOwn(object, 'factId');
        const reference = object?.factId;
        const entry = withoutFactId(raw);
        const identity = list === 'problems' ? undefined : identityOf(list, entry);
        const payload = rowPayload(list, entry, list === 'vertices' ? requiredRelations?.[index] : undefined);
        const accepted = typeof reference === 'string' ? acceptedIds.get(reference) : undefined;
        const duplicate = accepted === payload;
        const open = typeof reference === 'string' && openIds.has(reference);
        const validReference = typeof reference === 'string' && !claimedIds.has(reference) && (open || duplicate);
        const knownId = identity === undefined ? undefined : acceptedFactIds.get(payload);
        const factId = validReference ? reference : !supplied && knownId !== undefined ? knownId : issueFactId();
        claimedIds.add(factId);
        rows.push({ list, index, where, factId, identity, payload, duplicate: validReference && duplicate });
        if (supplied && !validReference) {
          leftOut.push({ where, factId, code: 'CONFLICT', reason: accepted === undefined
            ? 'This factId does not name an available rejection in this submission.'
            : 'The accepted fact cannot be replaced.' });
        }
        return entry;
      });
    }
    const blockedRows = new Set<string>();
    const pending = new Map<string, AcceptedEntry>();
    const nestedEdges: EdgeResult[] = [];
    const observedVertices: VertexResult[] = [];
    const observedEdges: EdgeResult[] = [];
    const duplicates = new Set<string>();
    const candidates = {
      vertices: prepare('vertices', held.vertices ?? []),
      edges: prepare('edges', held.edges ?? []),
      removals: prepare('removals', held.removals ?? []),
      edgeRemovals: prepare('edgeRemovals', held.edgeRemovals ?? []),
      problems: prepare('problems', held.problems ?? []),
    };
    for (const row of leftOut) blockedRows.add(row.where);
    for (const row of rows) if (row.duplicate) blockedRows.add(row.where);
    await host.prepareGraphRows?.({
      vertices: candidates.vertices.filter((row): row is VertexResult => Value.Check(PluginVertexResult, row)),
      edges: [...candidates.edges, ...(requiredRelations ?? []).flatMap(relations => relations ?? [])]
        .filter((row): row is EdgeResult => Value.Check(PluginEdgeResult, row)),
    });
    const validation: RejectedEntry[] = [];
    const keptVertices = await take('vertices', candidates.vertices, validation, pending,
      requiredRelations === undefined ? undefined : { byRow: requiredRelations, kept: nestedEdges, observed: observedEdges }, blockedRows, duplicates, observedVertices);
    const keptEdges = [...nestedEdges, ...await take('edges', candidates.edges, validation, pending, undefined, blockedRows, duplicates, observedEdges)];
    const keptRemovals = await take('removals', candidates.removals, validation, pending, undefined, blockedRows, duplicates);
    const keptEdgeRemovals = await take('edgeRemovals', candidates.edgeRemovals, validation, pending, undefined, blockedRows, duplicates);
    const keptProblems: UnitProblem[] = [];
    for (const [index, entry] of candidates.problems.entries()) {
      const where = `problems[${index}]`;
      if (blockedRows.has(where)) continue;
      if (!Value.Check(PluginUnitProblem, entry)) { validation.push({ where, reason: 'it is no problem of the protocol: a path, a line and the words of what was wrong' }); continue; }
      keptProblems.push(entry as UnitProblem);
    }
    const idsByPlace = new Map(rows.map(row => [row.where, row.factId]));
    leftOut.push(...validation.map(row => ({ ...row, factId: idsByPlace.get(row.where) })));
    const refusals = new Map(leftOut.map(row => [row.where, row]));
    let items: readonly SubmissionItem[] = rows.map(({ index, list, where, factId, duplicate, identity }) => {
      const refusal = refusals.get(where);
      if (refusal !== undefined) return { index, list, factId, status: 'rejected',
        code: refusal.code ?? 'INVALID_ARGUMENT', reason: refusal.reason,
        path: refusal.path ?? `/${list}/${index}`,
        fixHint: refusal.code === 'EVIDENCE_INVALID' ? evidenceHint : 'Correct the row and resubmit it with this factId.',
      };
      const uid = identity === undefined ? undefined : identityUids.get(identity);
      return { index, list, factId, status: duplicate || duplicates.has(where) ? 'duplicate' : list === 'removals' || list === 'edgeRemovals' ? 'held' : 'accepted', ...(uid === undefined ? {} : { uid }) };
    });
    rejected?.(leftOut);
    const facts = keptVertices.length + keptEdges.length;
    let marker: UnitEnd | undefined;
    if (held.end !== undefined) {
      if (held.end === null || typeof held.end !== 'object' || Array.isArray(held.end)) return refused('"end" is one final marker: {"state":"complete"}, {"state":"partial","cause":"..."} or {"state":"inapplicable","searched":"...","evidence":[...]}');
      if (!Value.Check(PluginUnitEnd, held.end)) {
        const first = [...Value.Errors(PluginUnitEnd, held.end)][0];
        return refused(`"end" is no final marker of the protocol: ${first === undefined ? 'its shape is not one of the three' : first.message}`);
      }
      marker = held.end as UnitEnd;
      if (marker.state === 'inapplicable' && vertices.length + edges.length + facts > 0) return refused('inapplicable requires a complete search with no instances');
      if (marker.state === 'inapplicable' && (problems.length + keptProblems.length > 0 || dropped.length + leftOut.length > 0 || heldRemovals.length + heldEdgeRemovals.length + keptRemovals.length + keptEdgeRemovals.length > 0)) return refused('inapplicable requires a complete search with no unread places, no retraction and no entry left out');
    }
    const touched = new Set(rows.map(row => row.factId));
    const nextDropped = dropped.filter(row => (row.factId === undefined || !touched.has(row.factId)) &&
      (rejected === undefined || row.identity === undefined || !pending.has(row.identity))).concat(leftOut);
    const recordBatch = host.durableBatches === true;
    // Keep accepted rows, but leave this unit open so rows rejected in this call can be corrected.
    if (recordBatch && leftOut.length > 0) marker = undefined;
    const pendingRemovals = [...heldRemovals, ...keptRemovals];
    const pendingEdgeRemovals = [...heldEdgeRemovals, ...keptEdgeRemovals];
    if (recordBatch && marker !== undefined) {
      const incompleteness = host.incompleteCoverage ?? (problems.length + keptProblems.length > 0 ? 'The unit reported places it could not read.' : undefined);
      const refusals = nextDropped.length === 0 ? undefined : leftOutText(nextDropped);
      const cause = [marker.state === 'partial' ? marker.cause : undefined, incompleteness, refusals].filter(Boolean).join('; ');
      if (cause !== '') marker = { state: 'partial', cause };
    }
    const retractionsDropped = recordBatch && marker?.state === 'partial' ? pendingRemovals.length + pendingEdgeRemovals.length : 0;
    // The facts of this call, committed whole and acknowledged only once the graph holds them. A refusal is the
    // writer's own words, and it leaves this submission as it was: nothing is remembered of a batch that never stood.
    let receipt: string | null = null;
    let requestId: string | undefined;
    let written = 0;
    let duplicate = false;
    if (facts > 0 || recordBatch) {
      let result: Awaited<ReturnType<AgentSubmissionHost['commit']>>;
      try {
        const settleRetractions = recordBatch && marker?.state === 'complete';
        const operation = {
          ...(keptVertices.length === 0 ? {} : { vertices: keptVertices }),
          ...(keptEdges.length === 0 ? {} : { edges: keptEdges }),
          ...(!settleRetractions || pendingRemovals.length === 0 ? {} : { removals: pendingRemovals }),
          ...(!settleRetractions || pendingEdgeRemovals.length === 0 ? {} : { edgeRemovals: pendingEdgeRemovals }),
        };
        const writes = new Map([
          ...keptVertices.map((entry, index) => [identityOf('vertices', entry), index] as const),
          ...keptEdges.map((entry, index) => [identityOf('edges', entry), keptVertices.length + index] as const),
        ]);
        result = await host.commit(operation, recordBatch ? {
          input, requiredRelations, rejected: leftOut.map(({ where, reason, factId, identity, path, code }) => ({
            where, reason, ...(factId === undefined ? {} : { factId }), ...(identity === undefined ? {} : { identity }),
            ...(path === undefined ? {} : { path }), ...(code === undefined ? {} : { code }),
          })),
          items,
          uidIndices: rows.map(row => refusals.has(row.where) ? undefined : writes.get(row.identity)),
          end: marker,
          retractionsDropped,
          retractionsHeld: marker === undefined ? pendingRemovals.length + pendingEdgeRemovals.length : 0,
          ...(end === undefined ? {} : { replayOnly: true }),
        } : undefined);
      } catch (error) {
        if (error instanceof SubmissionRefused) return refused(error.message, 'not-committed');
        const refusal = writerRefusalOf(error);
        if (refusal !== undefined) return refused(refusal.message, 'not-committed');
        throw error;
      }
      receipt = result.receipt;
      requestId = result.requestId;
      written = result.written;
      duplicate = result.duplicate;
      if (result.rejected !== undefined) {
        leftOut.splice(0, leftOut.length, ...result.rejected);
        rejected?.(leftOut);
      }
      if (recordBatch && duplicate) return ack(receipt, written, true, leftOut, result.end,
        { retractions: result.retractionsHeld, droppedRetractions: result.retractionsDropped }, result.items ?? items, requestId);
      items = result.items ?? items;
      // The writer named the uids inside its own transaction, vertices before edges: the rows of this call read the
      // canonical identity back, so a later command names the same subject without a second read (ALX-3329).
      if (result.uids !== undefined) {
        const subjects: readonly (readonly [FactList, unknown])[] = [
          ...keptVertices.map(entry => ['vertices', entry] as const),
          ...keptEdges.map(entry => ['edges', entry] as const),
        ];
        for (const [position, [name, entry]] of subjects.entries()) {
          const uid = result.uids[position];
          const identity = identityOf(name, entry);
          if (uid !== undefined && identity !== undefined) identityUids.set(identity, uid);
        }
      }
      if (!result.duplicate && facts > 0) host.onFactBatchCommitted?.();
      vertices.push(...keptVertices, ...observedVertices);
      edges.push(...keptEdges, ...observedEdges);
    }
    for (const [identity, entry] of pending) firstAt.set(identity, entry);
    problems.push(...keptProblems);
    dropped = nextDropped;
    for (const row of rows) {
      if (refusals.has(row.where)) continue;
      acceptedIds.set(row.factId, row.payload);
      if (!acceptedFactIds.has(row.payload)) acceptedFactIds.set(row.payload, row.factId);
    }
    heldRemovals.push(...keptRemovals);
    heldEdgeRemovals.push(...keptEdgeRemovals);
    if (!recordBatch && payloadKey !== undefined) {
      statedBatches.set(payloadKey, { receipt, written, leftOut, items });
    }
    if (marker === undefined) return ack(receipt, written, duplicate, leftOut, end, holding(), items, requestId);
    if (recordBatch) {
      if (marker.state === 'complete') removals.push(...heldRemovals);
      heldRemovals.length = 0;
      heldEdgeRemovals.length = 0;
      end = marker;
      return ack(receipt, written, duplicate, leftOut, end, { droppedRetractions: retractionsDropped }, items, requestId);
    }

    // The final marker settles the retractions this submission holds: a complete answer commits them under their own
    // receipt, and a partial one drops them, so an interrupted unit never deletes what it did not see (0039 item 24).
    const heldCount = heldRemovals.length + heldEdgeRemovals.length;
    if (dropped.length > 0) {
      const cause = leftOutText(dropped);
      marker = { state: 'partial', cause: marker.state === 'partial' ? `${marker.cause}; ${cause}` : cause };
    }
    if (marker.state !== 'complete') {
      heldRemovals.length = 0;
      heldEdgeRemovals.length = 0;
      end = marker;
      return ack(receipt, written, duplicate, leftOut, end, { droppedRetractions: heldCount }, items);
    }
    if (heldCount === 0) {
      end = marker;
      return ack(receipt, written, duplicate, leftOut, end, {}, items);
    }
    let retraction: Awaited<ReturnType<AgentSubmissionHost['commit']>>;
    try {
      retraction = await host.commit({ removals: [...heldRemovals], ...(heldEdgeRemovals.length === 0 ? {} : { edgeRemovals: [...heldEdgeRemovals] }) });
    } catch (error) {
      if (error instanceof SubmissionRefused) return refused(error.message, 'not-committed');
      const refusal = writerRefusalOf(error);
      if (refusal !== undefined) return refused(refusal.message, 'not-committed');
      throw error;
    }
    if (!retraction.duplicate) host.onFactBatchCommitted?.();
    for (const removal of heldRemovals) removals.push(removal);
    heldRemovals.length = 0;
    heldEdgeRemovals.length = 0;
    end = marker;
    return ack(retraction.receipt, retraction.written, retraction.duplicate, leftOut, end, {
      ...(retraction.deferredRetractions === undefined ? {} : { deferredRetractions: retraction.deferredRetractions }),
    }, items);
  };

  // Tool requests can overlap. Each observes the receipts and final marker of the calls before it.
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const current = previous.then(operation);
    previous = current.then(() => undefined, () => undefined);
    return current;
  }
  const unfinished = () => serialize(async () => {
    await (restoration ??= restore());
    return dropped.flatMap(({ factId, where, path, reason }) => factId === undefined ? [] : [{
      factId, where, reason, ...(path === undefined ? {} : { path }),
    }]);
  });
  const submit = (input: unknown, requiredRelations?: readonly (readonly unknown[])[]) =>
    serialize(() => accept(input, undefined, requiredRelations));
  const putLists = (
    batch: Partial<Record<FactList, readonly unknown[]>>, requiredRelations?: readonly (readonly unknown[])[],
  ) => serialize(async () => {
    if (host.isToolAuthorityRevoked?.() === true) {
      return commandFailure('TURN_CUT', 'This unit can no longer accept tool calls.', 'Finish the turn.');
    }
    if (end !== undefined) {
      return commandFailure('UNIT_FINALIZED', 'This unit already has a final marker.', 'Finish the turn.');
    }
    const rows = (Object.keys(batch) as FactList[]).flatMap(list =>
      batch[list]!.map((entry, index) => ({ list, index, identity: identityOf(list, entry) })));
    if (rows.length < 1 || rows.length > 20) {
      return commandFailure('INVALID_ARGUMENT', 'A batch must contain 1–20 rows.', 'Split the work across batches.');
    }
    const previouslyStated = new Set(firstAt.keys());
    let rejected = new Map<string, RejectedEntry>();
    const result = await accept(batch, refused => {
      rejected = new Map(refused.map(entry => [entry.where, entry]));
    }, requiredRelations);
    const answer = result.answer as { receipt?: string | null; duplicate?: boolean; error?: { code?: string; message?: string } };
    const failedCommit = result.isError && answer.error?.code === 'not-committed';
    const writerMessage = failedCommit ? answer.error?.message : undefined;
    const writerParts = writerMessage?.split(': ') ?? [];
    const writerCode = writerParts.findIndex(part => WRITER_REFUSAL_CODES.has(part.split(' ', 1)[0]!));
    const writerDetail = writerCode < 0 ? undefined : writerParts.slice(writerCode).join(': ');
    const omissions: RejectedEntry[] = [];
    const items: BatchItem[] = rows.map(({ list, index, identity }) => {
      const identityKey = identity ?? String(index);
      const key = Buffer.byteLength(identityKey) <= 200 ? identityKey : `sha256:${createHash('sha256').update(identityKey).digest('hex')}`;
      const uid = identity === undefined ? undefined : identityUids.get(identity);
      const where = `${list}[${index}]`;
      const refused = rejected.get(where);
      if (refused !== undefined || result.isError) {
        const code = refused?.code ?? (failedCommit ? 'NOT_COMMITTED' : 'INVALID_ARGUMENT');
        const detail = code === 'EVIDENCE_INVALID'
          ? [`The evidence is unavailable or invalid: ${refused?.reason ?? 'it names no verified immutable target and line range'}`, evidenceHint]
          : code === 'CONFLICT'
            ? ['The batch conflicts with an earlier row for this identity.', 'Keep one consistent row per identity.']
            : code === 'NOT_COMMITTED'
              ? [refused?.reason ?? writerDetail ?? 'The writer did not commit this row.', 'Check the identity, values and write scope.']
              : [refused?.reason ?? answer.error?.message ?? 'The row does not satisfy the unit contract.', 'Check the unit schema and supply all required values.'];
        if (failedCommit && (refused !== undefined || identity === undefined || !previouslyStated.has(identity))) {
          omissions.push({ where, identity, reason: detail[0]! });
        }
        return { index, key, status: 'rejected', code, reason: detail[0]!, fixHint: detail[1]!, path: refused?.path ?? `/${batchPaths[list]}/${index}` };
      }
      if (answer.duplicate === true || (identity !== undefined && previouslyStated.has(identity))) {
        return { index, key, status: 'duplicate', ...(uid === undefined ? {} : { uid }) };
      }
      if (identity !== undefined) previouslyStated.add(identity);
      return { index, key, status: list === 'removals' || list === 'edgeRemovals' ? 'held' : 'accepted', ...(uid === undefined ? {} : { uid }) };
    });
    if (omissions.length > 0) {
      const failedRows = new Set(omissions.map(item => item.identity ?? item.where));
      dropped = [...dropped.filter(item => !failedRows.has(item.identity ?? item.where)), ...omissions];
    }
    if (items.every(item => item.status === 'rejected')) {
      const refusedEvidence = items.some(item => item.code === 'EVIDENCE_INVALID');
      const failure = commandFailure(failedCommit ? 'NOT_COMMITTED' : 'INVALID_ARGUMENT', 'The batch admitted no rows.',
        refusedEvidence ? evidenceHint : 'Check the row diagnostics before submitting a correction.');
      return { error: { ...failure.error, items } };
    }
    return { ...(answer.receipt == null ? {} : { receipt: answer.receipt }), items };
  });
  const mutate = <T extends Record<string, unknown>>(operation: () => Promise<T>) => serialize(async () => {
    if (host.isToolAuthorityRevoked?.() === true) {
      return commandFailure('TURN_CUT', 'This unit can no longer accept tool calls.', 'Finish the turn.');
    }
    if (end !== undefined) {
      return commandFailure('UNIT_FINALIZED', 'This unit already has a final marker.', 'Finish the turn.');
    }
    return await operation();
  });
  const reportProblem = (input: UnitProblem) => mutate(async () => {
    const problem = { ...input, message: input.message.trim() };
    if (!Value.Check(PluginUnitProblem, problem) || Buffer.byteLength(problem.message) > 1024) {
      return commandFailure('INVALID_ARGUMENT', 'A problem needs a valid location and 1–1024 UTF-8 bytes of text.', 'Describe what failed at the specified source position.');
    }
    const key = canonicalJson(problem);
    if (problems.some(held => canonicalJson(held) === key)) return { status: 'duplicate' } as const;
    problems.push(problem);
    return { status: 'accepted' } as const;
  });
  const finish = (input: FinishRequest) => serialize(async () => {
    if (host.isToolAuthorityRevoked?.() === true) {
      return commandFailure('TURN_CUT', 'This unit can no longer accept tool calls.', 'Finish the turn.');
    }
    const key = canonicalJsonDigest(input);
    if (finalReceipt?.key === key) return finalReceipt.receipt;
    if (end !== undefined) {
      return commandFailure('UNIT_FINALIZED', 'This unit already has a final marker.', 'Replay the original marker for its receipt.');
    }

    const { status, ...fields } = input;
    let marker: UnitEnd = { ...fields, state: status } as UnitEnd;
    if (!Value.Check(PluginUnitEnd, marker)) {
      return commandFailure('INVALID_ARGUMENT', 'This is not a valid final marker.', 'Provide exactly the fields for the selected status.');
    }
    if (marker.state === 'partial') {
      const cause = marker.cause.trim();
      if (cause === '' || Buffer.byteLength(cause) > 1024) {
        return commandFailure('INVALID_ARGUMENT', 'The cause must be 1–1024 UTF-8 bytes.', 'State what prevented complete coverage.', '/cause');
      }
      marker = { ...marker, cause };
    }
    if (marker.state === 'inapplicable') {
      if (host.incompleteCoverage !== undefined) {
        return commandFailure('INVALID_ARGUMENT', 'The unit has not established the required coverage.', 'Use partial if the search is incomplete.');
      }
      const searched = marker.searched.trim();
      if (searched === '' || Buffer.byteLength(searched) > 1024 || marker.evidence.length > 10) {
        return commandFailure('INVALID_ARGUMENT', 'An inapplicable result needs a search summary of 1–1024 bytes and 1–10 citations.', 'Describe the scope and cite the exact lines searched.');
      }
      for (const [index, evidence] of marker.evidence.entries()) {
        const reason = await evidenceReason(evidence);
        if (reason !== undefined) {
          return commandFailure('EVIDENCE_INVALID', 'The citation could not be verified.', 'Use immutable content and an existing line range.', `/evidence/${index}`);
        }
      }
      marker = { ...marker, searched };
    }
    const incomplete = host.incompleteCoverage ?? (problems.length > 0 ? 'The unit reported places it could not read.' : undefined);
    if (marker.state === 'complete' && incomplete !== undefined) marker = { state: 'partial', cause: incomplete };

    const heldCount = heldRemovals.length + heldEdgeRemovals.length;
    const result = await accept({ end: marker });
    const effective = read().end;
    const answer = result.answer as { receipt?: string | null; deferredRetractions?: number; error?: { code?: string } };
    if (result.isError || effective === undefined) {
      return answer.error?.code === 'not-committed'
        ? commandFailure('NOT_COMMITTED', 'The writer refused the final operation.', 'Check the facts held for retraction and correct the request.')
        : commandFailure('INVALID_ARGUMENT', 'The unit has not established the required coverage.', 'Use partial if the search is incomplete or facts or problems remain.');
    }
    const complete = effective.state === 'complete';
    const receipt: FinishReceipt = {
      requestedStatus: status,
      effectiveStatus: effective.state,
      ...(effective.state === 'partial' ? { cause: effective.cause } : {}),
      acceptedCount: vertices.length + edges.length,
      rejectedCount: dropped.length,
      retractions: { applied: complete ? heldCount - (answer.deferredRetractions ?? 0) : 0, dropped: complete ? 0 : heldCount },
      ...(answer.receipt == null ? {} : { receipt: answer.receipt }),
    };
    finalReceipt = { key, receipt };
    return receipt;
  });

  const read = (): AgentSubmissionView => ({
    vertices: [...vertices], edges: [...edges], removals: [...removals], problems: [...problems], end,
    dropped: dropped.map(({ where, reason }) => ({ where, reason })),
  });

  return {
    submit, reportProblem, finish, read, mutate, unfinished,
    putBatch: (list: FactList, entries: readonly unknown[]) => putLists({ [list]: entries }),
    putEntities: (rows: readonly EntityBatchRow[]) =>
      putLists({ vertices: rows.map(row => row.vertex) }, rows.map(row => row.requiredRelations ?? [])),
    retract: (removals: readonly unknown[], edgeRemovals: readonly unknown[]) => putLists({ removals, edgeRemovals }),
  };
}
