/**
 * The one way an agent's unit states its facts and how it ended (plan ALX-2178, PR 1, sections 3 and 4): a typed
 * `submit_result` tool on the unit's own MCP server, in bounded batches, each acknowledged only once its facts stand in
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
import { createHash } from 'node:crypto';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import { canonicalEntity, validateUnitResult } from '../plugin/results.js';
import { PluginEdgeResult, PluginEntityRef, PluginRemoval, PluginUnitEnd, PluginUnitProblem, PluginVertexResult } from '../plugin/protocol.js';
import type { PluginContractDeclaration, PluginEdgeResult as EdgeResult, PluginEvidence, PluginFactsOperation, PluginUnitProblem as UnitProblem, PluginVertexResult as VertexResult } from '../plugin/protocol.js';
import type { VertexContract } from '../graph/contract.js';
import type { McpToolDefinition, UnitToolAnswer } from '../mcp/types.js';

/** Where this module's own failures stand: its source path, never the path of the file the engine was bundled into. */
const WHERE = 'src/fill/agent-submit.ts';

/**
 * The bytes one `submit_result` call may carry: the plugin protocol's own message bound (`maxMessageBytes` in
 * `src/plugin/host-limits.ts`, `PLUGIN_MESSAGE_BYTES` in `src/plugin-sdk.ts`), never a smaller number of its own. An
 * agent with more facts than this sends another batch; oversized calls are never split.
 */
export const SUBMISSION_MESSAGE_BYTES = 1_048_576;

/** What one call may name: the lists of facts and problems, and the final marker of the unit. */
const SubmissionInput = Type.Object({
  vertices: Type.Optional(Type.Array(Type.Unknown())),
  edges: Type.Optional(Type.Array(Type.Unknown())),
  removals: Type.Optional(Type.Array(Type.Unknown())),
  edgeRemovals: Type.Optional(Type.Array(Type.Unknown())),
  problems: Type.Optional(Type.Array(Type.Unknown())),
  end: Type.Optional(Type.Unknown()),
}, { additionalProperties: false });

/** The unit's terminal status, as the protocol declares it. */
type UnitEnd = Static<typeof PluginUnitEnd>;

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
export class SubmissionRefused extends Error {}

/**
 * The graph writer's refusal of a fact, in the words a person can act on (`<file>:<line>: CODE ...`, `src/graph/write.ts`):
 * an entry the writer will not take — a required parent the graph does not hold, a key the kind does not declare, an
 * identity that conflicts — never a lost lease, a closed transaction or a database failure. Such a refusal answers as the
 * tool's own failure, so the agent corrects the batch or ends the unit instead of the whole turn dying on one entry
 * (ALX-3124).
 */
const WRITER_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'REQUIRED_PARENT', 'MISSING_ENDPOINT', 'KEY_EDGE_CYCLE', 'UID_IDENTITY_CONFLICT', 'INVALID_KEY',
  'INVALID_IDENTITY_SCOPE', 'UNKNOWN_KIND', 'UNKNOWN_KEY', 'UNKNOWN_KEY_EDGE_ROLE', 'SOURCE_FORBIDDEN', 'TYPE_MISMATCH',
]);
export function writerRefusalOf(error: unknown): SubmissionRefused | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  if (message === undefined) return undefined;
  // The writer's place is `<file>:<line>: CODE …`, so the code is the first word after the place, read as text.
  const at = message.indexOf(': ');
  if (at < 0) return undefined;
  const rest = message.slice(at + 2);
  const stop = rest.indexOf(' ');
  return WRITER_REFUSAL_CODES.has(stop < 0 ? rest : rest.slice(0, stop)) ? new SubmissionRefused(message) : undefined;
}

/** What the submission commits through: the unit's own validation and the graph's one writer, with the S2 seams. */
export interface AgentSubmissionHost {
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
  readonly commit: (operation: PluginFactsOperation) => Promise<{ readonly receipt: string; readonly written: number; readonly duplicate: boolean }>;
  /** Called once per NEWLY committed batch, never for a duplicate: the checkpoint the loop breaker of S2 records. */
  readonly onFactBatchCommitted?: () => void;
  /** Asked before a call does anything: an authority that was cut takes no new work. */
  readonly isToolAuthorityRevoked?: () => boolean;
}

/** The tool an agent's session is given: the facts of its unit, in batches, and how the unit ended. */
export const SUBMIT_RESULT_TOOL: McpToolDefinition = {
  name: 'submit_result',
  description: 'Submits the facts your unit found and, in one call of its own, how the unit ended. Send the vertices, edges, removals and problems the contract allows, in as many batches as you need; the answer is given only after the graph holds them, and it names every entry that could not be taken with its place and the reason. The last call states the end: {"state":"complete"} when everything your input holds was read, {"state":"partial","cause":"<what is missing and why>"} when it was not, or {"state":"inapplicable","searched":"<the scope you searched>","evidence":[...]} when the kind has no instance. The chat text is not read: facts and the final marker go through this tool alone.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      vertices: { type: 'array', items: { type: 'object' }, description: 'The vertices of this batch: kind, key, the required parent roles (keyEdges) the kind declares, values and the immutable evidence each value stands on.' },
      edges: { type: 'array', items: { type: 'object' }, description: 'The edges of this batch: kind, both ends, and their evidence.' },
      removals: { type: 'array', items: { type: 'object' }, description: 'The vertices this unit\'s input no longer holds, by kind and key.' },
      edgeRemovals: { type: 'array', items: { type: 'object' }, description: 'The edges this unit\'s input no longer holds, by kind and ends.' },
      problems: { type: 'array', items: { type: 'object' }, description: 'The places the unit could not read: repository, path, line, column and what was wrong.' },
      end: { type: 'object', description: 'The final marker of the unit: {"state":"complete"}, {"state":"partial","cause":"..."} or {"state":"inapplicable","searched":"...","evidence":[...]}. State it once, in the last call.' },
    },
  },
};

/** The one client-visible refusal, as the model reads it: a tool's own failure, never a protocol error. */
function refused(message: string, code = 'refused'): UnitToolAnswer {
  return { answer: { error: { code, message: `${WHERE}: ${message}` } }, isError: true };
}

const factLists = { vertices: PluginVertexResult, edges: PluginEdgeResult, removals: PluginRemoval, edgeRemovals: PluginEdgeResult };
type FactList = keyof typeof factLists;
type FactEntry<Name extends FactList> = Static<(typeof factLists)[Name]>;
type RejectedEntry = LeftOutEntry & { readonly identity?: string };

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

/** The words the left-out entries are named in, as the answer and the run's record carry them. */
function leftOutText(dropped: readonly LeftOutEntry[]): string {
  return `${String(dropped.length)} ${dropped.length === 1 ? 'entry was' : 'entries were'} left out: ${dropped.map((one) => `${one.where}: ${one.reason}`).join('; ')}`;
}

/**
 * What the tool answers one call with: the receipt the batch stands under, every entry it left out, and what stands
 * over from this call — the retractions a final marker has not yet completed, and the retractions a partial end drops.
 */
function ack(receipt: string | null, written: number, duplicate: boolean, dropped: readonly LeftOutEntry[], end: UnitEnd | undefined, holding: { readonly retractions?: number; readonly droppedRetractions?: number } = {}): UnitToolAnswer {
  return {
    answer: {
      receipt,
      committed: written,
      duplicate,
      ...(dropped.length === 0 ? {} : { dropped: dropped.map((one) => `${one.where}: ${one.reason}`) }),
      ...(holding.retractions === undefined || holding.retractions === 0 ? {} : { retractionsHeld: holding.retractions }),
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
export function createAgentSubmission(host: AgentSubmissionHost): { submit(input: unknown): Promise<UnitToolAnswer>; read(): AgentSubmissionView } {
  const vertices: VertexResult[] = [];
  const edges: EdgeResult[] = [];
  const removals: PluginRemoval[] = [];
  // A retraction is sound only under a complete answer (0039 item 24: a partial unit never deletes what it did not
  // see), so a batch holds its retractions until the final marker, and a partial end drops them, named in the answer.
  const heldRemovals: PluginRemoval[] = [];
  const heldEdgeRemovals: EdgeResult[] = [];
  const problems: UnitProblem[] = [];
  let dropped: RejectedEntry[] = [];
  type AcceptedEntry = { readonly where: string; readonly entry: FactEntry<FactList> };
  const firstAt = new Map<string, AcceptedEntry>();
  const statedBatches = new Map<string, { receipt: string | null; written: number; leftOut: readonly LeftOutEntry[] }>();
  // Cache only text that exists. A missing target can still be supplied later in this turn.
  const evidenceContents = new Map<string, { lines: number; digest?: string }>();
  let end: UnitEnd | undefined;
  let previous = Promise.resolve();

  const evidenceReason = async (evidence: PluginEvidence | undefined): Promise<string | undefined> => {
    const descriptor = host.evidenceContracts.find((kind) => kind.name === evidence?.target.kind && kind.evidence?.immutable === true)?.evidence;
    const missing = 'it names no declared immutable graph content and line range as its evidence';
    if (evidence?.lineStart === undefined || evidence.lineEnd === undefined || descriptor?.contentField === undefined) return missing;
    const { target, lineEnd } = evidence;
    const entity = canonicalEntity(target);
    const cacheKey = JSON.stringify([entity, descriptor.contentField]);
    let cached = evidenceContents.get(cacheKey);
    if (cached === undefined) {
      let content: unknown;
      try {
        content = await host.readValue(target.kind, target.key, descriptor.contentField, target.keyEdges);
      } catch {
        return `its evidence target ${target.kind} ${entity} is not in the graph`;
      }
      if (typeof content !== 'string') return missing;
      cached = { lines: content.split('\n').length, ...(descriptor.digestField === undefined ? {} : { digest: createHash('sha256').update(content).digest('hex') }) };
      evidenceContents.set(cacheKey, cached);
    }
    if (descriptor.digestField !== undefined && target.key[descriptor.digestField] !== cached.digest) return 'its immutable evidence digest does not match the graph content';
    if (lineEnd > cached.lines) return 'its evidence line range is outside the graph file';
    return undefined;
  };

  /** The entries of one list this submission can take, the rest named by their place and reason. */
  const take = async <Name extends FactList>(name: Name, list: readonly unknown[], leftOut: RejectedEntry[], pending: Map<string, AcceptedEntry>): Promise<FactEntry<Name>[]> => {
    const kept: FactEntry<Name>[] = [];
    const retracts = name === 'removals' || name === 'edgeRemovals';
    const resultList = name === 'edgeRemovals' ? 'edges' : name;
    for (const [index, entry] of list.entries()) {
      const where = `${name}[${String(index)}]`;
      const identity = identityOf(name, entry);
      if (!Value.Check(factLists[name], entry) || identity === undefined) {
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
        leftOut.push({ where, identity, reason });
        continue;
      }
      const earlier = firstAt.get(identity);
      const first = pending.get(identity) ?? earlier;
      if (first !== undefined) {
        if (retracts || (earlier !== undefined && canonicalJson(earlier.entry) === canonicalJson(entry))) continue;
        leftOut.push({ where, reason: `it is a duplicate of ${first.where}: the same ${name === 'vertices' ? 'kind and key' : 'ends and discriminator'}` });
        continue;
      }
      pending.set(identity, { where, entry });
      kept.push(entry as FactEntry<Name>);
    }
    return kept;
  };

  const accept = async (input: unknown): Promise<UnitToolAnswer> => {
    if (host.isToolAuthorityRevoked?.() === true) return refused('this unit\'s authority was revoked, so it takes no new work', 'revoked');
    if (end !== undefined) return refused(`the unit already ended with ${JSON.stringify(end.state)}: a final marker is stated once, and no batch follows it`);
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return refused('the arguments are one object naming vertices, edges, removals, edgeRemovals, problems and end');
    // A collection that is no list is a malformed call, never an empty complete one: it names nothing, so it states
    // nothing, and the agent is told which field it wrote wrong.
    for (const name of ['vertices', 'edges', 'removals', 'edgeRemovals', 'problems'] as const) {
      const value = (input as Record<string, unknown>)[name];
      if (value !== undefined && !Array.isArray(value)) return refused(`the submission's ${JSON.stringify(name)} is no list`);
    }
    if (!Value.Check(SubmissionInput, input)) {
      const first = [...Value.Errors(SubmissionInput, input)][0];
      return refused(`the arguments are not one submission: ${first === undefined ? 'they name a field this tool does not take' : first.message}`);
    }
    const bytes = Buffer.byteLength(canonicalJson(input), 'utf8');
    if (bytes > SUBMISSION_MESSAGE_BYTES) return refused(`this call weighs ${String(bytes)} bytes, past the ${String(SUBMISSION_MESSAGE_BYTES)} byte message the unit's server reads: send the facts in another batch, and nothing is split or queued for you`);
    const held = input as { vertices?: readonly unknown[]; edges?: readonly unknown[]; removals?: readonly unknown[]; edgeRemovals?: readonly unknown[]; problems?: readonly unknown[]; end?: unknown };
    const leftOut: RejectedEntry[] = [];
    // A batch stated before, word for word, answers the receipt it stands under: no second write, no second progress,
    // and no second naming of its entries. A call that states the final marker is never short-circuited by this.
    const payloadKey = held.end === undefined
      ? canonicalJsonDigest({ vertices: held.vertices ?? [], edges: held.edges ?? [], removals: held.removals ?? [], edgeRemovals: held.edgeRemovals ?? [], problems: held.problems ?? [] })
      : undefined;
    const holding = () => ({ retractions: heldRemovals.length + heldEdgeRemovals.length });
    if (payloadKey !== undefined) {
      const standing = statedBatches.get(payloadKey);
      if (standing !== undefined) return ack(standing.receipt, standing.written, true, standing.leftOut, end, holding());
    }

    const pending = new Map<string, AcceptedEntry>();
    const keptVertices = await take('vertices', held.vertices ?? [], leftOut, pending);
    const keptEdges = await take('edges', held.edges ?? [], leftOut, pending);
    const keptRemovals = await take('removals', held.removals ?? [], leftOut, pending);
    const keptEdgeRemovals = await take('edgeRemovals', held.edgeRemovals ?? [], leftOut, pending);
    const keptProblems: UnitProblem[] = [];
    for (const [index, entry] of (held.problems ?? []).entries()) {
      if (!Value.Check(PluginUnitProblem, entry)) { leftOut.push({ where: `problems[${String(index)}]`, reason: 'it is no problem of the protocol: a path, a line and the words of what was wrong' }); continue; }
      keptProblems.push(entry as UnitProblem);
    }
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
    // The facts of this call, committed whole and acknowledged only once the graph holds them. A refusal is the
    // writer's own words, and it leaves this submission as it was: nothing is remembered of a batch that never stood.
    let receipt: string | null = null;
    let written = 0;
    let duplicate = false;
    if (facts > 0) {
      let result: Awaited<ReturnType<AgentSubmissionHost['commit']>>;
      try {
        result = await host.commit({ ...(keptVertices.length === 0 ? {} : { vertices: keptVertices }), ...(keptEdges.length === 0 ? {} : { edges: keptEdges }) });
      } catch (error) {
        if (error instanceof SubmissionRefused) return refused(error.message, 'not-committed');
        const refusal = writerRefusalOf(error);
        if (refusal !== undefined) return refused(refusal.message, 'not-committed');
        throw error;
      }
      receipt = result.receipt;
      written = result.written;
      duplicate = result.duplicate;
      if (!result.duplicate) host.onFactBatchCommitted?.();
      for (const vertex of keptVertices) vertices.push(vertex);
      for (const edge of keptEdges) edges.push(edge);
    }
    for (const [identity, entry] of pending) firstAt.set(identity, entry);
    problems.push(...keptProblems);
    dropped.push(...leftOut);
    if (pending.size > 0) dropped = dropped.filter(({ identity }) => identity === undefined || !pending.has(identity));
    heldRemovals.push(...keptRemovals);
    heldEdgeRemovals.push(...keptEdgeRemovals);
    if (payloadKey !== undefined && (facts + keptProblems.length + keptRemovals.length + keptEdgeRemovals.length > 0 || leftOut.length === 0)) {
      statedBatches.set(payloadKey, { receipt, written, leftOut });
    }
    if (marker === undefined) return ack(receipt, written, duplicate, leftOut, end, holding());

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
      return ack(receipt, written, duplicate, leftOut, end, { droppedRetractions: heldCount });
    }
    if (heldCount === 0) {
      end = marker;
      return ack(receipt, written, duplicate, leftOut, end);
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
    return ack(retraction.receipt, retraction.written, retraction.duplicate, leftOut, end);
  };

  // Tool requests can overlap. Each observes the receipts and final marker of the calls before it.
  const submit = (input: unknown): Promise<UnitToolAnswer> => {
    const current = previous.then(() => accept(input));
    previous = current.then(() => undefined, () => undefined);
    return current;
  };

  const read = (): AgentSubmissionView => ({
    vertices: [...vertices], edges: [...edges], removals: [...removals], problems: [...problems], end,
    dropped: dropped.map(({ where, reason }) => ({ where, reason })),
  });

  return { submit, read };
}
