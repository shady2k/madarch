/**
 * The host/plugin protocol (decision 0035, item 7): JSON-RPC 2.0 in newline
 * delimited JSON over the plugin's standard input and output. This module is
 * the source of the lifecycle message shapes; `schema/plugin-protocol.schema.json`
 * is rendered from it and the operation registry and test/plugin-protocol.test.ts
 * refuses a file that went stale.
 *
 * A plugin introduces itself with its contract (the kinds, key fields and
 * attributes it produces), its version, the rights it needs and its limits.
 * The host hands it units. The plugin submits facts through the operation
 * registry, then reports completion. Progress, heartbeats and errors travel
 * the same channel.
 *
 * Version 2 (2026-11-10) removed the `claim: authoritative | claimed` marker: a
 * declared field is a field, and a result states its value like any other opinion.
 *
 * Nothing in a message names a madarch kind: the catalogue is the product's
 * data, so every kind here is a string the plugin declared.
 */
import { Type, type Static } from 'typebox';
import { PluginKeyValues, PluginEvidence, PluginUnitRequest } from './data-schemas.js';
export { PluginKeyValues, PluginEntityRef, PluginEvidence, PluginVertexResult, PluginEdgeResult, PluginSubjectRevision, PluginReconciliationCoverage, PluginRemoval, PluginUnitRequest, PluginPrecondition, PluginFactsOperation, PluginFactsGroup, PluginReadResult } from './data-schemas.js';

/** The protocol's version: the introduction names it, and a host refuses any other. */
export const PROTOCOL_VERSION = 'madarch.plugins/4';

/** The version of the documents themselves (the schema's `$id` carries it too). */
export const PROTOCOL_CONTRACT = 3;

/** The JSON schema's one address, whatever host renders it. */
export const PROTOCOL_SCHEMA_ID = `https://github.com/shady2k/madarch/schema/v${String(PROTOCOL_CONTRACT)}/plugin-protocol.schema.json`;

/** A JSON-RPC id: the host numbers its requests, and a plugin may answer with a string of its own. */
const RpcId = Type.Union([Type.String({ minLength: 1 }), Type.Integer()]);

const PluginKeyEdgeDeclaration = Type.Object({ role: Type.String({ minLength: 1 }), edge: Type.String({ minLength: 1 }), direction: Type.Union([Type.Literal('from'), Type.Literal('to')]), onDelete: Type.Union([Type.Literal('restrict'), Type.Literal('cascade')]) }, { additionalProperties: false });
const PluginCardinality = Type.Union([Type.Literal('one'), Type.Literal('optional'), Type.Literal('many'), Type.Literal('some')]);
const PluginEdgeWords = Type.Object({ out: Type.String({ minLength: 1 }), in: Type.String({ minLength: 1 }) }, { additionalProperties: false });

/** One place a unit could not read, named so a person can open it: a file, the line and the parser's or reader's words. */
export const PluginUnitProblem = Type.Object(
  {
    repository: Type.Optional(Type.String({ minLength: 1, description: 'The repository the file belongs to, when the product spans several.' })),
    path: Type.String({ minLength: 1, description: 'The repository-relative path of the file the problem stands in.' }),
    line: Type.Integer({ minimum: 1, description: 'The line the problem opens at, 1-based.' }),
    column: Type.Optional(Type.Integer({ minimum: 1, description: 'The column the problem opens at, 1-based, when the reader has one.' })),
    message: Type.String({ minLength: 1, description: 'What could not be read, in words a person can act on.' }),
  },
  { additionalProperties: false, description: 'One place a unit could not read: the file, its line and the cause. The unit states the rest it read.' },
);

/** The catalogue task carried through Plugin SDK agent.run in the first prompt. */
export interface CatalogueAgentTask {
  readonly kind: string;
  readonly what: string;
  readonly guidance?: string;
  readonly key: readonly string[];
  readonly fields: readonly { readonly name: string; readonly meaning: string }[];
  readonly keyEdges: readonly { readonly role: string; readonly edge: string; readonly side: 'from' | 'to'; readonly parentKinds?: readonly string[] }[];
  readonly relations: readonly { readonly kind: string; readonly from: string | readonly string[]; readonly to: string | readonly string[] }[];
  readonly requiredRelations?: readonly {
    readonly kind: string;
    readonly side: 'from' | 'to';
    readonly targetKinds: readonly string[];
    readonly discriminatorRequired: boolean;
  }[];
}

/** How a unit ended: complete, or partial with the cause. */
export const PluginUnitEnd = Type.Union(
  [
    Type.Object({ state: Type.Literal('complete') }, { additionalProperties: false, description: 'The unit read everything its input holds.' }),
    Type.Object({ state: Type.Literal('inapplicable'), searched: Type.String({minLength:1}), evidence: Type.Array(PluginEvidence, {minItems:1}) }, {additionalProperties:false}),
    Type.Object({ state: Type.Literal('partial'), cause: Type.String({ minLength: 1 }) }, { additionalProperties: false, description: 'The unit stopped short; the cause says why, and the host publishes no removals for it.' }),
  ],
  { description: 'How a unit ended: complete, partial with the cause, or inapplicable with the searched scope and evidence.' },
);

/**
 * One atomic group a final reconciliation left to a later pass: the receipt it was recorded in and the group's own key
 * inside that receipt. The reference names an operation the writer recorded as `deferred`, never a body: the body and its
 * terms stay in the receipt the producer wrote, so a later pass replays what the writer holds.
 */
export const PluginDeferredReference = Type.Object(
  {
    operationKey: Type.String({ minLength: 1, description: 'The key of the facts.apply receipt the group was recorded in.' }),
    groupKey: Type.String({ minLength: 1, description: 'The group\'s key inside that receipt.' }),
  },
  { additionalProperties: false, description: 'One atomic group an earlier pass of this attempt recorded deferred.' },
);

/** The answer to one unit: what the plugin found, and how far it got. */
export const PluginUnitResult = Type.Object(
  {
    unitId: Type.String({ minLength: 1 }),
    problems: Type.Optional(Type.Array(PluginUnitProblem)),
    end: PluginUnitEnd,
    deferred: Type.Optional(Type.Array(PluginDeferredReference, { description: 'The groups the last successful reconcile pass left deferred: references only, and never counted as retired facts.' })),
  },
  { additionalProperties: false, description: 'One unit completion: its problems, its terminal status, and what the final reconciliation left to a later pass. Facts are admitted only through facts.apply.' },
);

/**
 * One field of a declared kind (decision 0035, item 18): its type, what it
 * means, an example and whether the plugin cannot run without it. The manifest
 * binds a kind's field to one of these (`<plugin>@<major>.<field>`), and the
 * table is built from the pair, so the declaration is the contract half the
 * manifest check holds the product to.
 */
export const PluginFieldDeclaration = Type.Object(
  {
    schema: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    name: Type.String({ minLength: 1 }),
    type: Type.Union(
      [Type.Literal('text'), Type.Literal('integer'), Type.Literal('bigint'), Type.Literal('boolean'), Type.Literal('timestamp'), Type.Literal('json')],
      { description: 'The PostgreSQL type the field is stored as: the manifest binds a field whose type must be this one.' },
    ),
    meaning: Type.String({ minLength: 1, description: 'What the field is, in plain words, for the person binding it in the manifest.' }),
    example: Type.Unknown({ description: 'One value the field holds, as an example.' }),
    required: Type.Boolean({ description: 'Whether the plugin cannot run without it: a kind\'s natural key and every field its reading needs.' }),
    evidence: Type.Optional(Type.Boolean({ description: 'Whether an opinion of this field must carry evidence (madarch-stm0.7.1): the host\'s unevidenced read reports an opinion of this field that states none, and a field that declares nothing is not reported.' })),
  },
  { additionalProperties: false, description: 'One field of a declared kind: its type, its meaning, an example, whether it is required and whether its opinions must carry evidence. Every value a producer states of it is an opinion.' },
);

/** One vertex kind the plugin declares it produces. */
export const PluginVertexKindDeclaration = Type.Object(
  {
    evidence: Type.Optional(Type.Union([
      Type.Object({ immutable: Type.Literal(true), digestField: Type.Optional(Type.String({ minLength: 1 })) }, { additionalProperties: false }),
      Type.Object({ immutable: Type.Literal(true), digestField: Type.String({ minLength: 1 }), contentField: Type.String({ minLength: 1 }), digestAlgorithm: Type.Literal('sha256') }, { additionalProperties: false }),
    ])),
    kind: Type.String({ minLength: 1 }),
    // A kind with no natural key stands by a random identity: its declaration names no key field, and a result names an empty key.
    key: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: 'The key fields, in the contract\'s order; none for a kind with no natural key.' })),
    keyEdges: Type.Optional(Type.Array(PluginKeyEdgeDeclaration)),
    fields: Type.Optional(Type.Array(PluginFieldDeclaration, { description: 'The fields it writes beside the key.' })),
  },
  { additionalProperties: false, description: 'One vertex kind the plugin produces: its name, its key fields and its fields.' },
);

/** One edge kind the plugin declares it produces. */
export const PluginEdgeKindDeclaration = Type.Object(
  {
    kind: Type.String({ minLength: 1 }),
    cardinality: Type.Object({ from: PluginCardinality, to: PluginCardinality }, { additionalProperties: false }),
    labels: Type.Object({ en: PluginEdgeWords, ru: PluginEdgeWords }, { additionalProperties: false }),
    from: Type.Union([Type.String({ minLength: 1 }), Type.Array(Type.String({ minLength: 1 }), { minItems: 1, uniqueItems: true })], { description: 'The allowed vertex kinds its ends start at.' }),
    to: Type.Union([Type.String({ minLength: 1 }), Type.Array(Type.String({ minLength: 1 }), { minItems: 1, uniqueItems: true })], { description: 'The allowed vertex kinds its ends go to.' }),
    fields: Type.Optional(Type.Array(PluginFieldDeclaration)),
  },
  { additionalProperties: false, description: 'One edge kind the plugin produces: its name, the kinds of its ends and its fields.' },
);

/** Everything a plugin declares it produces. */
export const PluginContractDeclaration = Type.Object(
  {
    vertices: Type.Array(PluginVertexKindDeclaration, { description: 'The vertex kinds it produces; a kind it does not declare is refused in a result.' }),
    edges: Type.Array(PluginEdgeKindDeclaration),
  },
  { additionalProperties: false, description: 'The outputs a plugin declares: every kind, field and edge kind a result may name.' },
);

/** One graph read a plugin may declare: its name. */
export const PluginGraphRead = Type.Union(
  [Type.Literal('ownFacts'), Type.Literal('files'), Type.Literal('value'), Type.Literal('removedEnds'), Type.Literal('unevidenced')],
  { description: 'One graph read the host answers: files and value are the unit reads, removedEnds the writer\'s consistency records, and unevidenced the opinions whose field requires evidence.' },
);

/**
 * The rights a plugin asks for (decision 0035, item 9): the network profile, whether it reads the graph through the
 * host's queries, and whether it may see the repository snapshot at all. A right it does not declare is one the host
 * grants it nothing for: only the files producer — the reader of the source filesystem and git — declares the
 * repository, and the glossary reads the file vertices and their content from the graph, never a folder.
 *
 * `graphReads` names the queries the graph right covers; absent, a plugin that declares `graph: true` reads `files`
 * and `value`, the two reads a unit plugin has always had. A read it does not name is refused by name, so the
 * consistency reads the writer keeps are a capability a plugin has to declare.
 */
export const PluginRights = Type.Object(
  {
    network: Type.Union([Type.Literal('none')], { description: 'The network profile. "none" is the only one this build runs: the network namespace is unshared and socket creation refused.' }),
    graph: Type.Optional(Type.Boolean({ description: 'Whether the plugin reads the graph through the host\'s read-only queries (`graph.files`, `graph.value`, and the reads `graphReads` names); absent, it may not.' })),
    graphReads: Type.Optional(Type.Array(PluginGraphRead, { description: 'The graph reads the right covers: files, value, removedEnds and unevidenced; absent, files and value.' })),
    filesystem: Type.Optional(Type.Boolean({ description: 'Whether the plugin sees the repository snapshot read-only at /repo; absent, it sees no repository at all.' })),
  },
  { additionalProperties: false, description: 'The rights a plugin declares it needs: its network profile, graph reads and the repository snapshot.' },
);

/**
 * The graph reads a contract's rights grant: the names it declared, or `files` and `value` for a plugin that declared
 * `graph: true` without naming reads. A plugin that declared no graph right grants none.
 */
export function graphReadsOf(rights: PluginRights | undefined): readonly PluginGraphRead[] {
  if (rights?.graph !== true) return [];
  return rights.graphReads === undefined ? ['files', 'value'] : [...new Set(rights.graphReads)];
}

/**
 * The contract a plugin keeps in its own folder (`contract.json`), the same
 * outputs its introduction sends (decision 0035, items 3, 17 and 18): the
 * manifest check reads this file without running the plugin, so a binding to a
 * field the plugin does not declare, a type that differs or a required field the
 * manifest leaves out is refused before a fill starts. The introduction and this
 * file are one declaration, and a test holds them equal.
 */
export const PluginContractFile = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: '^[a-z][a-z0-9-]*$', description: 'The plugin\'s id, the same one the manifest declares.' }),
    version: Type.String({ minLength: 1, description: 'The plugin\'s semantic version, the one the lock records.' }),
    outputs: PluginContractDeclaration,
    rights: Type.Optional(PluginRights),
    reads: Type.Optional(Type.Union([Type.Literal('unit'), Type.Literal('whole-graph')], { description: 'What the plugin reads: one unit at a time ("unit", the default), or the whole graph once after every other plugin turn ("whole-graph"). The introduction repeats it.' })),
  },
  { additionalProperties: false, description: 'A plugin folder\'s contract: its id, its version, the outputs its introduction declares and what it reads.' },
);

/** What the plugin declares about its own work. */
export const PluginLimits = Type.Object(
  {
    maxParallelUnits: Type.Optional(Type.Integer({ minimum: 1, maximum: 64, description: 'How many units it takes at once; absent, one.' })),
    maxOutputBytes: Type.Optional(Type.Integer({ minimum: 1, description: 'The most one unit\'s answer may weigh; absent, the host\'s own bound.' })),
  },
  { additionalProperties: false, description: 'What a plugin declares about its work: how many units at once, and how much one unit may answer.' },
);

/** The plugin's introduction: who it is, what it speaks, what it produces and what it needs. */
export const PluginIntroduce = Type.Object(
  {
    protocol: Type.Literal(PROTOCOL_VERSION, { description: 'The protocol version this plugin speaks.' }),
    name: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    rights: PluginRights,
    limits: Type.Optional(PluginLimits),
    outputs: PluginContractDeclaration,
    planOutput: Type.Optional(Type.Boolean()),
    read: Type.Optional(Type.Boolean({ description: 'The plugin answers the host\'s blob reads: a page\'s text and the agent\'s file reads, by (repository, blob id) (decision 0037).' })),
    reads: Type.Optional(Type.Union([Type.Literal('unit'), Type.Literal('whole-graph')], { description: 'What the plugin reads: one unit at a time ("unit", the default), or the whole graph once after every other plugin turn ("whole-graph"). A whole-graph plugin is planned once, last, and planned again when anything it read moved.' })),
  },
  { additionalProperties: false, description: 'The plugin\'s introduction: its contract, version, rights, limits and what it reads.' },
);

/**
 * One read of a repository's bytes, asked of the plugin by the host (decision 0037, madarch-u3vw.16): a file's text is
 * always read by (repository, blob id) from git's object store through the git plugin, never from a working copy. The
 * plugin answers the lines asked for, so a page can virtualise a large file.
 */
export const PluginReadRequest = Type.Object(
  {
    repository: Type.String({ minLength: 1, description: 'The repository root as the plugin sees it: the sandbox binds it read-only, and the host names that path.' }),
    blob: Type.String({ minLength: 1, description: 'The git blob id of the content, as the graph holds it.' }),
    from: Type.Optional(Type.Integer({ minimum: 1, description: 'The first line asked for, 1-based; absent, the first line.' })),
    to: Type.Optional(Type.Integer({ minimum: 1, description: 'The last line asked for, inclusive; absent, the last line of the blob.' })),
  },
  { additionalProperties: false, description: 'One blob read: a repository, a blob id and the lines asked for.' },
);
export type PluginReadRequest = Static<typeof PluginReadRequest>;

/** One heartbeat: the plugin is alive, with no unit named or with the unit that is running. */
export const PluginHeartbeat = Type.Object(
  { unitId: Type.Optional(Type.String({ minLength: 1 })) },
  { additionalProperties: false, description: 'A sign of life while a unit runs.' },
);

/** One progress report from a unit. */
export const PluginProgress = Type.Object(
  {
    unitId: Type.String({ minLength: 1 }),
    done: Type.Optional(Type.Number({ minimum: 0 })),
    total: Type.Optional(Type.Number({ minimum: 0 })),
    note: Type.Optional(Type.String()),
  },
  { additionalProperties: false, description: 'Where a unit stands, in counts of what it reads, with a note a person may read.' },
);

/** One error a plugin reports, with its cause. */
export const PluginErrorReport = Type.Object(
  {
    code: Type.String({ minLength: 1 }),
    message: Type.String({ minLength: 1 }),
    unitId: Type.Optional(Type.String({ minLength: 1 })),
    file: Type.Optional(Type.String({ minLength: 1 })),
    line: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false, description: 'An error inside the plugin: its cause, where it happened, and the unit it belongs to.' },
);

/** The reason a JSON-RPC call failed. */
export const PluginRpcError = Type.Object(
  {
    code: Type.Integer(),
    message: Type.String({ minLength: 1 }),
    data: Type.Optional(Type.Object({ cause: Type.Optional(Type.String({ minLength: 1 })), unitId: Type.Optional(Type.String({ minLength: 1 })) }, { additionalProperties: false })),
  },
  { additionalProperties: false },
);

/** One request either side makes, with its own params: the shapes above, one message each. */
const IntroduceRequest = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal('introduce'), params: PluginIntroduce }, { additionalProperties: false, description: 'The plugin introduces itself: protocol, name, version, rights, limits and outputs.' });
const UnitRequestMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal('unit'), params: Type.Object({ unit: PluginUnitRequest }, { additionalProperties: false }) }, { additionalProperties: false, description: 'The host hands the plugin one unit.' });
const ReadRequestMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal('read'), params: PluginReadRequest }, { additionalProperties: false });
/** Bounds on canonical JSON [discriminator, from, to], in code point order. Line ranges pad decimal discriminators. */
export const PluginEdgeRange = Type.Object({
  start: Type.Optional(Type.String({ minLength: 1 })),
  end: Type.Optional(Type.String({ minLength: 1 })),
  lineOrder: Type.Optional(Type.Literal(true)),
}, { additionalProperties: false });
export type PluginEdgeRange = Static<typeof PluginEdgeRange>;
export const PluginOutputPlan = Type.Object({
  partitions: Type.Array(Type.Object({
    keys: Type.Array(PluginKeyValues, { minItems: 1 }),
    data: Type.Optional(Type.Unknown()),
    edgeRange: Type.Optional(PluginEdgeRange),
  }, { additionalProperties: false })),
  /** Ask the planner to check each leaf before any facts from that leaf are written. */
  refine: Type.Optional(Type.Literal(true)),
  next: Type.Optional(Type.String({ minLength: 1 })),
}, { additionalProperties: false });
const PlanOutputMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal('planOutput'), params: Type.Object({ unit: PluginUnitRequest, cursor: Type.Optional(Type.String({ minLength: 1 })) }, { additionalProperties: false }) }, { additionalProperties: false });
const ControlRequest = (method: 'pause' | 'resume' | 'stop') => Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal(method), params: Type.Optional(Type.Unknown()) }, { additionalProperties: false, description: `The host asks the plugin to ${method}.` });
export const PluginAgentRunRequest = Type.Object({ unitId: Type.String({ minLength: 1 }), task: Type.Optional(Type.Unknown()) }, { additionalProperties: false });
const AgentRunMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, method: Type.Literal('agent.run'), params: PluginAgentRunRequest }, { additionalProperties: false });
/** One notification either side sends, with its own params. */
const HeartbeatMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), method: Type.Literal('heartbeat'), params: Type.Optional(PluginHeartbeat) }, { additionalProperties: false, description: 'The plugin is alive while a unit runs.' });
const ProgressMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), method: Type.Literal('progress'), params: PluginProgress }, { additionalProperties: false, description: 'Where one unit stands.' });
const ErrorMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), method: Type.Literal('error'), params: PluginErrorReport }, { additionalProperties: false, description: 'An error inside the plugin, with its cause.' });
const CancelMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), method: Type.Literal('cancel') }, { additionalProperties: false, description: 'The host cancels the plugin: the whole tree is killed.' });

/** The answer to a request that succeeded. */
const SuccessMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: RpcId, result: Type.Unknown({ description: 'The result of a request; for a unit, a PluginUnitResult.' }) }, { additionalProperties: false, description: 'A request\'s answer, succeeded.' });

/** The answer to a request that failed. */
const FailureMessage = Type.Object({ jsonrpc: Type.Literal('2.0'), id: Type.Union([RpcId, Type.Null()]), error: PluginRpcError }, { additionalProperties: false, description: 'A request\'s answer, failed, with the cause in the error\'s data.' });

/** Every message of the protocol, as the published schema states them. */
export const PluginProtocolMessage = Type.Union(
  [
    IntroduceRequest,
    UnitRequestMessage,
    ReadRequestMessage,
    PlanOutputMessage,
    AgentRunMessage,
    ControlRequest('pause'),
    ControlRequest('resume'),
    ControlRequest('stop'),
    HeartbeatMessage,
    ProgressMessage,
    ErrorMessage,
    CancelMessage,
    SuccessMessage,
    FailureMessage,
  ],
  {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: PROTOCOL_SCHEMA_ID,
    title: 'Madarch extraction plugin protocol',
    description:
      'One message of the host/plugin protocol, contract version 3: JSON-RPC 2.0 over newline delimited JSON on the plugin\'s standard input and output. The plugin introduces itself (introduce), the host hands it units (unit), and the plugin answers with a PluginUnitResult, progress, heartbeats and errors. Every kind and field a message names is declared in the introduction\'s outputs. The host asks pause, resume and stop, and sends cancel; a pause suspends the heartbeat deadline, a stop asks for the unit to finish and the plugin to exit, and a cancel kills the whole tree.',
  },
);

export type PluginDeferredReference = Static<typeof PluginDeferredReference>;
export type PluginIntroduce = Static<typeof PluginIntroduce>;
export type PluginUnitProblem = Static<typeof PluginUnitProblem>;
export type PluginUnitResult = Static<typeof PluginUnitResult>;
export type PluginOutputPlan = Static<typeof PluginOutputPlan>;
export type PluginUnitEnd = Static<typeof PluginUnitEnd>;
export type PluginContractDeclaration = Static<typeof PluginContractDeclaration>;
export type PluginVertexKindDeclaration = Static<typeof PluginVertexKindDeclaration>;
export type PluginEdgeKindDeclaration = Static<typeof PluginEdgeKindDeclaration>;
export type PluginFieldDeclaration = Static<typeof PluginFieldDeclaration>;
export type PluginContractFile = Static<typeof PluginContractFile>;
export type PluginGraphRead = Static<typeof PluginGraphRead>;
export type PluginHeartbeat = Static<typeof PluginHeartbeat>;
export type PluginProgress = Static<typeof PluginProgress>;
export type PluginErrorReport = Static<typeof PluginErrorReport>;
export type PluginLimits = Static<typeof PluginLimits>;
export type PluginRights = Static<typeof PluginRights>;
