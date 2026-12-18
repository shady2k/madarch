import { Type, type Static } from 'typebox';

/** A key's values: an entity is named by its kind and these, never by a node id the host hands out. */
export const PluginKeyValues = Type.Record(Type.String({ minLength: 1 }), Type.Union([Type.String(), Type.Number(), Type.Boolean()]));

/** A vertex address has scalar keys and separately declared parent-edge roles. */
export const PluginEntityRef = Type.Cyclic({
  Entity: Type.Object({ kind: Type.String({ minLength: 1 }), key: PluginKeyValues, keyEdges: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Type.Ref('Entity'))) }, { additionalProperties: false }),
}, 'Entity');
export const PluginKeyEdges = Type.Record(Type.String({ minLength: 1 }), PluginEntityRef);
/** Where a value came from: a repository, a commit or content digest, a path and the lines it was read at. */
export const PluginEvidence = Type.Object(
  {
    target: PluginEntityRef,
    source: Type.Optional(PluginEntityRef),
    commit: Type.Optional(Type.String({ minLength: 1, description: 'The commit the value was read at.' })),
    digest: Type.Optional(Type.String({ minLength: 1, description: 'The content digest the value was read at.' })),
    path: Type.Optional(Type.String({ minLength: 1, description: 'The path inside that repository, when the value has one.' })),
    lineStart: Type.Optional(Type.Integer({ minimum: 1, description: 'The first line the value was read at, counted from 1.' })),
    lineEnd: Type.Optional(Type.Integer({ minimum: 1, description: 'The last line the value was read at, counted from 1.' })),
  },
  { additionalProperties: false, description: 'What one value stands on: where it was read, and at which lines.' },
);

/** The values of one edge kind that carries them. */
const PluginEdgeAttributes = Type.Record(Type.String({ minLength: 1 }), Type.Unknown());

/** One vertex a unit produced. */
export const PluginVertexResult = Type.Object(
  {
    kind: Type.String({ minLength: 1, description: 'The vertex kind, one the plugin\'s contract declares.' }),
    key: PluginKeyValues,
    keyEdges: Type.Optional(PluginKeyEdges),
    values: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Type.Unknown(), { description: 'The field values this producer states, by field name: every value is an opinion.' })),
    evidence: Type.Optional(PluginEvidence),
  },
  { additionalProperties: false, description: 'One vertex a unit produced: its kind, its key and the field values of one opinion with its evidence.' },
);

/** One edge a unit produced. */
export const PluginEdgeResult = Type.Object(
  {
    kind: Type.String({ minLength: 1, description: 'The edge kind, one the plugin\'s contract declares.' }),
    from: PluginEntityRef,
    to: PluginEntityRef,
    discriminator: Type.Optional(Type.String({ description: 'What tells repeats between the same ends apart; an empty string where the kind does not repeat.' })),
    values: Type.Optional(PluginEdgeAttributes),
    evidence: Type.Optional(PluginEvidence),
  },
  { additionalProperties: false, description: 'One edge a unit produced: its kind, its ends by kind and key, and the values of one opinion with what they stand on.' },
);

/**
 * One subject of a reconciliation read, as the graph names it: a vertex by its kind and key, an edge by its kind and
 * ends, never by a node id the host hands out (0035, item 3). A retraction is a statement about such a subject, so the
 * subject a reconcile batch names is the same shape whether the fact stands or was withdrawn.
 */
const PluginSubject = Type.Union(
  [
    Type.Object({ sort: Type.Literal('vertex'), kind: Type.String({ minLength: 1 }), key: PluginKeyValues, keyEdges: Type.Optional(PluginKeyEdges) }, { additionalProperties: false, description: 'A vertex subject by its kind and natural key.' }),
    Type.Object({ sort: Type.Literal('edge'), kind: Type.String({ minLength: 1 }), from: PluginEntityRef, to: PluginEntityRef, discriminator: Type.Optional(Type.String({ description: 'What tells repeats between the same ends apart; an empty string where the kind does not repeat.' })) }, { additionalProperties: false, description: 'An edge subject by its kind and ends.' }),
  ],
  { description: 'One subject of a graph read: a vertex by kind and key, or an edge by kind and ends.' },
);

/**
 * The last recorded sequence of this source's stream for one subject (0039 item 24, clarification of 2026-11-18): what
 * a read used to decide a mutation supplies as a precondition, and what the writer compares against under its lock. It
 * covers a retracted subject too: that statement is in the stream, and its sequence is what a later assertion of the
 * same subject is planned from.
 */
export const PluginSubjectRevision = Type.Object(
  {
    subject: PluginSubject,
    recordedSequence: Type.String({ minLength: 1, pattern: '^[0-9]+$', description: 'The last recorded sequence of this source\'s stream for the subject, in decimal.' }),
  },
  { additionalProperties: false, description: 'One subject and the last recorded sequence of this source\'s stream for it.' },
);

/**
 * What a reconciliation read covered (0039 item 24): the subjects a missing position speaks for. The unit kind is
 * covered inside `keys` — every key of the kind when the read names no keys, and no key at all when a path bounds the
 * read, because such a read cannot enumerate the keys it looked at. An own-kind support the read resolved, and every
 * edge of the named kinds, carry their position in `revisions` instead. A subject outside the coverage is one the read
 * did not look at, so a batch makes no claim about it.
 */
export const PluginReconciliationCoverage = Type.Object(
  {
    vertices: Type.Optional(Type.Object({
      kind: Type.String({ minLength: 1, description: 'The unit kind the read answered.' }),
      keys: Type.Optional(Type.Array(PluginKeyValues, { description: 'The partition keys the read was limited to; absent, every key of the kind; an empty list, no key at all.' })),
    }, { additionalProperties: false, description: 'The unit kind the read answered and the keys it was limited to.' })),
    edges: Type.Array(Type.String({ minLength: 1 }), { description: 'The edge kinds whose positions the answer holds.' }),
  },
  { additionalProperties: false, description: 'The subjects one reconciliation read covered: a position absent from the answer for a subject inside this coverage means this source never asserted it, and for one outside it means the read did not cover it.' },
);

/** One thing the unit's input no longer holds: the plugin's earlier output that the host may remove. */
export const PluginRemoval = Type.Object(
  {
    kind: Type.String({ minLength: 1 }),
    key: PluginKeyValues,
    keyEdges: Type.Optional(PluginKeyEdges),
    evidence: Type.Optional(PluginEvidence),
  },
  { additionalProperties: false, description: 'An entity the plugin produced before that the unit\'s input no longer holds.' },
);

/** The unit the host hands a plugin: what to read, named by kind and key. */
export const PluginUnitRequest = Type.Object(
  {
    unitId: Type.String({ minLength: 1 }),
    kind: Type.String({ minLength: 1, description: 'The kind of the vertex the unit is about.' }),
    key: PluginKeyValues,
    keyEdges: Type.Optional(PluginKeyEdges),
    inputs: Type.Optional(Type.Unknown({ description: 'What the host hands with the unit, a shape the plugin\'s contract names.' })),
  },
  { additionalProperties: false, description: 'One unit of work: the entity by kind and key, and what the host hands with it.' },
);

/**
 * One precondition of an atomic fact operation: the subject the batch touches, and the sequence the read that decided it
 * saw (0039 item 24). An absent sequence states that this source never asserted the subject, and the writer refuses the
 * batch if it has by the time the operation commits.
 */
export const PluginPrecondition = Type.Object(
  {
    subject: PluginSubject,
    recordedSequence: Type.Optional(Type.String({ minLength: 1, pattern: '^[0-9]+$', description: 'The last recorded sequence of this source\'s stream for the subject the operation was decided from; absent, the source has never asserted the subject.' })),
  },
  { additionalProperties: false, description: 'The subject an operation touches and the sequence its read saw.' },
);

/** The body of one checked fact operation: what it creates, what it retracts, and nothing about its terms. */
export const PluginFactsOperation = Type.Object({
  vertices: Type.Optional(Type.Array(PluginVertexResult)),
  edges: Type.Optional(Type.Array(PluginEdgeResult)),
  removals: Type.Optional(Type.Array(PluginRemoval)),
  edgeRemovals: Type.Optional(Type.Array(PluginEdgeResult)),
}, { additionalProperties: false });

/**
 * One atomic group of a FINAL reconciliation: a connected dependency group the SDK would otherwise flatten into the
 * batch, its terms, and the key that names it inside the receipt. The writer applies or defers a whole group; it never
 * splits one.
 */
export const PluginFactsGroup = Type.Object({
  key: Type.String({ minLength: 1, description: 'The canonical digest of this group\'s body with its preconditions: the name the receipt records the group\'s answer under.' }),
  operation: PluginFactsOperation,
  preconditions: Type.Optional(Type.Array(PluginPrecondition)),
}, { additionalProperties: false, description: 'One atomic group of a final reconciliation: its body, its terms and the key that names it.' });

export type PluginSubjectRevision = Static<typeof PluginSubjectRevision>;
export type PluginReconciliationCoverage = Static<typeof PluginReconciliationCoverage>;
export type PluginPrecondition = Static<typeof PluginPrecondition>;
export type PluginFactsOperation = Static<typeof PluginFactsOperation>;
export type PluginFactsGroup = Static<typeof PluginFactsGroup>;
export type PluginUnitRequest = Static<typeof PluginUnitRequest>;
export type PluginVertexResult = Static<typeof PluginVertexResult>;
export type PluginEdgeResult = Static<typeof PluginEdgeResult>;
export type PluginRemoval = Static<typeof PluginRemoval>;
export type PluginEvidence = Static<typeof PluginEvidence>;
export interface PluginEntityRef { readonly kind: string; readonly key: PluginKeyValues; readonly keyEdges?: Readonly<Record<string, PluginEntityRef>>; }
export type PluginKeyValues = { readonly [field: string]: string | number | boolean };

/** What one blob read answers: the lines' text, the whole blob's counts, and whether it is text at all. */
export const PluginReadResult = Type.Object(
  {
    text: Type.String({ description: 'The lines asked for, joined with their own line breaks; empty when the blob is no text.' }),
    lines: Type.Integer({ minimum: 0, description: 'Every line of the blob.' }),
    bytes: Type.Integer({ minimum: 0, description: "The blob's size in bytes." }),
    binary: Type.Boolean({ description: 'True when the blob is no UTF-8 text: it has no text, and a page says so.' }),
  },
  { additionalProperties: false, description: "One blob read's answer." },
);
export type PluginReadResult = Static<typeof PluginReadResult>;
