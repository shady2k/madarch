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
import { canonicalJson } from '../model/canonical.js';
import { canonicalEntity, validateUnitResult } from '../plugin/results.js';
import { PluginEdgeResult, PluginRemoval, PluginUnitEnd, PluginUnitProblem, PluginVertexResult } from '../plugin/protocol.js';
import type { PluginContractDeclaration, PluginEdgeResult as EdgeResult, PluginEntityRef, PluginEvidence, PluginFactsOperation, PluginUnitProblem as UnitProblem, PluginVertexResult as VertexResult } from '../plugin/protocol.js';
import type { VertexContract } from '../graph/contract.js';
import type { McpToolDefinition, UnitToolAnswer } from '../mcp/types.js';

/** Where this module's own failures stand: its source path, never the path of the file the engine was bundled into. */
const WHERE = 'src/fill/agent-submit.ts';

/**
 * The bytes one `submit_result` call may carry: the plugin protocol's own message bound (`maxMessageBytes` in
 * `src/plugin/host-limits.ts`, `PLUGIN_MESSAGE_BYTES` in `src/plugin-sdk.ts`), never a smaller number of its own. An
 * agent with more facts than this sends another batch; nothing here queues one behind another.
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
      vertices: { type: 'array', items: { type: 'object' }, description: 'The vertices of this batch: kind, key, values and the immutable evidence each value stands on.' },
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

/** Why one entry's evidence is not one of the graph's immutable contents, or undefined when it is. */
async function evidenceReason(host: AgentSubmissionHost, evidence: PluginEvidence | undefined): Promise<string | undefined> {
  const declaration = evidence === undefined ? undefined : host.evidenceContracts.find((kind) => kind.name === evidence.target.kind && kind.evidence?.immutable === true);
  const descriptor = declaration?.evidence;
  if (evidence === undefined || descriptor === undefined || descriptor.contentField === undefined) return 'it names no declared immutable graph content and line range as its evidence';
  let content: unknown;
  try {
    content = await host.readValue(evidence.target.kind, evidence.target.key, descriptor.contentField, evidence.target.keyEdges);
  } catch {
    return `its evidence target ${evidence.target.kind} ${canonicalEntity(evidence.target)} is not in the graph`;
  }
  if (typeof content !== 'string') return 'it names no declared immutable graph content and line range as its evidence';
  if (evidence.lineStart === undefined || evidence.lineEnd === undefined) return 'it names no declared immutable graph content and line range as its evidence';
  if (descriptor.digestField !== undefined && evidence.target.key[descriptor.digestField] !== createHash('sha256').update(content).digest('hex')) return 'its immutable evidence digest does not match the graph content';
  const start = evidence.lineStart;
  const end = evidence.lineEnd;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > content.split('\n').length) return 'its evidence line range is outside the graph file';
  return undefined;
}

/** The identity two entries of one answer share, so a repeated entity is stated once (the store refuses a repeat). */
function identityOf(name: 'vertices' | 'edges', entry: unknown): string {
  if (name === 'vertices') return `v:${canonicalEntity(entry as PluginEntityRef)}`;
  const held = entry as EdgeResult;
  return `e:${held.kind}:${canonicalEntity(held.from)}:${canonicalEntity(held.to)}:${held.discriminator ?? ''}`;
}

/** The words the left-out entries are named in, as the answer and the run's record carry them. */
function leftOutText(dropped: readonly LeftOutEntry[]): string {
  return `${String(dropped.length)} ${dropped.length === 1 ? 'entry' : 'entries'} could not be taken and were left out: ${dropped.map((one) => `${one.where}: ${one.reason}`).join('; ')}`;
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
  const dropped: LeftOutEntry[] = [];
  const firstAt = new Map<string, string>();
  /** The receipts of the batches this submission stated, by their canonical payload: an identical batch answers its own. */
  const statedBatches = new Map<string, { readonly receipt: string; readonly written: number }>();
  let end: UnitEnd | undefined;
  let stated = 0;

  /** The entries of one list this submission can take, the rest named by their place and reason. */
  const take = async (name: 'vertices' | 'edges', list: readonly unknown[], leftOut: LeftOutEntry[], pending: Map<string, string>): Promise<unknown[]> => {
    const kept: unknown[] = [];
    for (const [index, entry] of list.entries()) {
      const where = `${name}[${String(index)}]`;
      if (!Value.Check(name === 'vertices' ? PluginVertexResult : PluginEdgeResult, entry)) {
        leftOut.push({ where, reason: `it is no ${name === 'vertices' ? 'vertex' : 'edge'} of the protocol` });
        continue;
      }
      const single = { unitId: host.unitId, vertices: (name === 'vertices' ? [entry] : []) as VertexResult[], edges: (name === 'edges' ? [entry] : []) as EdgeResult[], end: { state: 'complete' as const } };
      const checked = validateUnitResult(host.outputs, single);
      if (!checked.ok) {
        const prefix = `${name}[0]`;
        const head = checked.refusal.message.startsWith(prefix) ? checked.refusal.message.slice(prefix.length) : checked.refusal.message;
        leftOut.push({ where, reason: head.startsWith('.') ? head.slice(1) : head });
        continue;
      }
      const reason = await evidenceReason(host, (entry as { evidence?: PluginEvidence }).evidence);
      if (reason !== undefined) {
        leftOut.push({ where, reason });
        continue;
      }
      const identity = identityOf(name, entry);
      const first = pending.get(identity) ?? firstAt.get(identity);
      if (first !== undefined) {
        leftOut.push({ where, reason: `it is a duplicate of ${first}: the same ${name === 'vertices' ? 'kind and key' : 'ends and discriminator'}` });
        continue;
      }
      pending.set(identity, where);
      kept.push(entry);
    }
    return kept;
  };

  const submit = async (input: unknown): Promise<UnitToolAnswer> => {
    if (host.isToolAuthorityRevoked?.() === true) return refused('this unit\'s authority was revoked, so it takes no new work', 'revoked');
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
    const leftOut: LeftOutEntry[] = [];
    // A batch stated before, word for word, answers the receipt it stands under: no second write, no second progress,
    // and no second naming of its entries. A call that states the final marker is never short-circuited by this.
    const payloadKey = held.end === undefined && (held.vertices !== undefined || held.edges !== undefined || held.removals !== undefined || held.edgeRemovals !== undefined)
      ? canonicalJson({ vertices: held.vertices ?? [], edges: held.edges ?? [], removals: held.removals ?? [], edgeRemovals: held.edgeRemovals ?? [] })
      : undefined;
    if (payloadKey !== undefined) {
      const standing = statedBatches.get(payloadKey);
      if (standing !== undefined) return ack(standing.receipt, standing.written, true, [], end);
    }
    // A final marker is stated once and closes the unit: a batch after it would state facts of an answer that already
    // ended, so none is taken.
    if (end !== undefined) return refused(`the unit already ended with ${JSON.stringify(end.state)}: a final marker is stated once, and no batch follows it`);

    const pending = new Map<string, string>();
    const keptVertices = await take('vertices', held.vertices ?? [], leftOut, pending);
    const keptEdges = await take('edges', held.edges ?? [], leftOut, pending);
    const keptRemovals: PluginRemoval[] = [];
    for (const [index, entry] of (held.removals ?? []).entries()) {
      if (!Value.Check(PluginRemoval, entry)) { leftOut.push({ where: `removals[${String(index)}]`, reason: 'it is no removal of the protocol' }); continue; }
      keptRemovals.push(entry as PluginRemoval);
    }
    const keptEdgeRemovals: EdgeResult[] = [];
    for (const [index, entry] of (held.edgeRemovals ?? []).entries()) {
      if (!Value.Check(PluginEdgeResult, entry)) { leftOut.push({ where: `edgeRemovals[${String(index)}]`, reason: 'it is no edge of the protocol' }); continue; }
      keptEdgeRemovals.push(entry as EdgeResult);
    }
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
      if (marker.state === 'inapplicable' && stated + facts > 0) return refused('inapplicable requires a complete search with no instances');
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
        result = await host.commit({ ...(keptVertices.length === 0 ? {} : { vertices: keptVertices as VertexResult[] }), ...(keptEdges.length === 0 ? {} : { edges: keptEdges as EdgeResult[] }) });
      } catch (error) {
        if (error instanceof SubmissionRefused) return refused(error.message, 'not-committed');
        throw error;
      }
      for (const [identity, where] of pending) firstAt.set(identity, where);
      receipt = result.receipt;
      written = result.written;
      duplicate = result.duplicate;
      if (!result.duplicate) {
        host.onFactBatchCommitted?.();
        if (payloadKey !== undefined) statedBatches.set(payloadKey, { receipt: result.receipt, written: result.written });
      }
      for (const vertex of keptVertices as VertexResult[]) vertices.push(vertex);
      for (const edge of keptEdges as EdgeResult[]) edges.push(edge);
      stated += facts;
    }
    problems.push(...keptProblems);
    dropped.push(...leftOut);
    heldRemovals.push(...keptRemovals);
    heldEdgeRemovals.push(...keptEdgeRemovals);
    if (marker === undefined) return ack(receipt, written, duplicate, leftOut, end, { retractions: heldRemovals.length + heldEdgeRemovals.length });

    // The final marker settles the retractions this submission holds: a complete answer commits them under their own
    // receipt, and a partial one drops them, so an interrupted unit never deletes what it did not see (0039 item 24).
    const heldCount = heldRemovals.length + heldEdgeRemovals.length;
    if (marker.state === 'complete' && dropped.length > 0) marker = { state: 'partial', cause: 'Some entries could not be taken' };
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
      throw error;
    }
    if (!retraction.duplicate) host.onFactBatchCommitted?.();
    for (const removal of heldRemovals) removals.push(removal);
    heldRemovals.length = 0;
    heldEdgeRemovals.length = 0;
    end = marker;
    return ack(retraction.receipt, retraction.written, retraction.duplicate, leftOut, end);
  };

  const read = (): AgentSubmissionView => {
    const held = [...dropped];
    let composed: UnitEnd | undefined = end;
    if (end !== undefined && held.length > 0) {
      const text = leftOutText(held);
      composed = end.state === 'partial' ? { state: 'partial', cause: `${end.cause}; ${text}` } : { state: 'partial', cause: text };
    }
    return { vertices: [...vertices], edges: [...edges], removals: [...removals], problems: [...problems], end: composed, dropped: held };
  };

  return { submit, read };
}
