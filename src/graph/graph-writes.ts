import { withSpan } from '../obs/trace.js';
import {Value} from 'typebox/value';
import {GraphEvidenceEntrySchema} from './evidence-schema.js';
import {validateEvidenceLocator} from './evidence-locator.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
/**
 * The agent's graph writes (owner's rule, 2026-11-13): nothing writes the graph but plugins and authored writes, an agent
 * write's source is the agent that made it, and every write names its source and its evidence. This module turns the
 * write tools' arguments into the one writer's drafts: it checks every field and type against the kind's contract,
 * refuses an unknown field by name, and requires typed evidence — a file line, a conversation with its verbatim words,
 * or an outside address. The drafts go through `publishGraphDrafts`, the one writer, inside one write transaction;
 * nothing else writes.
 */
import { generatedTableName, hasExactKey, type FieldContract, type GraphContract, type VertexContract } from './contract.js';
import type { EdgeDraft, EvidenceDraft, EvidenceEntry, EntityRefDraft, KeyValueDraft, VertexDraft, VertexRemovalDraft, EdgeRemovalDraft } from './contract.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { withManifestContract } from './manifest-contract.js';
import { readPublishedManifest } from './manifest-publication.js';
import { semanticBinding } from '../knowledge/semantic-bindings.js';
import { resolveEntityRef, publishGraphDrafts, fieldScansMentions, type GraphDrafts } from './write.js';
import { readKindAssertions, readKindsAssertions } from './records.js';
import { newUid } from './uid.js';
import { scanMentionHints, type MentionCandidate, type MentionHint } from './mentions.js';
import type { OuterTransaction } from '../history-types.js';
import { fits, GraphRefusal } from './validation.js';
import { catalogueRequests, parseRequest } from './door-contract.js';

/** A refused write: the tool answers its message, naming the field when one is at fault. */
export class WriteRefusal extends GraphRefusal {
  constructor(message: string, readonly field?: string, readonly status = 400) { super(field === undefined ? '' : `/${field.replaceAll('~', '~0').replaceAll('/', '~1')}`, message, null); }
}

/** Display metadata and transport request identity. Authority is a separate host-issued binding. */
export interface WriteSource {
  readonly producer: string;
  readonly version: string;
  /** Display metadata only; this structure cannot authenticate a principal. */
  readonly principal?: { readonly kind: string; readonly identity: string };
  /** Authenticated transport request identity; never read from mutation arguments. */
  readonly operationId?: string;
}

/**
 * The contract the product's graph is written with: the manifest's kinds and plugins, plus the manifest's own tables,
 * plus every edge kind the manifest declares with its own attributes — an edge a plugin does not fill is still a
 * declared relation the agent may state.
 */
export function writeContractOf(manifest: KindsManifest): GraphContract {
  const base = withManifestContract(graphContractOf(manifest));
  const edges = [...base.edge];
  for (const edge of manifest.edges?.values() ?? []) {
    if (edges.some((one) => one.name === edge.name)) continue;
    edges.push({
      name: edge.name,
      table: generatedTableName(edge.name, 'edge'),
      from: edge.from,
      to: edge.to,
      repeats: edge.repeats,
      cardinality: edge.cardinality,
      ...(edge.behaviour === undefined ? {} : { behaviour: edge.behaviour }),
      labels: edge.labels,
      ...(edge.discriminator === undefined ? {} : { discriminator: edge.discriminator }),
      fields: edge.fields.map((field) => ({ name: field.name, type: field.type, ...(field.nullable === true ? { nullable: true } : {}) })),
      capability: edge.capability ?? 'manifest',
    });
  }
  return { ...base, edge: edges };
}

/** A graph reference is explicit; the writer resolves and validates its target. */
function entityRefOf(input: unknown, where: string): EntityRefDraft {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new WriteRefusal(`${where}: expected {kind, key, keyEdges?, uid?}`, where);
  const held = input as Record<string, unknown>;
  for (const field of Object.keys(held)) if (!['kind', 'key', 'keyEdges', 'uid'].includes(field)) throw new WriteRefusal(`${where}.${field}: undeclared entity reference field`, where);
  if (typeof held.kind !== 'string' || held.kind === '') throw new WriteRefusal(`${where}.kind: expected a declared kind`, where);
  if (held.key === null || typeof held.key !== 'object' || Array.isArray(held.key)) throw new WriteRefusal(`${where}.key: expected scalar key fields`, where);
  const key = held.key as Record<string, unknown>;
  for (const [name, value] of Object.entries(key)) if (!['string', 'number', 'boolean'].includes(typeof value)) throw new WriteRefusal(`${where}.key.${name}: expected a scalar key value`, where);
  const keyEdges = keyEdgesOf(held.keyEdges, `${where}.keyEdges`);
  if (held.uid !== undefined && typeof held.uid !== 'string') throw new WriteRefusal(`${where}.uid: expected a uid`, where);
  return { kind: held.kind, key: key as Record<string, KeyValueDraft>, ...(held.uid === undefined ? {} : { uid: held.uid as string }), ...(keyEdges === undefined ? {} : { keyEdges }) };
}

function keyEdgesOf(input: unknown, where = 'keyEdges'): Readonly<Record<string, EntityRefDraft>> | undefined {
  if (input === undefined) return undefined;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new WriteRefusal(`${where}: expected a role-to-reference map`, where);
  return Object.fromEntries(Object.entries(input).map(([role, value]) => [role, entityRefOf(value, `${where}.${role}`)]));
}

/** Evidence names real graph vertices; source names and free-form identity blobs are refused. */
export function evidenceOf(input: unknown): EvidenceEntry[] {
  if (!Array.isArray(input) || input.length === 0) throw new WriteRefusal('evidence: at least one graph target is required', 'evidence');
  return input.map((raw, at) => {
    const where = `evidence[${at}]`;
    if(!Value.Check(GraphEvidenceEntrySchema,raw)){
      const failure=[...Value.Errors(GraphEvidenceEntrySchema,raw)][0];
      throw new WriteRefusal(`${where}${failure?.instancePath??''}: ${failure?.message??'expected graph evidence'}`,where);
    }
    const entry=raw as EvidenceEntry;
    if(entry.locator!==undefined)try{validateEvidenceLocator(entry.locator);}catch(error){throw new WriteRefusal(`${where}.locator: ${error instanceof Error?error.message:String(error)}`,where);}
    return entry;
  });
}

/** The word a field's type goes by in a refusal. */
function typeName(field: FieldContract): string {
  return field.type;
}

/** The vertex a kind's write is checked against, or the refusal that the graph holds no table for it. */
export function vertexOfKind(contract: GraphContract, kind: string): VertexContract {
  const vertex = contract.vertex.find((one) => one.name === kind);
  if (vertex === undefined) throw new WriteRefusal(`kind ${JSON.stringify(kind)}: the graph holds no table for it, because its declaration names no field producer`, 'kind');
  return vertex;
}

/** The key values one write names, checked against the kind's key declaration. */
export function keyOfKind(vertex: VertexContract, key: unknown): Record<string, KeyValueDraft> {
  if (key === null || typeof key !== 'object' || Array.isArray(key)) throw new WriteRefusal(`kind ${JSON.stringify(vertex.name)}: key is an object of the key fields (${vertex.key.join(', ') || 'none: the kind has no natural key'})`, 'key');
  const held = key as Record<string, unknown>;
  for (const name of vertex.key) {
    if (!(name in held)) throw new WriteRefusal(`kind ${JSON.stringify(vertex.name)}: key names every key field, and ${JSON.stringify(name)} is missing`, 'key');
    const field = vertex.fields.find((one) => one.name === name)!;
    if (!fits(field, held[name])) throw new WriteRefusal(`key.${name} is ${typeName(field)}, got ${JSON.stringify(held[name])}`, name);
  }
  for (const name of Object.keys(held)) if (!vertex.key.includes(name)) throw new WriteRefusal(`key.${name}: the kind ${JSON.stringify(vertex.name)} is keyed by ${vertex.key.join(', ') || 'nothing'}`, name);
  return held as Record<string, KeyValueDraft>;
}

/** The values one write states, checked field by field: an unknown field is refused naming it. */
export function valuesOfKind(vertex: VertexContract, values: unknown, keyed = false): Record<string, unknown> {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) throw new WriteRefusal(`kind ${JSON.stringify(vertex.name)}: values is an object of field names and values`, 'values');
  const held = values as Record<string, unknown>;
  // A keyed entity is stated by its key alone: the product's page names itself, and one write with no opinion of its
  // other fields says only that it exists. A keyless entity with no value would say nothing at all.
  if (Object.keys(held).length === 0 && !keyed) throw new WriteRefusal(`kind ${JSON.stringify(vertex.name)}: values states at least one field`, 'values');
  for (const [name, value] of Object.entries(held)) {
    if (vertex.key.includes(name)) throw new WriteRefusal(`field ${JSON.stringify(name)} of the kind ${JSON.stringify(vertex.name)} is part of its key: an identity is not an opinion`, name);
    const field = vertex.fields.find((one) => one.name === name);
    if (field === undefined) throw new WriteRefusal(`field ${JSON.stringify(name)} is not a field of the kind ${JSON.stringify(vertex.name)}: its fields are ${vertex.fields.filter((one) => !vertex.key.includes(one.name)).map((one) => one.name).join(', ')}`, name);
    if (value === null) {
      if (field.nullable !== true) throw new WriteRefusal(`field ${JSON.stringify(name)} is ${typeName(field)} and not nullable`, name);
      continue;
    }
    if (!fits(field, value)) throw new WriteRefusal(`field ${JSON.stringify(name)} is ${typeName(field)}, got ${JSON.stringify(value)}`, name);
  }
  return held;
}

/** The draft one put_entity call writes: the agent's opinion of the given fields. */
export function entityDraft(contract: GraphContract, input: { kind: string; key: Record<string, unknown>; keyEdges?: unknown; values: unknown; uid?: string }, source: WriteSource, evidence: EvidenceDraft[]): { draft: VertexDraft; vertex: VertexContract } {
  const vertex = vertexOfKind(contract, input.kind);
  const byUid = input.uid !== undefined && Object.keys(input.key).length === 0 && vertex.key.length > 0;
  const key = byUid ? {} : keyOfKind(vertex, input.key);
  const values = valuesOfKind(vertex, input.values, byUid || Object.keys(key).length > 0);
  return {
    vertex,
    draft: {
      kind: input.kind,
      key,
      ...(input.keyEdges === undefined ? {} : { keyEdges: keyEdgesOf(input.keyEdges) }),
      ...(input.uid === undefined ? {} : { uid: input.uid }),
      values,
      selectedFields: Object.keys(values),
      evidence,
      producer: source.producer,
      producerVersion: source.version,
    },
  };
}

/** The draft one put_edge call writes: the agent's opinion of an edge and its attributes. */
export function edgeDraft(contract: GraphContract, input: { kind: string; from: EntityRefDraft; to: EntityRefDraft; discriminator?: string; values?: unknown }, source: WriteSource, evidence: EvidenceDraft[]): EdgeDraft {
  const edge = contract.edge.find((one) => one.name === input.kind);
  if (edge === undefined) throw new WriteRefusal(`edge kind ${JSON.stringify(input.kind)}: the graph holds no table for it`, 'kind');
  // An end is one of the kinds the edge kind declares, or `any`.
  if (!edge.from.includes('any') && !edge.from.includes(input.from.kind)) throw new WriteRefusal(`the from of the edge ${JSON.stringify(input.kind)} is one of the kinds ${edge.from.join(', ')}, got ${JSON.stringify(input.from.kind)}`, 'from');
  if (!edge.to.includes('any') && !edge.to.includes(input.to.kind)) throw new WriteRefusal(`the to of the edge ${JSON.stringify(input.kind)} is one of the kinds ${edge.to.join(', ')}, got ${JSON.stringify(input.to.kind)}`, 'to');
  if (edge.repeats && (input.discriminator === undefined || input.discriminator === '')) throw new WriteRefusal(`edge ${JSON.stringify(input.kind)} repeats between the same ends, so the write names its discriminator`, 'discriminator');
  if (!edge.repeats && input.discriminator !== undefined && input.discriminator !== '') throw new WriteRefusal(`edge ${JSON.stringify(input.kind)} does not repeat between the same ends, so it takes no discriminator`, 'discriminator');
  const values: Record<string, unknown> = {};
  if (input.values !== undefined) {
    if (input.values === null || typeof input.values !== 'object' || Array.isArray(input.values)) throw new WriteRefusal(`edge ${JSON.stringify(input.kind)}: values is an object of attribute names and values`, 'values');
    for (const [name, value] of Object.entries(input.values as Record<string, unknown>)) {
      const field = edge.fields.find((one) => one.name === name);
      if (field === undefined) throw new WriteRefusal(`field ${JSON.stringify(name)} is not an attribute of the edge ${JSON.stringify(input.kind)}: its attributes are ${edge.fields.map((one) => one.name).join(', ') || 'none'}`, name);
      if (value === null) {
        if (field.nullable !== true) throw new WriteRefusal(`field ${JSON.stringify(name)} is ${typeName(field)} and not nullable`, name);
      } else if (!fits(field, value)) throw new WriteRefusal(`field ${JSON.stringify(name)} is ${typeName(field)}, got ${JSON.stringify(value)}`, name);
      values[name] = value;
    }
  }
  return {
    kind: input.kind,
    from: input.from,
    to: input.to,
    ...(edge.repeats && input.discriminator !== undefined ? { discriminator: input.discriminator } : {}),
    ...(Object.keys(values).length === 0 ? {} : { values }),
    evidence,
    producer: source.producer,
    producerVersion: source.version,
  };
}

/** The removal one retract writes: only this agent's own open opinions of the entity, or of the named fields. */
export function entityRetraction(vertex: VertexContract, key: Record<string, unknown>, fields: readonly string[] | undefined, source: WriteSource, uid?: string, keyEdges?: Readonly<Record<string, EntityRefDraft>>): VertexRemovalDraft {
  if (fields !== undefined) {
    if (fields.length === 0) throw new WriteRefusal('fields names at least one field to retract, or is left out to retract every field', 'fields');
    for (const name of fields) {
      if (vertex.key.includes(name)) throw new WriteRefusal(`field ${JSON.stringify(name)} is part of the key: an identity is not an opinion`, name);
      if (!vertex.fields.some((one) => one.name === name)) throw new WriteRefusal(`field ${JSON.stringify(name)} is not a field of the kind ${JSON.stringify(vertex.name)}`, name);
    }
  }
  return {
    kind: vertex.name,
    ...(keyEdges === undefined ? {} : { keyEdges }),
    key: key as Record<string, KeyValueDraft>,
    ...(uid === undefined ? {} : { uid }),
    ...(fields === undefined ? {} : { selectedFields: fields }),
    producer: source.producer,
  };
}

/** The removal of one edge this agent stated. */
export function edgeRetraction(contract: GraphContract, input: { kind: string; from: EntityRefDraft; to: EntityRefDraft; discriminator?: string }, source: WriteSource): EdgeRemovalDraft {
  const edge = contract.edge.find((one) => one.name === input.kind);
  if (edge === undefined) throw new WriteRefusal(`edge kind ${JSON.stringify(input.kind)}: the graph holds no table for it`, 'kind');
  return {
    kind: input.kind,
    from: input.from,
    to: input.to,
    ...(input.discriminator === undefined ? {} : { discriminator: input.discriminator }),
    producer: source.producer,
  };
}


/** One agent write's answer. */
export interface WriteAnswer {
  readonly kind: string;
  readonly key?: Record<string, unknown>;
  readonly uid?: string;
  readonly written?: number;
  readonly hints?: readonly MentionHint[];
  readonly imported?: { readonly identity: { readonly migration: string; readonly path: string; readonly legacyId: string }; readonly words: string };
  readonly retracted?: boolean;
}

/**
 * The published manifest one write is checked against, read inside the write's own transaction — once for that
 * transaction, whatever number of writes it publishes (ALX-3434): the catalogue a transaction writes under cannot
 * change under it, and reading it per write was one kind read per write.
 */
const catalogues = new WeakMap<OuterTransaction, Promise<KindsManifest>>();

async function manifestOf(tx: OuterTransaction): Promise<KindsManifest> {
  const held = catalogues.get(tx);
  if (held !== undefined) return await held;
  const reading = (async () => {
    const manifest = await readPublishedManifest(tx);
    if (manifest === undefined) throw new WriteRefusal('the graph holds no published manifest: open the product once so its catalogue is published');
    return manifest;
  })();
  catalogues.set(tx, reading);
  try { return await reading; } catch (error) { if (catalogues.get(tx) === reading) catalogues.delete(tx); throw error; }
}

/** The values of the fields a write reads as authored prose: the rest are immutable bytes and the engine's words. */
function authoredOnly(contract: GraphContract, kindName: string, values: unknown): unknown {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return values;
  const kind = contract.vertex.find(candidate => candidate.name === kindName) ?? contract.edge.find(candidate => candidate.name === kindName);
  return Object.fromEntries(Object.entries(values as Record<string, unknown>).filter(([field]) => fieldScansMentions(kind, field)));
}

/** One kind whose declared naming fields the mention dictionary is built from. */
interface NamingKind {
  readonly kindName: string;
  readonly labelField: string;
  readonly synonyms: string | undefined;
  readonly domain: string | undefined;
  /** The fields a write of this kind states when it changes what the dictionary answers. */
  readonly namingFields: readonly string[];
}

/**
 * The kinds a dictionary is built from: the manifest's declared page-title field, never a guessed field name, and only
 * where the kind's contract holds that field as text.
 */
function namingKinds(manifest: KindsManifest, contract: GraphContract): NamingKind[] {
  const vertices = new Map(contract.vertex.map(vertex => [vertex.name, vertex]));
  const naming: NamingKind[] = [];
  for (const kind of manifest.kinds.values()) {
    const vertex = vertices.get(kind.name);
    const labelField = kind.naming === undefined ? kind.title : kind.naming.label;
    if (vertex === undefined || !vertex.fields.some(field => field.name === labelField && field.type === 'text')) continue;
    naming.push({
      kindName: kind.name, labelField, synonyms: kind.naming?.synonyms, domain: kind.naming?.domain,
      namingFields: [...new Set([labelField, kind.naming?.synonyms, kind.naming?.domain].filter((field): field is string => field !== undefined))],
    });
  }
  return naming;
}

/** What one entity is called, as the dictionary suggests it: its label, its domain and its synonyms. */
interface Named {
  readonly kind: string;
  readonly label: string;
  readonly domain: string;
  readonly synonyms: readonly string[];
}

/**
 * One publication unit's dictionary: the names of every entity of every naming kind as one read of the graph answered
 * them at `cutoff`, plus the names the unit's own writes stated after that read.
 */
interface MentionDictionary {
  readonly cutoff: string;
  readonly candidates: Map<string, MentionCandidate[]>;
  readonly named: Map<string, Named>;
  /** The names each entity contributes, so a rename in this unit takes back the words it no longer carries. */
  readonly names: Map<string, readonly string[]>;
}

/**
 * The dictionary is read once per publishing transaction and reused by every write that transaction publishes
 * (ALX-3434): reading each naming kind again on every write grew with the number of writes, and the writes of one
 * publication unit answer from the graph as one moment of that unit.
 *
 * The boundary is the write itself. The read answers for everything written before `cutoff`; a write after it that
 * states a naming field of its kind — a new label, a renamed one, new synonyms — is taken into the unit's copy by
 * `rememberNames`, which replaces the words that entity no longer carries. So a write whose value names a label the
 * same unit wrote a moment earlier is answered, and a label the unit renamed is answered by its new words alone.
 * A write of the transaction that does not go through `writeHints` — a retraction or a plugin's facts — cannot merge
 * into that copy, because it may change what the graph holds for an entity this unit never stated: it drops the copy,
 * and the next write of the unit reads the graph again.
 * Nothing is kept across transactions: the next unit, and every other process, reads its own.
 */
const dictionaries = new WeakMap<OuterTransaction, MentionDictionary>();

function candidateOrder(left: MentionCandidate, right: MentionCandidate): number {
  const leftKey = Array.from(`${left.kind}\0${left.uid}`, char => char.codePointAt(0)!);
  const rightKey = Array.from(`${right.kind}\0${right.uid}`, char => char.codePointAt(0)!);
  for (let index = 0; index < Math.min(leftKey.length, rightKey.length); index++) {
    if (leftKey[index] !== rightKey[index]) return leftKey[index]! - rightKey[index]!;
  }
  return leftKey.length - rightKey.length;
}

/** The words an entity is found by: its label and its synonyms, in the order the catalogue declares them. */
function namesOf(named: Named): string[] {
  return [...new Set([named.label, ...named.synonyms])].filter(name => name.length > 0);
}

/** One entity's candidate, the row every name of it offers. */
function candidateOf(uid: string, named: Named): MentionCandidate {
  return { uid, kind: named.kind, label: named.label, domain: named.domain };
}

/**
 * An entity joins the dictionary under every name it carries, without sorting: the loader appends every entity of the
 * read and sorts each name's list once when the read is done (ALX-3444). Sorting inside the loop costs a name shared by
 * N entities N(N-1)/2 comparisons, which is the whole catalogue for a common synonym.
 */
function indexNames(dictionary: MentionDictionary, uid: string, named: Named): void {
  const names = namesOf(named);
  const candidate = candidateOf(uid, named);
  for (const name of names) {
    const list = dictionary.candidates.get(name) ?? [];
    list.push(candidate);
    dictionary.candidates.set(name, list);
  }
  dictionary.names.set(uid, names);
}

/** The read's lists in code-point order of kind and uid, once, after every entity of the read joined (ALX-3444). */
function orderNames(dictionary: MentionDictionary): void {
  for (const list of dictionary.candidates.values()) list.sort(candidateOrder);
}

/** An entity joins the dictionary under every name it carries, in code-point order of its kind and uid. */
function addNames(dictionary: MentionDictionary, uid: string, named: Named): void {
  const names = namesOf(named);
  const candidate = candidateOf(uid, named);
  for (const name of names) {
    const list = (dictionary.candidates.get(name) ?? []).filter(entry => entry.uid !== uid);
    list.push(candidate);
    list.sort(candidateOrder);
    dictionary.candidates.set(name, list);
  }
  dictionary.names.set(uid, names);
}

/** An entity leaves the dictionary, or keeps only the names it still carries. */
function dropNames(dictionary: MentionDictionary, uid: string, keep: readonly string[]): void {
  const held = new Set(keep);
  for (const name of dictionary.names.get(uid) ?? []) {
    if (held.has(name)) continue;
    const list = (dictionary.candidates.get(name) ?? []).filter(entry => entry.uid !== uid);
    if (list.length === 0) dictionary.candidates.delete(name);
    else dictionary.candidates.set(name, list);
  }
  if (keep.length === 0) dictionary.names.delete(uid);
}

/**
 * A write after the read states what its entity is now called: the fields it names replace the ones the read answered,
 * the fields it leaves out stand, and a field it clears takes its words back. The entity is then in the dictionary
 * under exactly the words the graph would answer after this write, and no words it has given up.
 */
function rememberNames(dictionary: MentionDictionary, naming: NamingKind, uid: string, stated: Record<string, unknown>): void {
  const held = dictionary.named.get(uid);
  // A field the write names is the field's new value, so a nullable field cleared by `null` is cleared: only a field the
  // write leaves out stands as the read answered it.
  const text = (field: string): string | undefined => !(field in stated) ? undefined : typeof stated[field] === 'string' ? stated[field] as string : '';
  const synonyms = (): readonly string[] | undefined => {
    if (naming.synonyms === undefined || !(naming.synonyms in stated)) return undefined;
    const value = stated[naming.synonyms];
    return Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];
  };
  const label = text(naming.labelField);
  const domain = naming.domain === undefined ? undefined : text(naming.domain);
  const words = synonyms();
  const named: Named = {
    kind: naming.kindName,
    label: label ?? held?.label ?? '',
    domain: domain ?? held?.domain ?? '',
    synonyms: words ?? held?.synonyms ?? [],
  };
  const names = namesOf(named);
  // The entity stays in the dictionary with what the graph holds of it, label or no label, so a later write of the same
  // unit that states its label again answers the domain and the synonyms this unit did not repeat. An entity the graph
  // no longer names suggests nobody: an empty label keeps none of its words, synonyms included.
  dictionary.named.set(uid, named);
  if (named.label.length === 0) dropNames(dictionary, uid, []);
  else {
    dropNames(dictionary, uid, names);
    addNames(dictionary, uid, named);
  }
}

/**
 * The dictionary a transaction publishes from: one cutoff, one batched read of every naming kind. A read per kind was
 * one `graph.records.kind` each and grew with every write; the batch answers them all in one request, whatever number
 * of kinds the manifest declares and whatever number of entities the unit writes. `built` is false where the unit has
 * already read its dictionary, so the caller knows this write came after the read.
 */
async function mentionDictionary(tx: OuterTransaction, manifest: KindsManifest, contract: GraphContract): Promise<{ dictionary: MentionDictionary; built: boolean }> {
  const held = dictionaries.get(tx);
  if (held !== undefined) return { dictionary: held, built: false };
  const naming = namingKinds(manifest, contract);
  // The unit's whole read stands under one span, so a fill's trace says what the dictionary cost and how often it was
  // built: once for the unit, never once for a write.
  const dictionary = await withSpan('graph.graph-writes.writeHints', { 'db.system': 'postgres', 'graph.kinds': naming.length }, async () => {
    const cutoff = (await tx.query<{ now: string }>('SELECT clock_timestamp()::text AS now')).rows[0]!.now;
    const records = naming.length === 0 ? [] : await readKindsAssertions(
      tx,
      naming.map(one => ({ sort: 'vertex' as const, kind: one.kindName, fields: one.namingFields })),
      { contract, validAt: cutoff, recordedAt: cutoff },
    );
    const dictionary: MentionDictionary = { cutoff, candidates: new Map(), named: new Map(), names: new Map() };
    for (const [index, one] of naming.entries()) {
      for (const record of records[index] ?? []) {
        const label = record.values[one.labelField];
        const domain = one.domain === undefined ? '' : record.values[one.domain];
        const synonyms = one.synonyms === undefined ? [] : record.values[one.synonyms];
        const named: Named = {
          kind: one.kindName, label: typeof label === 'string' ? label : '', domain: typeof domain === 'string' ? domain : '',
          synonyms: Array.isArray(synonyms) ? synonyms.filter((name): name is string => typeof name === 'string') : [],
        };
        // What the graph holds of the entity stays in the dictionary even when it holds no label, so a write of the unit
        // that states the label later answers the domain and the synonyms the graph holds; an entity without a label
        // suggests nobody, so only a named one joins the words.
        dictionary.named.set(record.uid, named);
        if (named.label.length > 0) indexNames(dictionary, record.uid, named);
      }
    }
    orderNames(dictionary);
    return dictionary;
  });
  dictionaries.set(tx, dictionary);
  return { dictionary, built: true };
}

/**
 * Names come only from the manifest's declared page-title field, never a guessed field name, and only from authored
 * text: an immutable evidence payload and an engine field suggest nothing (madarch-47vw.9). `stated` is what the write
 * says of its entity — its key and its values — so a write that states a naming field is one the dictionary answers
 * after, not before.
 */
async function writeHints(tx: OuterTransaction, manifest: KindsManifest, contract: GraphContract, kindName: string, stated: Record<string, unknown>, written?: string): Promise<MentionHint[]> {
  const naming = namingKinds(manifest, contract).find(one => one.kindName === kindName);
  const { dictionary, built } = await mentionDictionary(tx, manifest, contract);
  // A write that came after the read states what its entity is called now; the read already answered for anything
  // written before it, this write included.
  if (naming !== undefined && written !== undefined && !built) rememberNames(dictionary, naming, written, stated);
  return scanMentionHints(authoredOnly(contract, kindName, stated), '', dictionary.candidates);
}

/** Puts the agent's opinion of an entity's fields, creating the entity when its key names none. */
export async function putEntityAssertion(tx: OuterTransaction, source: WriteSource, input: { readonly kind: string; readonly key?: unknown; readonly keyEdges?: unknown; readonly edges?: readonly { kind: string; from: EntityRefDraft; to: EntityRefDraft; discriminator?: string; values?: unknown }[]; readonly id?: string; readonly values: unknown; readonly evidence: unknown; readonly words?: string }): Promise<WriteAnswer> {
  const evidence = evidenceOf(input.evidence);
    const manifest = await manifestOf(tx);
    if (!manifest.kinds.has(input.kind)) throw new WriteRefusal(`kind ${JSON.stringify(input.kind)}: the published manifest declares no such kind`, 'kind');
    const contract = writeContractOf(manifest);
    parseRequest(catalogueRequests(contract).put_entity, input);
    const vertex = vertexOfKind(contract, input.kind);
    let key: Record<string, unknown>;
    let writeUid: string | undefined;
    if (input.id !== undefined) {
      const rows = await withSpan('graph.graph-writes.putEntityAssertion', { 'db.system': 'postgres' }, async () => await tx.query<{ key: Record<string, unknown> }>(
        `SELECT n.key FROM node n JOIN entity e ON e.id = n.entity_id WHERE n.uid = $1::uuid AND e.name = $2 AND n.context_id = 1 LIMIT 1`,
        [input.id, input.kind],
      ));
      if (rows.rows[0] === undefined) {
        // A uid names one entity of one kind, so a write of another kind that names it is refused: attaching its opinion to
        // that entity would make it a row of a kind it is not. The refusal says which kind the uid belongs to.
        const held = await withSpan('graph.graph-writes.putEntityAssertion', { 'db.system': 'postgres' }, async () => await tx.query<{ kind: string }>(
          `SELECT e.name AS kind FROM node n JOIN entity e ON e.id = n.entity_id WHERE n.uid = $1::uuid LIMIT 1`,
          [input.id],
        ));
        const other = held.rows[0]?.kind;
        if (other !== undefined && other !== input.kind) throw new WriteRefusal(`id ${JSON.stringify(input.id)} belongs to an entity of the kind ${JSON.stringify(other)}, and this write names the kind ${JSON.stringify(input.kind)}: a uid is one entity of one kind`, 'id', 409);
        // A keyless kind's identity is its uid, so a write that names one makes that entity: two writes of one name meet
        // on one row (the insert waits on the uid's unique index) instead of making a second. A keyed kind is named by
        // its key, and an id no entity of it holds is still refused.
        if ((vertex.key.length !== 0 || (vertex.keyEdges?.length ?? 0) !== 0)) throw new WriteRefusal(`id ${JSON.stringify(input.id)}: no entity of the kind ${JSON.stringify(input.kind)} has it`, 'id', 404);
        key = {};
        writeUid = input.id;
      } else {
        key = hasExactKey(vertex.key, rows.rows[0].key) ? rows.rows[0].key : {};
        writeUid = input.id;
      }
    } else if (input.key === undefined && vertex.key.length === 0 && (vertex.keyEdges?.length ?? 0) === 0) {
      // A keyless kind is created by the write and answered by the uid of the opinion it just made.
      key = {};
    } else {
      if (input.key === undefined) throw new WriteRefusal('the entity is named by key or by id', 'key');
      key = keyOfKind(vertex, input.key);
    }
    // A keyless creation names its uid here, so the answer is always the entity this write made or restated.
    if (vertex.key.length === 0 && (vertex.keyEdges?.length ?? 0) === 0 && writeUid === undefined) writeUid = newUid();
    const { draft } = entityDraft(contract, { kind: input.kind, key, keyEdges: input.keyEdges, values: input.values, ...(writeUid === undefined ? {} : { uid: writeUid }) }, source, evidence);
    const written = await publishGraphDrafts(tx, contract, { vertices: [draft], edges: (input.edges ?? []).map(edge => edgeDraft(contract, edge, source, evidence)), removals: [] }, 1, { author: `${source.producer}@${source.version}`, ...(input.words === undefined ? {} : { words: input.words }) });
    const uid = (await resolveEntityRef(tx, contract, draft, 1)).uid;
    return { kind: input.kind, key: draft.key as Record<string, unknown>, ...(uid === undefined ? {} : { uid }), written, hints: await writeHints(tx, manifest, contract, input.kind, { ...draft.key, ...draft.values }, uid) };
}

/** One end of an edge, named by {kind, key} or {kind, id}. */
async function edgeEndOf(tx: OuterTransaction, contract: GraphContract, side: 'from' | 'to', input: unknown): Promise<EntityRefDraft> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new WriteRefusal(`the ${side} of the edge is {kind, key} or {kind, id}`, side);
  const held = input as Record<string, unknown>;
  if (typeof held['kind'] !== 'string' || held['kind'] === '') throw new WriteRefusal(`the ${side} of the edge names its kind`, side);
  const kind = held['kind'];
  const vertex = vertexOfKind(contract, kind);
  if (held['id'] !== undefined) {
    const rows = await withSpan('graph.graph-writes.edgeEndOf', { 'db.system': 'postgres' }, async () => await tx.query<{ key: Record<string, unknown> }>(
      `SELECT n.key FROM node n JOIN entity e ON e.id = n.entity_id WHERE n.uid = $1::uuid AND e.name = $2 AND n.context_id = 1 LIMIT 1`,
      [held['id'], kind],
    ));
    if (rows.rows[0] === undefined) throw new WriteRefusal(`the ${side} id ${JSON.stringify(held['id'])}: no entity of the kind ${JSON.stringify(kind)} has it`, side, 404);
    const key = rows.rows[0].key as Record<string, KeyValueDraft>;
    return { kind, key: hasExactKey(vertex.key, key) ? key : {}, uid: String(held['id']) };
  }
  return { kind, key: keyOfKind(vertex, held['key']), ...(held['keyEdges'] === undefined ? {} : { keyEdges: keyEdgesOf(held['keyEdges']) }) };
}

/** Puts the agent's opinion of an edge and its attributes. */
export async function putEdgeAssertion(tx: OuterTransaction, source: WriteSource, input: { readonly kind: string; readonly from: unknown; readonly to: unknown; readonly discriminator?: string; readonly values?: unknown; readonly evidence: unknown; readonly words?: string }): Promise<WriteAnswer> {
  const evidence = evidenceOf(input.evidence);
    const manifest = await manifestOf(tx);
    const contract = writeContractOf(manifest);
    parseRequest(catalogueRequests(contract).put_edge, input);
    const edge = contract.edge.find((one) => one.name === input.kind);
    if (edge === undefined) throw new WriteRefusal(`edge kind ${JSON.stringify(input.kind)}: the graph holds no table for it`, 'kind');
    const from = await edgeEndOf(tx, contract, 'from', input.from);
    const to = await edgeEndOf(tx, contract, 'to', input.to);
    const draft = edgeDraft(contract, { kind: input.kind, from, to, ...(input.discriminator === undefined ? {} : { discriminator: input.discriminator }), ...(input.values === undefined ? {} : { values: input.values }) }, source, evidence);
    const written = await publishGraphDrafts(tx, contract, { vertices: [], edges: [draft], removals: [] }, 1, { author: `${source.producer}@${source.version}`, ...(input.words === undefined ? {} : { words: input.words }) });
    return { kind: input.kind, written, hints: await writeHints(tx, manifest, contract, input.kind, draft.values ?? {}) };
}

/** Closes only this agent's own open opinions of an entity, of the fields it names, or of an edge. */
export async function retractAssertion(tx: OuterTransaction, source: WriteSource, input: { readonly entity?: unknown; readonly edge?: unknown; readonly evidence: unknown; readonly words?: string }): Promise<WriteAnswer> {
  // Why it is withdrawn is evidence too: a withdrawal names its grounds like every other write.
  const evidence = evidenceOf(input.evidence);
    const manifest = await manifestOf(tx);
    const contract = writeContractOf(manifest);
    parseRequest(catalogueRequests(contract).retract, input);
    if ((input.entity === undefined) === (input.edge === undefined)) throw new WriteRefusal('retract names either an entity or an edge, and one of them', 'entity');
    const author = `${source.producer}@${source.version}`;
    if (input.entity !== undefined) {
      if (input.entity === null || typeof input.entity !== 'object' || Array.isArray(input.entity)) throw new WriteRefusal('retract.entity is {kind, key or id, fields?}', 'entity');
      const held = input.entity as Record<string, unknown>;
      if (typeof held['kind'] !== 'string') throw new WriteRefusal('retract.entity.kind names the kind', 'entity');
      if (!manifest.kinds.has(held['kind'])) throw new WriteRefusal(`kind ${JSON.stringify(held['kind'])}: the published manifest declares no such kind`, 'kind');
      const vertex = vertexOfKind(contract, held['kind']);
      let key: Record<string, unknown>;
      let uid: string | undefined;
      if (held['id'] !== undefined) {
        uid = String(held['id']);
        if (vertex.key.length === 0 && (vertex.keyEdges?.length ?? 0) === 0) key = {};
        else {
          const rows = await withSpan('graph.graph-writes.retractAssertion', { 'db.system': 'postgres' }, async () => await tx.query<{ key: Record<string, unknown> }>(
            `SELECT n.key FROM node n JOIN entity e ON e.id = n.entity_id WHERE n.uid = $1::uuid AND e.name = $2 AND n.context_id = 1 LIMIT 1`,
            [uid, held['kind']],
          ));
          if (rows.rows[0] === undefined) throw new WriteRefusal(`id ${JSON.stringify(uid)}: no entity of the kind ${JSON.stringify(held['kind'])} has it`, 'id', 404);
          key = hasExactKey(vertex.key, rows.rows[0].key) ? rows.rows[0].key : {};
        }
      } else key = keyOfKind(vertex, held['key']);
      const fields = Array.isArray(held['fields']) ? held['fields'].filter((one): one is string => typeof one === 'string') : undefined;
      if (held['fields'] !== undefined && (fields === undefined || fields.length !== (held['fields'] as unknown[]).length)) throw new WriteRefusal('retract.entity.fields is a list of field names', 'fields');
      const draft = entityRetraction(vertex, key, fields, source, uid, keyEdgesOf(held['keyEdges']));
      const written = await publishGraphDrafts(tx, contract, { vertices: [], removals: [draft] }, 1, { author, ...(input.words === undefined ? {} : { words: input.words }), withdrawal: { entity: String(held['kind']), ...(fields === undefined ? {} : { fields }), evidence } });
      // A retraction changes what the graph holds, and it does not go through `writeHints`: the dictionary of this
      // transaction stands no more, because another source's opinion of the entity may have taken the words over.
      if (written > 0) dictionaries.delete(tx);
      return { kind: held['kind'], retracted: written > 0 };
    }
    if (input.edge === null || typeof input.edge !== 'object' || Array.isArray(input.edge)) throw new WriteRefusal('retract.edge is {kind, from, to, discriminator?}', 'edge');
    const held = input.edge as Record<string, unknown>;
    if (typeof held['kind'] !== 'string' || held['kind'] === '') throw new WriteRefusal('retract.edge.kind names the edge kind', 'edge');
    const from = await edgeEndOf(tx, contract, 'from', held['from']);
    const to = await edgeEndOf(tx, contract, 'to', held['to']);
    const removal = edgeRetraction(contract, { kind: held['kind'], from, to, ...(typeof held['discriminator'] === 'string' ? { discriminator: held['discriminator'] } : {}) }, source);
    const written = await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edgeRemovals: [removal] }, 1, { author, ...(input.words === undefined ? {} : { words: input.words }), withdrawal: { edge: held['kind'], evidence } });
    return { kind: held['kind'], retracted: written > 0 };
}

/** Semantic plugin facts enter the one physical writer only after trusted admission. */
export { admitRetirements, blockedRetirementsByGroup, subjectUid, type WriteSubject } from './write.js';

/** The evidence a plugin states, as the writer's own draft: one target and the place it was read from. */
export function wireEvidence(evidence: import('../plugin/protocol.js').PluginEvidence | undefined): EvidenceDraft[] {
  if (evidence === undefined) return [];
  return [{ target: evidence.target, ...(evidence.source === undefined ? {} : { source: evidence.source }), locator: {
    ...(evidence.path === undefined ? {} : { path: evidence.path }),
    ...(evidence.commit === undefined ? {} : { commit: evidence.commit }),
    ...(evidence.digest === undefined ? {} : { digest: evidence.digest }),
    ...(evidence.lineStart === undefined ? {} : { lineStart: evidence.lineStart }),
    ...(evidence.lineEnd === undefined ? {} : { lineEnd: evidence.lineEnd }),
  } }];
}

/**
 * The producer a recorded operation was admitted under: the plugin whose declaration granted it, the version it ran, and
 * the fields its plan selected — the unit's own output fields and the support kinds its declaration allowed. A replay
 * writes the recorded body exactly as its own turn admitted it, so both paths translate through this one record.
 */
export const AGENT_RETIREMENTS_GROUP = 'retirements';

export interface RecordedOperationSource {
  readonly plugin: string;
  readonly version: string;
  /** The fields of the unit's own kind the turn was admitted to state; absent where the plan narrowed nothing. */
  readonly fields?: readonly string[];
  /** What each support kind may state, where the turn admitted one. */
  readonly support?: Readonly<Record<string, readonly string[]>>;
}

/**
 * One operation as the plugin protocol writes it (vertices, edges, removals and edge removals are all optional) as the
 * one writer's drafts: the arrays the body leaves out are empty here, its evidence objects become the writer's evidence
 * arrays, and every fact carries the recorded producer and version (ALX-2107). Both the initial apply and a deferred
 * replay translate through this function, so a receipt the SDK recorded is replayed by the same rules its turn used.
 */
export function recordedOperationDrafts(operation: import('../plugin/protocol.js').PluginFactsOperation, source: RecordedOperationSource): GraphDrafts {
  const selected = (kind: string): readonly string[] | undefined => source.support?.[kind] ?? source.fields;
  return {
    vertices: (operation.vertices ?? []).map(vertex => ({ ...vertex, ...(selected(vertex.kind) === undefined ? {} : { selectedFields: selected(vertex.kind)! }), evidence: wireEvidence(vertex.evidence), producer: source.plugin, producerVersion: source.version })),
    edges: (operation.edges ?? []).map(edge => ({ ...edge, evidence: wireEvidence(edge.evidence), producer: source.plugin, producerVersion: source.version })),
    edgeRemovals: (operation.edgeRemovals ?? []).map(edge => ({ ...edge, evidence: wireEvidence(edge.evidence), producer: source.plugin })),
    // 0039 items 25-26: a reconciliation retracts only its own statements, existence included. The body names no
    // selected fields, so the writer retires what this source alone stated while the key stays identity.
    removals: (operation.removals ?? []).map(ref => ({ ...ref, evidence: wireEvidence(ref.evidence), producer: source.plugin })),
  };
}

export async function applyPluginFacts(tx: OuterTransaction, contract: GraphContract, facts: Parameters<typeof publishGraphDrafts>[2], context = 1, metadata?: Parameters<typeof publishGraphDrafts>[4]): Promise<number> {
  const written = await publishGraphDrafts(tx, contract, facts, context, metadata);
  // A unit's facts change what the graph holds without going through `writeHints`: the dictionary of this transaction
  // stands no more. Its removals matter here even when nothing was written, because they name what the unit gave up.
  if (facts.vertices.length > 0 || facts.removals.length > 0) dictionaries.delete(tx);
  return written;
}

/** The host's problem action records the protected finding and its explicitly bound product task atomically. */
export async function putProblemTaskAssertion(tx: OuterTransaction, source: WriteSource, input: { readonly rule: string; readonly fingerprint: string; readonly reason: string; readonly title: string; readonly description: string; readonly about?: EntityRefDraft }): Promise<WriteAnswer> {
  const manifest = await manifestOf(tx);
  const binding = semanticBinding(manifest, 'problem-task');
  if (!binding || !binding.edges?.['problems'] || binding.edges['problems'].direction !== 'from') throw new WriteRefusal(`${manifest.file}:1: semantic-bindings.problem-task requires its outgoing problems relation`);
  const contract = writeContractOf(manifest);
  const taskKind = vertexOfKind(contract, binding.kind);
  const values: Record<string, unknown> = {};
  for (const [role, value] of Object.entries({ title: input.title, description: input.description, tracker: binding.values?.['tracker']?.['local'], key: input.fingerprint })) {
    const field = binding.fields[role];
    if (field !== undefined && value !== undefined) values[field] = value;
  }
  const status = binding.values?.['status']?.['open'];
  if (binding.fields['status'] !== undefined && status !== undefined) values[binding.fields['status']] = status;
  const key = keyOfKind(taskKind, Object.fromEntries(taskKind.key.map(field => [field, values[field]])));
  if (Object.values(key).some(value => value === undefined)) throw new WriteRefusal(`${manifest.file}:1: problem-task identity fields require explicit tracker/key bindings`);
  const cutoff = (await withSpan('graph.graph-writes.putProblemTaskAssertion', { 'db.system': 'postgres' }, async () => await tx.query<{ now: string }>('SELECT clock_timestamp()::text AS now'))).rows[0]!.now;
  const held = (await readKindAssertions(tx, 'vertex', 'system.problem', ['rule', 'fingerprint'], { validAt: cutoff, recordedAt: cutoff })).filter(record => record.values['rule'] === input.rule && record.values['fingerprint'] === input.fingerprint);
  if (held.length > 1) throw new WriteRefusal('ambiguous protected problem fingerprint');
  const problemUid = held[0]?.uid ?? newUid();
  const problem = { kind: 'system.problem', key: {}, uid: problemUid };
  const producer = source.producer;
  const producerVersion = source.version;
  const writtenProblem = await publishGraphDrafts(tx, contract, { vertices: [{ ...problem, values: { rule: input.rule, fingerprint: input.fingerprint, reason: input.reason }, producer, producerVersion }], edges: input.about === undefined ? [] : [{ kind: 'system.problem-about', from: problem, to: input.about, discriminator: input.about.uid, producer, producerVersion }], removals: [] });
  const diagnostic = { rule: input.rule, fingerprint: input.fingerprint, reason: input.reason, about: input.about?.uid ?? null };
  const content = canonicalJson(diagnostic);
  const digest = canonicalJsonDigest(diagnostic);
  const snapshot = { kind: 'system.content-snapshot', key: { digest } };
  const writtenSnapshot = await publishGraphDrafts(tx, contract, { vertices: [{ ...snapshot, values: { content }, producer, producerVersion }], removals: [] });
  const taskValues = Object.fromEntries(Object.entries(values).filter(([field]) => !taskKind.key.includes(field)));
  const task = entityDraft(contract, { kind: binding.kind, key, values: taskValues }, source, [{ target: snapshot }]).draft;
  const written = await publishGraphDrafts(tx, contract, { vertices: [task], edges: [{ kind: binding.edges['problems'].kind, from: { kind: binding.kind, key }, to: problem, producer, producerVersion }], removals: [] });
  const uid = (await resolveEntityRef(tx, contract, task, 1)).uid;
  // The problem, its snapshot and its task change what the graph holds without going through `writeHints`: the dictionary
  // of this transaction stands no more.
  if (written + writtenProblem + writtenSnapshot > 0) dictionaries.delete(tx);
  return { kind: binding.kind, key, uid, written: written + writtenProblem + writtenSnapshot };
}
