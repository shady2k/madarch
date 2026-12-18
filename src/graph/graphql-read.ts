/**
 * The read side of the GraphQL API (decision 0036, sections 2 to 4): one resolver layer over the store, one
 * read-only snapshot per operation, relations and fields batched per level so a list of entities costs a statement
 * per type and per edge and never one per row.
 *
 * **Values are assertions.** Typed per-source histories select the newest active value; disagreement stays visible
 * in `contested` and `<field>Assertions` exposes source, time and evidence. Selectors share the page's snapshot.
 *
 * **References are edges.** A vertex identity contains its own scalar key and declared parent edges. Relations and
 * inverses traverse only selected active edges; no attribute contains another entity's identity.
 *
 * **The catalogue is a graph too.** Every entry the product's start publishes as a `manifest.kind` vertex is a
 * catalogue entity, taken or not; its fields, the plugins that fill it, whether the product takes it and its
 * derivation relations come from those vertices, the manifest's field vertices and real dependency edges.
 */
import { Kind, type GraphQLFieldResolver, type GraphQLResolveInfo, type SelectionSetNode } from 'graphql';
import { z } from 'zod';
import { delegatedAttribution } from '../delegated-access.js';
import { readKindAssertions } from './records.js';
import { fits, GraphRefusal } from './validation.js';
import type { OuterTransaction } from '../adapters/database-owner.js';
import { assertionValueTableName, type FieldType, type VertexContract } from '../graph/contract.js';
import { activeExistenceSql, activeSubjectsSql, assertionRevision, assertionSelectionSql, loadAssertions, loadAssertionsBatch, type StoredAssertion } from './assertion-read.js';
import type { DevelopmentLinkProof } from './door-contract.js';
import { listDisputeSlots, loadResolutionAssertion, scopedDisputeAnchorsSql, type DisputeSlot, type DisputeSlotScope } from './dispute-read.js';
import { contextLayers } from './context.js';
import { mergedEdgeCandidatesForKindsSql, mergedEdgeCandidatesSql } from './merge-candidates.js';
import { evidenceSupportRoles } from './evidence-support.js';
import { readEvidenceStates, type EvidenceState } from './evidence-read.js';
import { identityDisplayFields, OWNER_DISPLAY_LABEL_VERSION, OWNER_RUSSIAN_GENITIVE, PERSON_DISPLAY_LABEL_VERSION, SYSTEM_PROBLEM, SYSTEM_PROBLEM_ABOUT, SYSTEM_QUESTION, withAssertionContract, vertexKindPresentSql, edgeKindPresentSql } from './system-contract.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { repositoryPath } from '../fill/facts.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import { homeKind, isPersonAuthored, synonymFieldOf, type KindsManifest } from '../product/manifest/kinds.js';
import { OWNED_LINK_COUNT_FIELD, RELATION_COUNT_FIELD, entityTypeNameOf, fieldNameOf, kindTypeNameOf, typeNameOf } from '../graphql/names.js';
import { COCHANGE_ROWS, MAX_TRAIL_ROWS, RANKED_ROWS } from '../graphql/read-limits.js';
import { publishedRelationWords, type PublishedEdge, type PublishedField, type PublishedKind, type PublishedManifest } from '../graphql/manifest.js';
import { templatesOf, type ProductTemplates } from './product-templates.js';
import { withManifestContract, MANIFEST_DEPENDS_ON, MANIFEST_RELATION_EDGE } from './manifest-contract.js';
import { join } from 'node:path';
import type { ReadRef } from './read-reference.js';
import { resolveFileText, fileRepositoryOf, type FileTextRole } from '../knowledge/file-text-kind.js';
import { sourceRange, sourceTextOf, visibleSourcePath, type SourceRange } from '../knowledge/product-pinned-source.js';
import { publishedSourceText } from './manifest-publication.js';
import { checkProductTemplates } from './template-check.js';
import type { TemplateFile } from '../page-contract/template.js';
import type { TemplateFinding } from '../page-contract/validate.js';
import { readPageJournal } from './agent-journal-read.js';
import { creatingOperationOf, personWordsOf } from './person-request.js';
import { isCanonicalUuid } from './uid.js';
import { sha256Hex } from './digest.js';

export interface DevelopmentNode {
  readonly id: string;
  readonly uid: string;
  readonly kind: string;
}

export interface DevelopmentLink extends DevelopmentNode {
  readonly from: string;
  readonly to: string;
  readonly projectedEnds?: DevelopmentLinkProof['projectedEnds'];
}

export interface DevelopmentStep {
  readonly near: string;
  readonly edge: string;
  readonly side: 'from' | 'to';
  readonly kinds: readonly string[];
  readonly phase: string;
}

interface DevelopmentMatch {
  readonly node: DevelopmentNode;
  readonly label: string;
  readonly labelAssertion: string | null;
  readonly matchAssertion: string;
  readonly match: { readonly field: string; readonly value: string };
  /** The match's rank: 0 exact label/path, 1 prefix, 2 substring label, 3 synonym, 4 body. */
  readonly rank?: number;
  readonly path?: string;
  readonly filePriority?: number;
}

function developmentAssertion(row: StoredAssertion) {
  return { uid: row.id, property: row.property, source: row.source, recordedAt: row.recordedAt, validFrom: row.validFrom };
}

/** One entity the schema answers: a graph vertex, its kind, its key and the concrete GraphQL type it completes as. */
export interface EntityValue {
  readonly nodeId: string;
  readonly uid: string;
  /** The product kind name, or `catalogue` for a catalogue entry. */
  readonly kind: string;
  readonly key: Readonly<Record<string, unknown>>;
  readonly typeName: string;
  /** The reader language the root named, inherited by everything reached through this entity. */
  readonly lang?: string;
  readonly attributionLabel?: string;
  readonly catalogue?: CatalogueValue;
}

interface TaskLinkRequest {
  readonly nodeId: string;
  readonly side: 'from' | 'to';
  readonly kinds?: readonly string[];
  readonly limit: number;
  readonly after?: { readonly kind: string; readonly uid: string };
}

interface CatalogueIdentity {
  readonly nodeId: string;
  readonly uid: string;
  readonly name: string;
}

/** One catalogue entry, read from what the product's start published into the graph. */
export interface CatalogueValue extends CatalogueIdentity {
  readonly entry: Readonly<Record<string, unknown>>;
  readonly taken: boolean;
  readonly plugins: readonly string[];
  readonly fields: readonly CatalogueFieldValue[];
  readonly derivesFrom: readonly string[];
  readonly derivedBy: readonly string[];
}

/** One field a catalogue entry's declaration names. */
export interface CatalogueFieldValue {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly producers: readonly string[];
}

/** One aggregate a resolver answers lazily: the kind it counts, the filter over its agreed values and the reader language. */
interface AggregateValue {
  readonly kind: PublishedKind;
  readonly where: Readonly<Record<string, unknown>> | undefined;
  readonly lang: string | undefined;
  readonly __aggregate: true;
}

interface AggregateRead {
  readonly field?: PublishedField;
  readonly select: (column: string) => string;
  readonly resolve: (rows: Record<string, unknown>[]) => void;
  readonly reject: (error: unknown) => void;
}

/** Whether the source is one of the aggregate objects the resolver answers field by field. */
function aggregateOf(source: unknown): AggregateValue | undefined {
  if (source === null || typeof source !== 'object') return undefined;
  const held = source as Partial<AggregateValue>;
  return held.__aggregate === true && held.kind !== undefined ? held as AggregateValue : undefined;
}

/** What a GraphQL argument list may give a connection. */
export interface ConnectionArgs {
  readonly where?: Readonly<Record<string, unknown>>;
  readonly orderBy?: readonly Readonly<Record<string, unknown>>[];
  readonly first?: number | null;
  readonly after?: string | null;
  readonly excludeEdges?: readonly string[] | null;
}

/** One row of an edge connection, as the record answers it. */
interface EdgeRow {
  readonly edgeId: string;
  readonly discriminator: string;
  readonly node: EntityValue;
  readonly values: Readonly<Record<string, unknown>>;
  readonly cursor: string;
  readonly lang?: string;
}

/** One parent's edge rows and their assertions, held for the connection that reads them. */
interface EdgeBatch {
  readonly rows: EdgeRow[];
  readonly total: number;
  readonly assertions: Map<string, StoredAssertion[]>;
}

/**
 * One link of a `related` traversal, as the connection answers it: the edge the walk crossed — its own identity and the
 * page's cursor — and the entity it reached. A picture drawn from such rows keeps two constraints between the same two
 * entities apart, and the loop of an entity that links to itself.
 */
interface RelatedLink {
  readonly edgeId: string;
  readonly node: EntityValue;
  readonly cursor: string;
}

/** One `related` question, as the resolver was asked it: everything but the entity, which the batch shares. */
interface RelatedQuestion {
  readonly edgeName: string;
  readonly inverse: boolean;
  readonly depth: number;
  readonly kinds?: readonly string[];
  readonly where?: Readonly<Record<string, unknown>>;
  readonly orderBy?: readonly Readonly<Record<string, unknown>>[];
  readonly first: number;
  readonly after?: string | null;
}

interface TraversalStepSpec {
  readonly edge: string;
  readonly direction: 'IN' | 'OUT';
  readonly viaOrder: number;
  readonly edgeDecl: PublishedEdge;
}

interface TraversedNodeRow {
  readonly nodeId: string;
  readonly uid: string;
  readonly key: unknown;
  readonly entity: string;
  readonly depth: number;
  readonly viaEdge: string;
  readonly viaOrder: number;
  readonly edgeId: string;
  readonly parentId: string | null;
  readonly parentUid: string | null;
  readonly groupId: string | null;
  readonly groupUid: string | null;
  readonly groupKey: unknown;
  readonly groupEntity: string | null;
}

interface TraversalBatchResult {
  readonly originFound: boolean;
  readonly nodes: readonly TraversedNodeRow[];
  readonly truncated: boolean;
}

/** A parameterised statement under construction. */
class Sql {
  readonly parts: string[] = [];
  readonly params: unknown[] = [];

  param(value: unknown, cast: string): string {
    this.params.push(value);
    return `$${String(this.params.length)}${cast}`;
  }
}

/** The cast a field's values take as SQL parameters and comparisons. */
function castOf(type: FieldType): string {
  switch (type) {
    case 'text': return '::text';
    case 'integer': return '::integer';
    case 'bigint': return '::bigint';
    case 'boolean': return '::boolean';
    case 'timestamp': return '::timestamptz';
    case 'json': return '::jsonb';
  }
}

/** A cursor: an opaque base64url JSON value. */
function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** Whether a decoded cursor field is a row id: the graph's own identities are decimal bigints. */
function isRowId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !value.startsWith('0') && ![...value].some(char => char < '0' || char > '9');
}

/**
 * The cursor one connection issued, read back: the order the rows were read in (`o`) and the id of the last one (`id`).
 * A connection whose rows may share an id names the row's own identity too (`e`): `related` answers one row per edge,
 * so two constraints between one pair of entities reach the same entity twice, and the node id alone would place the
 * second row before the cursor. No other connection accepts that key.
 */
function decodeCursor(value: string | null | undefined, identity?: 'edge'): unknown {
  if (value === null || value === undefined) return undefined;
  try {
    if (value === '' || [...value].some(char => !'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.includes(char))) throw new Error();
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error();
    const cursor = decoded as Record<string, unknown>;
    if (!isRowId(cursor['id'])) throw new Error();
    const keys = Object.keys(cursor);
    if (identity === 'edge' && cursor['e'] !== undefined && !isRowId(cursor['e'])) throw new Error();
    if (Array.isArray(cursor['o']) && keys.every(key => key === 'o' || key === 'id' || (identity === 'edge' && key === 'e'))) return cursor;
    if (typeof cursor['relation'] === 'string' && keys.every(key => key === 'relation' || key === 'id')) return cursor;
    throw new Error();
  } catch { throw new GraphRefusal('/after', 'cursor returned by this connection', value); }
}

const projectionCursorFields = z.tuple([
  z.literal('relationProjection'), z.string(), z.string(), z.iso.datetime(), z.iso.datetime(), z.int().min(0).max(2),
  z.string(), z.string(),
]);

function projectionCursor(after: string | null | undefined) {
  if (after == null) return undefined;
  const held = decodeCursor(after) as { o?: unknown; id: string };
  const fields = projectionCursorFields.safeParse(held.o);
  const databaseId = (id: string) => id.length > 0 && id.length <= 19
    && [...id].every(digit => digit >= '0' && digit <= '9') && BigInt(id) <= 9_223_372_036_854_775_807n;
  if (!fields.success || ![held.id, fields.data[6], fields.data[7]].every(databaseId)) {
    throw new GraphRefusal('/after', 'cursor returned by this relation projection', after);
  }
  const [, scope, revision, validAt, recordedAt, rowType, box, field] = fields.data;
  return { scope, revision, validAt, recordedAt, rowType, id: held.id, box, field };
}

function projectionSelections(info: GraphQLResolveInfo) {
  const seen = new Set<string>();
  const fields = new Set<string>();
  const collect = (selectionSet: SelectionSetNode | undefined): void => {
    for (const selection of selectionSet?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        fields.add(selection.name.value);
        collect(selection.selectionSet);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) collect(selection.selectionSet);
      else if (!seen.has(selection.name.value)) {
        seen.add(selection.name.value);
        collect(info.fragments[selection.name.value]?.selectionSet);
      }
    }
  };
  for (const node of info.fieldNodes) collect(node.selectionSet);
  return { page: fields.has('edges') || fields.has('pageInfo'), total: fields.has('totalCount'),
    fieldCount: fields.has('fieldCount'), linkEvidence: fields.has('linkEvidence') };
}

interface ProjectionStep {
  readonly edge: string;
  readonly childSide: 'from_node' | 'to_node';
  readonly ownerSide: 'from_node' | 'to_node';
  readonly childKind: string;
  readonly ownerKind: string;
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number, path: string): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new GraphRefusal(path, `integer from ${min} to ${max}`, value);
  return value;
}

/** The page's size: 50 by default, at most 200. */
function clampFirst(first: number | null | undefined): number {
  return boundedInteger(first, 50, 0, 200, '/first');
}

/** Whether the source is one of the schema's entities. */
export function entityOf(source: unknown): EntityValue | undefined {
  if (source === null || typeof source !== 'object') return undefined;
  const held = source as Partial<EntityValue>;
  return typeof held.nodeId === 'string' && typeof held.uid === 'string' && typeof held.typeName === 'string' ? held as EntityValue : undefined;
}

/** Whether the source is one of the schema's edge records. */
function edgeOf(source: unknown): EdgeRow | undefined {
  if (source === null || typeof source !== 'object') return undefined;
  const held = source as Partial<EdgeRow>;
  return typeof held.edgeId === 'string' && typeof held.discriminator === 'string' && held.node !== undefined ? held as EdgeRow : undefined;
}

/** One scheduled batch: the work runs in a microtask, after every resolver of the level has queued its keys. */
function scheduled<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queueMicrotask(() => {
      void work().then(resolve, reject);
    });
  });
}

/** One row of a diagram's neighbourhood: an edge's ends and the relation field it was read as. */
export interface DiagramLink {
  readonly from: string;
  readonly to: string;
  readonly relation: string;
}

/** One entity's neighbourhood at a depth: the entity, the entities it reaches, and the relations between them. */
/** One group of an entity's neighbours, read and counted in one statement: its relation, its kind and how many. */
export interface DiagramGroup {
  /** The edge kind the rows were read through (`code.contains`), and the direction they came from. */
  readonly relation: string;
  readonly side: 'in' | 'out';
  /** Metadata arrows keep the declaration's direction, even when the root is their target. */
  readonly canonicalLabel?: boolean;
  /** The product graph's words in the requested language and reading direction. */
  readonly label?: string;
  readonly kind: string;
  /** How many neighbours the group holds, of which at most `first` were read. */
  readonly total: number;
  /** The uids of the rows read for the group, when the group is within the fold bound. */
  readonly nodes: readonly string[];
}

export interface DiagramNeighbourhood {
  readonly entity: EntityValue;
  readonly nodes: ReadonlyMap<string, EntityValue>;
  readonly links: readonly DiagramLink[];
  /** Each entity's label, as the field resolver answers it. */
  readonly labels: ReadonlyMap<string, string>;
  /** The neighbour groups, counted in the query: a group above the fold is drawn as one node with its count. */
  readonly groups: readonly DiagramGroup[];
  /** Each kind's word in the reader's language, for the folded node's label. */
  readonly kindWords: ReadonlyMap<string, string>;
  /** Each kind's catalogue page, for the folded node's press (the list of the entities it stands for). */
  readonly kindPages: ReadonlyMap<string, string>;
  /** Whether a level was read short of every relation, so the picture is a page of the neighbourhood, not all of it. */
  readonly truncated: boolean;
}

function resolvedAssertions(slots: readonly DisputeSlot[]): readonly string[] {
  return slots.flatMap(slot => slot.dispute.selectedAssertionUid === null ? [] : [slot.dispute.selectedAssertionUid]);
}

/** The read one operation makes: the transaction, the manifest and the batches it queues. */
export class ReadContext {
  static forDevelopment(tx: OuterTransaction, manifest: KindsManifest, published: PublishedManifest, folder: string, lang: string | undefined, at?: string): ReadContext {
    return new ReadContext(tx, manifest, published, folder, lang, '', templatesOf([], new Map()),
      undefined, undefined, undefined, undefined, undefined, { validAt: at, recordedAt: at });
  }

  readonly published: PublishedManifest;
  private readonly kindByType = new Map<string, PublishedKind>();
  private readonly kindByRoot = new Map<string, PublishedKind>();
  private readonly fieldsByType = new Map<string, Map<string, PublishedField>>();
  private readonly relationByType = new Map<string, Map<string, { edge: PublishedEdge; side: 'from' | 'to' }>>();
  private readonly titles = new Map<string, string>();
  private readonly aggregateCounts = new Map<string, Promise<number>>();
  private aggregateQueue = new Map<string, { aggregate: AggregateValue; reads: AggregateRead[] }>();
  private aggregateFlush: Promise<void> | undefined;
  private readonly validAt: string;
  private readonly recordedAt: string;
  private readonly declaredContract: ReturnType<typeof graphContractOf>;
  private readonly readContract: ReturnType<typeof graphContractOf>;
  private readonly visibleRelations: readonly string[];
  private readonly structuralRelations: readonly string[];
  private contexts: readonly number[];
  private layersReady: Promise<void> | undefined;
  private sourceLayersReady: Promise<void> | undefined;
  private disputeSlots: readonly DisputeSlot[] = [];
  private contextRecordedThrough: Readonly<Record<number, string | null>> = {};
  private static readonly scopes = new WeakMap<object, ReadContext>();
  private readonly lang: string;
  private readonly fallbackLang: string;

  /** Per kind and node: the columns fetched for that node and its open assertions. */
  private readonly fieldCache = new Map<string, Map<string, { columns: Set<string>; rows: StoredAssertion[] }>>();
  private fieldQueue: Map<string, Map<string, Set<string>>> | undefined;
  private fieldFlush: Promise<void> | undefined;

  private readonly edgeCache = new Map<string, Map<string, EdgeBatch>>();
  private edgeQueue: Map<string, { edge: PublishedEdge; side: 'from' | 'to'; ids: Set<string>; args: ConnectionArgs; countsOnly: boolean; lang?: string }> | undefined;
  private edgeFlush: Promise<void> | undefined;
  private readonly edgeAssertions = new Map<string, StoredAssertion[]>();

  /** The rows of one `related` question per entity, and the questions waiting for the shared statement (madarch-47vw.18). */
  private readonly relatedCache = new Map<string, Map<string, { links: RelatedLink[]; total: number }>>();
  private readonly hierarchyWalkCache = new Map<string, Promise<TraversalBatchResult>>();
  private relatedQueue: Map<string, { question: RelatedQuestion; uids: Set<string>; lang?: string }> | undefined;
  private relatedFlush: Promise<void> | undefined;

  private readonly relationCounts = new Map<string, { ids: Set<string>; result: Promise<Map<string, number>> }>();
  private readonly ownedLinkCounts = new Map<string, { ids: Set<string>; result: Promise<Map<string, number>> }>();

  private readonly linkCache = new Map<string, { relation: string; other: EntityValue; id: string }[]>();
  private readonly linkTotals = new Map<string, number>();
  private linkQueue: Map<string, { entity: EntityValue; direction: 'in' | 'out'; excluded: readonly string[] }> | undefined;
  private linkFlush: Promise<void> | undefined;

  private readonly problemCache = new Map<string, { readonly id: string; readonly rule: string; readonly fingerprint: string; readonly reason: string; readonly locator: string | null; readonly relation: string }[]>();
  private problemQueue: Map<string, EntityValue> | undefined;
  private problemFlush: Promise<void> | undefined;
  private problemSurfacePresent: { readonly vertex: boolean; readonly about: boolean } | undefined;

  private catalogueRead: { byName: Map<string, CatalogueValue>; byId: Map<string, CatalogueValue> } | undefined;
  /** The pending catalogue read: the frame's roots ask for it together, and it is answered once. */
  private cataloguePending: Promise<{ byName: Map<string, CatalogueValue>; byId: Map<string, CatalogueValue> }> | undefined;
  private catalogueKindsPending: Promise<readonly CatalogueIdentity[]> | undefined;
  private homePending: Promise<Record<string, unknown> | undefined> | undefined;

  constructor(
    private readonly tx: OuterTransaction,
    private readonly manifest: KindsManifest,
    published: PublishedManifest,
    readonly folder: string,
    lang: string | undefined,
    /** The revision of the schema and the templates, as the bootstrap states it. */
    private readonly structure: string,
    /** The product's templates and the pages they open, as the bootstrap states them. */
    private readonly productTemplates: ProductTemplates,
    /** The template files and their own findings, read from the graph: the page's diagnostics are drawn from these. */
    private readonly templateFiles: readonly TemplateFile[] = [],
    private readonly templateBodies: ReadonlyMap<string, string> = new Map(),
    private readonly templateFindings: readonly TemplateFinding[] = [],
    /**
     * The read of one file's text by the blob the graph names (decision 0037), given by the role that answers it: the api
     * role asks the store's queue, and a read that has no reader answers null.
     */
    private readonly readText?: (ask: { readonly repository: string; readonly path: string; readonly blob: string; readonly moved: boolean; readonly from: number; readonly to?: number; readonly fromColumn?: number }) => Promise<Record<string, unknown> | undefined>,
    /** One page of every log the product keeps, when the caller can read them (the logs page's own evidence). */
    private readonly logs?: (asked: Readonly<Record<string, unknown>>) => unknown,
    selectors: { readonly context?: number; readonly validAt?: string; readonly recordedAt?: string } = {},
    private readonly sourceProduct?: { readonly own: string; readonly linked: readonly string[] },
    private readonly readPinnedText?: (repository: string, path: string, exclude: readonly string[], range: SourceRange) => Promise<Record<string, unknown> | undefined>,
    private readonly publication?: string,
  ) {
    this.validAt = selectors.validAt ?? new Date().toISOString();
    this.recordedAt = selectors.recordedAt ?? new Date().toISOString();
    this.contexts = [selectors.context ?? 1];
    this.declaredContract = graphContractOf(manifest);
    const catalogueContract = withManifestContract(this.declaredContract);
    this.readContract = withAssertionContract(catalogueContract);
    this.visibleRelations = catalogueContract.edge.map(kind => kind.name);
    this.structuralRelations = this.readContract.edge.filter(kind => kind.capability === 'system').map(kind => kind.name);
    this.published = published;
    this.lang = lang ?? manifest.language ?? 'en';
    this.fallbackLang = manifest.language ?? 'en';
    for (const kind of published.kinds) {
      if (kind.name === 'manifest.kind') continue;
      const type = kindTypeNameOf(kind.name);
      this.kindByType.set(type, kind);
      this.kindByRoot.set(`all${typeNameOf(kind.name)}`, kind);
      this.fieldsByType.set(type, new Map(kind.fields.map((field) => [fieldNameOf(field.name), field])));
      const title = manifest.kinds.get(kind.name)?.title;
      if (title !== undefined) this.titles.set(kind.name, title);
    }
    const everyType = new Set(['CatalogueEntity', ...published.kinds.map(kind => entityTypeNameOf(kind.name))]);
    for (const edge of published.edges) {
      // An `any` end stands on the Entity interface: the field answers on every entity, the catalogue's too.
      for (const from of edge.from) {
        for (const type of from === 'any' ? everyType : [entityTypeNameOf(from)]) {
          const held = this.relationByType.get(type) ?? new Map<string, { edge: PublishedEdge; side: 'from' | 'to' }>();
          held.set(fieldNameOf(edge.name), { edge, side: 'from' });
          this.relationByType.set(type, held);
        }
      }
      for (const to of edge.to) {
        for (const type of to === 'any' ? everyType : [entityTypeNameOf(to)]) {
          const held = this.relationByType.get(type) ?? new Map<string, { edge: PublishedEdge; side: 'from' | 'to' }>();
          held.set(`${fieldNameOf(edge.name)}Of`, { edge, side: 'to' });
          this.relationByType.set(type, held);
        }
      }
    }

  }

  /** The GraphQL resolver of one field, over whatever the parent is. */
  readonly resolve: GraphQLFieldResolver<unknown, ReadContext> = async (source, args, _context, info) => await withSpan('graph.graphql.read', { 'graphql.field': info.fieldName }, async () => {
    const projection = info.parentType.name === 'Query' && info.fieldName === 'relationProjection';
    const cursor = projection ? projectionCursor(args['after'] as string | null | undefined) : undefined;
    // The shape every connection shares; one that names a row's own identity states it in its own statement.
    if (!projection && args['after'] !== undefined && args['after'] !== null) decodeCursor(args['after'] as string, 'edge');
    if (args['first'] !== undefined) clampFirst(args['first'] as number);
    if (info.parentType.name === 'Query') {
      // The id is the graph's own canonical UUID spelling (`uid.ts`): a keyed identity carries the RFC version and variant
      // bits, and one a person authored with all 128 bits drawn at random need not, so the store's form is the rule and not
      // a stricter one a person-authored entity's page could not open with (ALX-3617).
      if (args['id'] !== undefined && (typeof args['id'] !== 'string' || !isCanonicalUuid(args['id']))) throw new GraphRefusal('/id', 'entity UUID', args['id']);
      for (const key of ['edge', 'through']) {
        if (args[key] !== undefined && !this.published.edges.some(edge => edge.name === args[key])) throw new GraphRefusal(`/${key}`, 'declared edge kind', args[key]);
      }
      if (Array.isArray(args['kinds'])) for (const [at, name] of (args['kinds'] as unknown[]).entries()) {
        if (!this.published.kinds.some(kind => kind.name === name || kindTypeNameOf(kind.name) === name)) throw new GraphRefusal(`/kinds/${at}`, 'declared kind', name);
      }
    }
    const scoped = source !== null && typeof source === 'object' ? ReadContext.scopes.get(source) : undefined;
    if (scoped !== undefined && scoped !== this) return await scoped.resolve(source, args, _context, info);
    let value: unknown;
    if (info.parentType.name === 'Query') {
      const read = (context: ReadContext) => projection
        ? context.relationProjection(args, cursor, projectionSelections(info))
        : context.root(info.fieldName, args);
      const time = (key: 'validAt' | 'recordedAt'): string => {
        const supplied: unknown = args[key];
        if (!projection) return supplied === undefined ? this[key] : String(supplied);
        if (supplied == null) return cursor?.[key] ?? this[key];
        if (typeof supplied !== 'string' || !z.iso.datetime({ offset: true }).safeParse(supplied).success || !Number.isFinite(Date.parse(supplied))) {
          throw new GraphRefusal(`/${key}`, 'ISO 8601 timestamp with an offset', supplied);
        }
        // Date normalizes the offset. Keep the rest of PostgreSQL's fractional precision in the pinned selector.
        const decimal = supplied.indexOf('.');
        const offset = Math.max(supplied.indexOf('+', 19), supplied.indexOf('-', 19));
        let subMilliseconds = decimal === -1 ? '' : supplied.slice(decimal + 4, offset === -1 ? -1 : offset);
        while (subMilliseconds.endsWith('0')) subMilliseconds = subMilliseconds.slice(0, -1);
        const normalized = `${new Date(supplied).toISOString().slice(0, -1)}${subMilliseconds}Z`;
        if (cursor !== undefined && cursor[key] !== normalized) throw new GraphRefusal('/after', 'cursor matching the time selectors', args['after']);
        return normalized;
      };
      if (cursor !== undefined || args['context'] !== undefined || args['validAt'] !== undefined || args['recordedAt'] !== undefined) {
        const selected = new ReadContext(this.tx, this.manifest, this.published, this.folder, this.lang, this.structure, this.productTemplates, this.templateFiles, this.templateBodies, this.templateFindings, this.readText, this.logs, {
          context: args['context'] as number | undefined,
          validAt: time('validAt'),
          recordedAt: time('recordedAt'),
        }, this.sourceProduct, this.readPinnedText, this.publication);
        if (info.fieldName !== 'source') await selected.contextLayers();
        return selected.scope(await read(selected));
      }
      if (info.fieldName !== 'source') {
        this.layersReady ??= this.contextLayers();
        await this.layersReady;
      }
      value = await read(this);
    } else {
      const aggregate = aggregateOf(source);
      const entity = entityOf(source);
      const edge = edgeOf(source);
      if (aggregate !== undefined) value = await this.aggregateField(aggregate, info.fieldName, args as Record<string, unknown>);
      else if (entity !== undefined && info.fieldName === RELATION_COUNT_FIELD) value = await this.relationCount(entity, args);
      else if (entity !== undefined && info.fieldName === OWNED_LINK_COUNT_FIELD) value = await this.ownedLinkCount(entity, args);
      else if (entity !== undefined) value = await this.entityField(entity, info.fieldName, args as ConnectionArgs, info.fieldNodes?.every(node =>
        node.selectionSet?.selections.every(field => field.kind === Kind.FIELD && field.name.value === 'totalCount')));
      else if (edge !== undefined) value = await this.edgeField(edge, info.fieldName);
      else if (source !== null && typeof source === 'object') {
        const fields = source as Record<string, unknown>;
        if (info.parentType.name === 'Assertion' && info.fieldName === 'delegation') {
          value = await this.assertionDelegation(fields['operationUid'] as string);
        } else if (info.parentType.name === 'Assertion' && info.fieldName === 'author') {
          const author = entityOf(fields['author']);
          value = author ?? null;
          if (author?.kind === 'person' && (author.lang ?? this.lang) === 'ru'
            && await this.assertionDelegation(fields['operationUid'] as string) !== null) {
            const { value: label } = await this.fieldRead(author, OWNER_RUSSIAN_GENITIVE);
            if (typeof label === 'string' && label.length > 0) value = { ...author, attributionLabel: label };
          }
        } else if (typeof fields[info.fieldName] === 'function') {
          value = await (fields[info.fieldName] as () => unknown)();
        } else {
          value = info.parentType.name === 'RelationProjectionRow' && info.fieldName === 'property'
            ? (fields['properties'] as Map<string, unknown> | undefined)?.get(String(args['name'])) ?? null
            : fields[info.fieldName] ?? null;
        }
      }
      else value = null;
    }
    return this.scope(value);
  });

  /** Root selectors stay attached to every asynchronously resolved child of that root. */
  private scope(value: unknown): unknown {
    if (value !== null && typeof value === 'object') {
      ReadContext.scopes.set(value, this);
      for (const child of Object.values(value)) this.scope(child);
    }
    return value;
  }

  // ---- fields ------------------------------------------------------------------------------------------------

  private async entityField(entity: EntityValue, name: string, args: ConnectionArgs, countsOnly = false): Promise<unknown> {
    if (entity.catalogue !== undefined) return this.catalogueField(entity.catalogue, name, args, entity.lang);
    if (name === 'id') return entity.uid;
    if (name === 'kind') return entity.kind;
    if (name === 'label') return this.labelOf(entity);
    if (name === 'template') return this.templateOf(entity, entity.kind);
    if (name === 'revision') return this.revisionOf(entity);
    if (name === 'contested') return this.contestedOf(entity);
    if (name === 'details') return this.detailsOf(entity, (args as { summary?: boolean }).summary === true);
    if (name === 'originalRequest' || name === 'clarifications') return this.wordsOf(entity, name);
    if (name === 'trail') return this.trailOf(entity);
    if (name === 'origin') return this.originOf(entity);
    if (name === 'statusWorkflow') return this.statusWorkflowOf(entity.kind);
    if (name === 'entityProblems') return this.problemsOf(entity);
    if (name === 'backlinks') return this.backlinks(entity, args);
    if (name === 'outgoing') return this.outgoing(entity, args);
    if (name === 'related') return this.related({ ...args, id: entity.uid }, entity.lang);
    const field = this.fieldsByType.get(entity.typeName)?.get(name);
    if (field !== undefined) {
      const read = await this.fieldRead(entity, field);
      return read.value;
    }
    if (name.endsWith('Assertions')) {
      const held = this.fieldsByType.get(entity.typeName)?.get(name.slice(0, -'Assertions'.length));
      if (held !== undefined) return await this.fieldAssertions(entity, held);
    }
    const relation = this.relationByType.get(entity.typeName)?.get(name);
    if (relation !== undefined) return this.relation(entity, relation.edge, relation.side, args, countsOnly);
    return null;
  }

  /**
   * The words a person wrote about one entity (Q1.5, `person-request.ts`): the operation that created it carries the
   * request, and every later operation that wrote it carries a clarification. The read is the entity's own history, so a
   * page that asks for the words pays one statement and no second copy of them exists in the graph.
   */
  private async wordsOf(entity: EntityValue, name: 'originalRequest' | 'clarifications'): Promise<unknown> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined || !isPersonAuthored(this.manifest.kinds.get(entity.kind))) return name === 'originalRequest' ? null : [];
    const assertions = await loadAssertions(this.tx, 'vertex', entity.kind, ['$exists', ...kind.fields.map(field => field.name)], [Number(entity.nodeId)]);
    const words = await personWordsOf(this.tx, {
      kind: entity.kind, createdBy: creatingOperationOf(assertions), operations: assertions.map(row => row.operationUid),
    }, this.readContract);
    return name === 'originalRequest' ? words.request ?? null : words.clarifications;
  }

  private async revisionOf(entity: EntityValue): Promise<string | null> {
    if (!isPersonAuthored(this.manifest.kinds.get(entity.kind))) return null;
    const contract = this.readContract;
    const vertex = contract.vertex.find(({ name }) => name === entity.kind);
    if (vertex === undefined) return null;
    const properties = ['$exists', ...vertex.fields.map(({ name }) => name)];
    // Use the command's full recorded history, independent of the view's selectors.
    return assertionRevision(await loadAssertions(this.tx, 'vertex', entity.kind, properties, [Number(entity.nodeId)]));
  }

  private async labelOf(entity: EntityValue): Promise<string> {
    if (entity.attributionLabel !== undefined) return entity.attributionLabel;
    if (entity.catalogue !== undefined) return this.catalogueTitle(entity.catalogue, entity.lang);
    if (entity.kind === 'manifest.kind') {
      const catalogue = this.catalogueRead?.byId.get(entity.nodeId);
      if (catalogue !== undefined) return this.catalogueTitle(catalogue, entity.lang);
    }
    // The label is the field the manifest's `title:` names (decision 0036, section 1): a key field answers its own
    // value, any other field its agreed opinion. A kind that names no title is labelled by the first text of its key.
    const title = this.titles.get(entity.kind);
    const typeFields = this.fieldsByType.get(entity.typeName);
    const field = title === undefined ? undefined : typeFields?.get(fieldNameOf(title));
    if (field !== undefined) {
      const read = await this.fieldRead(entity, field);
      if (typeof read.value === 'string' && read.value !== '') return read.value;
      if (read.value !== null && read.value !== undefined) return String(read.value);
    }
    const kind = this.kindByType.get(entity.typeName);
    const declaredKind = this.manifest.kinds.get(entity.kind);
    for (const name of kind?.key ?? []) {
      const keyField = typeFields?.get(fieldNameOf(name));
      const declaredKey = declaredKind?.fields?.find(f => f.name === name);
      if (keyField === undefined || (keyField.type !== 'text' && declaredKey?.valueType !== 'path')) continue;
      const read = await this.fieldRead(entity, keyField);
      if (typeof read.value === 'string' && read.value !== '') return read.value;
    }
    const identity = identityDisplayFields(entity.kind);
    if (identity !== undefined) {
      const [label, version] = await Promise.all([
        this.fieldRead(entity, identity.label),
        identity.version === undefined ? undefined : this.fieldRead(entity, identity.version),
      ]);
      if ((version === undefined || version.value === PERSON_DISPLAY_LABEL_VERSION || version.value === OWNER_DISPLAY_LABEL_VERSION)
        && typeof label.value === 'string' && label.value !== '') return label.value;
      const labels = this.manifest.kinds.get(entity.kind)?.labels;
      return labels?.[entity.lang ?? this.lang]?.one ?? labels?.[this.fallbackLang]?.one ?? entity.kind;
    }
    return entity.uid;
  }

  /**
   * The page template an entity opens with (decision 0036, section 6): its own template, else its kind's record template,
   * else the base `entity`; a catalogue entity's page is the product's catalogue template.
   */
  private templateOf(entity: EntityValue | undefined, kind: string): string {
    if (entity?.catalogue !== undefined) return this.productTemplates.catalogue;
    const own = entity === undefined ? undefined : this.productTemplates.own.get(entity.uid);
    if (own !== undefined) return own;
    // The home entity opens `home`, the product's own page: `/` is the page the home entity's template draws.
    if (entity !== undefined && homeKind(this.manifest)?.name === kind && this.productTemplates.templates.some((one) => one.name === 'home')) return 'home';
    return this.productTemplates.records.get(kind) ?? 'entity';
  }

  private fieldLabelOf(kindName: string, fieldName: string, lang: string | undefined): string | null {
    const labels = this.manifest?.kinds.get(kindName)?.fields?.find(f => f.name === fieldName)?.labels;
    if (labels === undefined) return null;
    if (lang !== undefined && typeof labels[lang] === 'string' && labels[lang] !== '') return labels[lang];
    const base = lang?.split('-')[0];
    if (base !== undefined && typeof labels[base] === 'string' && labels[base] !== '') return labels[base];
    if (typeof labels['en'] === 'string' && labels['en'] !== '') return labels['en'];
    return null;
  }

  /**
   * Selects the list-view summary fields purely from the kind declaration before reading any field values: at most one
   * code key column (when distinct from the display label) plus up to two compact detail columns, never reading JSON,
   * schema-structured fields, or full document bodies on a 50-row list page.
   */
  private listDetailFields(kind: PublishedKind): readonly PublishedField[] {
    const declared = this.manifest.kinds.get(kind.name);
    const declaredFields = new Map((declared?.fields ?? []).map((f, index) => [f.name, { field: f, index }]));
    const isStructured = (field: PublishedField): boolean => {
      const declaredField = declaredFields.get(field.name)?.field;
      return field.type === 'json' || declaredField?.valueType === 'value-set-value-list' || declaredField?.schema !== undefined;
    };
    const labelNames = new Set<string>();
    if (declared?.naming?.label !== undefined) {
      labelNames.add(declared.naming.label);
    } else if (declared?.title !== undefined) {
      labelNames.add(declared.title);
    } else {
      for (const keyName of kind.key) {
        const keyField = kind.fields.find(f => f.name === keyName);
        const declaredKey = declaredFields.get(keyName)?.field;
        if (keyField !== undefined && (keyField.type === 'text' || declaredKey?.valueType === 'path')) {
          labelNames.add(keyField.name);
          break;
        }
      }
    }

    const keyPriority = ['identifier', 'key', 'code', 'slug', 'number', 'id'];
    const eligibleKeys = kind.key
      .map(name => kind.fields.find(f => f.name === name))
      .filter((f): f is PublishedField => f !== undefined && !isStructured(f) && !labelNames.has(f.name));
    let chosenKey: PublishedField | undefined;
    for (const preferred of keyPriority) {
      chosenKey = eligibleKeys.find(f => f.name === preferred);
      if (chosenKey !== undefined) break;
    }
    if (chosenKey === undefined && eligibleKeys.length > 0) {
      chosenKey = eligibleKeys[eligibleKeys.length - 1];
    }

    const excluded = new Set<string>(labelNames);
    if (chosenKey !== undefined) excluded.add(chosenKey.name);
    if (chosenKey?.name === 'key') excluded.add('tracker');
    const bodyFields = new Set(['content', 'body', 'markdown', 'raw', 'ddl', 'source', 'excerpt']);
    const badgeFields = new Set(['status', 'priority']);
    const dateTypes = new Set(['timestamp', 'date', 'datetime']);

    const detailCandidates = kind.fields
      .filter(f => !excluded.has(f.name) && !bodyFields.has(f.name) && !isStructured(f))
      .map((f, fallbackIndex) => {
        const order = declaredFields.get(f.name)?.index ?? (1000 + fallbackIndex);
        const declaredField = declaredFields.get(f.name)?.field;
        if (badgeFields.has(f.name) || declaredField?.valueType === 'value-set-value') {
          const tie = f.name === 'status' ? 0 : f.name === 'priority' ? 1 : 2;
          return { field: f, rank: 0, tie, order };
        }
        if (dateTypes.has(f.type)) return { field: f, rank: 1, tie: order, order };
        if (f.type === 'text' || f.type === 'boolean' || declaredField?.valueType === 'path' || declaredField?.valueType === 'version') {
          return { field: f, rank: 2, tie: order, order };
        }
        return { field: f, rank: 3, tie: order, order };
      })
      .sort((a, b) => a.rank - b.rank || a.tie - b.tie || a.order - b.order)
      .slice(0, 2)
      .map(one => one.field);

    return chosenKey === undefined ? detailCandidates : [chosenKey, ...detailCandidates];
  }

  private async detailsOf(entity: EntityValue, summary = false): Promise<unknown[]> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined) return [];
    const fields = summary
      ? this.listDetailFields(kind)
      : [...kind.fields].sort((a, b) => byCodePoint(a.name, b.name));
    return await Promise.all(fields.map(async field => {
      const read = await this.fieldRead(entity, field);
      return {
        name: field.name,
        label: this.fieldLabelOf(kind.name, field.name, entity.lang),
        type: field.type,
        key: kind.key.includes(field.name),
        value: read.value,
        contested: async () => (await this.contestedOf(entity)).includes(fieldNameOf(field.name)),
        assertions: async () => await this.fieldAssertions(entity, field),
      };
    }));
  }

  private async originOf(entity: EntityValue): Promise<string | null> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined) return null;
    await this.ensureFields(kind.name, entity.nodeId, kind.fields.map(field => field.name));
    const selected = kind.fields.flatMap(field => {
      const chosen = this.selection(this.chosenAssertions(kind.name, entity.nodeId, field, entity.lang)).selected;
      return chosen === null ? [] : this.chosenAssertions(kind.name, entity.nodeId, field, entity.lang).filter(row => row.id === chosen.id);
    }).sort((a, b) => a.recordedSequence === b.recordedSequence ? byCodePoint(a.id, b.id) : a.recordedSequence > b.recordedSequence ? -1 : 1);
    for (const assertion of selected) {
      const evidence = await this.assertionEvidence(assertion);
      const first = evidence[0];
      if (first === undefined) continue;
      // The place a value was read is the file and the line the locator names, and the revision it was read at
      // (ALX-3016): a content digest is the store's own id for the text, never the reader's name for the place.
      const place = readablePlace(first.locator);
      if (place !== null) return place;
      const row = await this.metadataEntityRow(first.uid);
      const target = row === null ? undefined : this.entityFromRow(row, entity.lang);
      if (target !== undefined) return await this.labelOf(target);
    }
    return null;
  }

  private async trailOf(entity: EntityValue): Promise<EntityValue[]> {
    const chain: EntityValue[] = [];
    const seen = new Set([entity.nodeId]);
    let current = entity;
    for (let depth = 0; depth < MAX_TRAIL_ROWS; depth += 1) {
      const declaration = this.manifest.kinds.get(current.kind);
      const parent = declaration?.keyEdges?.[0];
      if (parent === undefined) break;
      const edge = this.published.edges.find(edge => edge.name === parent.edge);
      if (edge === undefined) break;
      const connection = await this.relation(current, edge, parent.direction, { first: 1 }) as { edges: { node: EdgeRow }[] };
      const next = connection.edges[0]?.node.node;
      if (next === undefined || seen.has(next.nodeId)) break;
      chain.push(next);
      seen.add(next.nodeId);
      current = next;
    }
    return chain.reverse();
  }

  private resolutionAssertionIds: readonly string[] = [];
  private hasMerges=false;
  private async readContextLayers(): Promise<void> {
    await withSpan('graph.context.layers', {}, async () => {
      this.hasMerges = (await this.tx.query<{ present: boolean }>(`SELECT ${vertexKindPresentSql('system.merge')} AS present`)).rows[0]!.present;
      const layers = await contextLayers(this.tx, String(this.contexts[0]));
      this.contexts = layers.map(layer => Number(layer.id));
      this.contextRecordedThrough = Object.fromEntries(layers.map(layer => [Number(layer.id), layer.recordedThrough]));
    });
  }

  private async contextLayers(): Promise<void> {
    await this.prepareSourceRead();
    this.disputeSlots = await this.readDisputeSlots();
    this.resolutionAssertionIds = resolvedAssertions(this.disputeSlots);
  }

  private async readDisputeSlots(scope?: DisputeSlotScope): Promise<readonly DisputeSlot[]> {
    return await listDisputeSlots(this.tx, this.readContract, {
      validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough,
    }, scope);
  }

  private effectiveEdges():string {
    if(!this.hasMerges)return 'edge';
    return `graph_effective_edges(${this.contexts[0]},'${this.validAt}'::timestamptz,'${this.recordedAt}'::timestamptz)`;
  }
  private canonicalNode(id:string):string {
    if(!this.hasMerges)return id;
    return `graph_merge_target(${id},${this.contexts[0]},'${this.validAt.replaceAll("'", "''")}'::timestamptz,'${this.recordedAt.replaceAll("'", "''")}'::timestamptz)`;
  }
  private active(sort: 'vertex' | 'edge', alias: string, kinds?: ReadonlySet<string>, resolvedAssertionIds = this.resolutionAssertionIds): string {
    const names = this.readContract[sort].map(kind => kind.name).filter(name => kinds === undefined || kinds.has(name));
    return (sort==='vertex'&&this.hasMerges?`${this.canonicalNode(alias+'.id')}=${alias}.id AND `:'')+activeExistenceSql(sort, alias, names, { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, resolvedAssertionIds, projectMergedSubjects: this.hasMerges }, sort === 'edge' ? this.structuralRelations : []);
  }
  /**
   * The same active subjects as one set (decision 0039, item 25): a whole kind's membership is decided in one pass
   * instead of a correlated existence test for every candidate row. A reader joins it on the subject's id.
   */
  private activeSet(sort: 'vertex' | 'edge', kinds?: ReadonlySet<string>, structuralSubjects = kinds === undefined || kinds.has('system.assertion'), edgeCandidates?: string, vertexCandidates?: string): string {
    const names = this.readContract[sort].map(kind => kind.name).filter(name => kinds === undefined || kinds.has(name));
    return activeSubjectsSql(sort, names, { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, resolvedAssertionIds: this.resolutionAssertionIds, projectMergedSubjects: this.hasMerges, structuralSubjects, ...(edgeCandidates === undefined ? {} : {edgeCandidates}), ...(vertexCandidates === undefined ? {} : {vertexCandidates}) }, sort === 'edge' ? this.structuralRelations : []);
  }
  private readonly memberIds = new Map<string, Promise<readonly string[] | undefined>>();

  /** Share small membership sets among a connection, its facets and counts in this read snapshot. */
  private async memberSet(kind: string, sql: Sql): Promise<string> {
    const active = this.activeSet('vertex', new Set([kind]));
    if (this.hasMerges) return active;
    const limit = 8192;
    let pending = this.memberIds.get(kind);
    if (pending === undefined) {
      pending = withSpan('graph.membership', {}, async () => {
        const { rows } = await this.tx.query<{ fits: boolean; id: string | null }>(`
          WITH size AS MATERIALIZED (
            SELECT NOT EXISTS (
              SELECT 1 FROM node WHERE entity_id=(SELECT id FROM entity WHERE name=$1)
              OFFSET ${limit} LIMIT 1
            ) AS fits
          )
          SELECT size.fits, member.id FROM size LEFT JOIN LATERAL (
            SELECT subject_id::text AS id FROM (${active}) active WHERE size.fits OFFSET 0
          ) member ON TRUE`, [kind]);
        return rows[0]?.fits ? rows.flatMap(row => row.id === null ? [] : [row.id]) : undefined;
      });
      this.memberIds.set(kind, pending);
    }
    const ids = await pending;
    return ids === undefined ? active : `SELECT unnest(${sql.param(ids, '::bigint[]')}) AS subject_id`;
  }

  /** A merged read answers only the entities that are their own canonical target, exactly as `active` states it. */
  private canonicalAlias(alias: string): string {
    return this.hasMerges ? ` AND ${this.canonicalNode(alias+'.id')}=${alias}.id` : '';
  }

  /** Resolve a requested UUID with the same snapshot and merge selection as the GraphQL entity read. */
  async developmentSubject(uid: string): Promise<DevelopmentNode | undefined> {
    await this.developmentSnapshot();
    const row = await this.metadataEntityRow(uid);
    return row === null ? undefined : { id: String(row['node_id']), uid: String(row['uid']), kind: String(row['entity']) };
  }

  private taskKindsPresent: Promise<Set<string>> | undefined;
  private taskRelationsPresent: Promise<Set<string>> | undefined;

  private taskKinds(): Promise<Set<string>> {
    // A catalogue can have hundreds of empty kinds. Leave their assertion
    // tables out of the UID and relation membership selectors.
    return this.taskKindsPresent ??= this.kindsWithRecords(this.readContract.vertex.map(kind => kind.name));
  }

  /** Resolve exact references using the same active identities as the reader. */
  async taskEntity(ref: ReadRef, depth = 0): Promise<EntityValue | 'invalid' | 'unknown' | 'ambiguous' | undefined> {
    await this.developmentSnapshot();
    if ('uid' in ref) {
      const row = await this.metadataEntityRow(ref.uid, await this.taskKinds());
      return row === null || row['uid'] !== ref.uid ? undefined : this.taskEntityRow(row);
    }
    const kind = this.declaredContract.vertex.find(held => held.name === ref.kind);
    if (kind === undefined) return 'unknown';
    const roles = kind.keyEdges ?? [];
    if (depth >= 32 || Object.keys(ref.key).length !== kind.key.length ||
      kind.key.some(name => !Object.hasOwn(ref.key, name) || !fits(kind.fields.find(field => field.name === name)!, ref.key[name])) ||
      Object.keys(ref.keyEdges ?? {}).length !== roles.length ||
      roles.some(role => !Object.hasOwn(ref.keyEdges ?? {}, role.role))) return 'invalid';
    if (kind.key.length === 0 && roles.length === 0) return 'invalid';
    if (!(await this.taskKinds()).has(kind.name)) return undefined;

    const parents = await Promise.all(roles.map(role => this.taskEntity(ref.keyEdges![role.role]!, depth + 1)));
    for (const parent of parents) if (parent === undefined || typeof parent === 'string') return parent;
    const rows = await this.taskNaturalRows(kind, ref.key, parents as EntityValue[]);
    return rows.length > 1 ? 'ambiguous' : rows[0] === undefined ? undefined : this.taskEntityRow(rows[0]);
  }

  private taskNaturalQueue: ((sql: Sql, index: number) => string)[] = [];
  private taskNaturalFlush: Promise<Record<string, unknown>[][]> | undefined;
  private readonly taskNaturalCache = new Map<string, Promise<Record<string, unknown>[]>>();

  private taskNaturalRows(kind: VertexContract, key: Readonly<Record<string, unknown>>, parents: readonly EntityValue[]) {
    const identity = JSON.stringify([kind.name, kind.key.map(field => key[field]), parents.map(parent => parent.nodeId)]);
    const held = this.taskNaturalCache.get(identity);
    if (held !== undefined) return held;
    const index = this.taskNaturalQueue.length;
    this.taskNaturalQueue.push((sql, slot) => {
      const filters = (kind.keyEdges ?? []).map((role, index) => {
        const side = role.direction === 'from' ? 'from_node' : 'to_node';
        const other = role.direction === 'from' ? 'to_node' : 'from_node';
        return `EXISTS (SELECT 1 FROM edge e JOIN entity ek ON ek.id=e.entity_id
          WHERE e.${side}=alias.id AND ${this.canonicalNode('e.'+other)}=${sql.param(parents[index]!.nodeId, '::bigint')}
          AND ek.name=${sql.param(role.edge, '::text')} AND ${this.active('edge', 'e', new Set([role.edge]))})`;
      });
      return `(SELECT DISTINCT ${slot} AS batch_slot, n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity
        FROM node alias JOIN node n ON n.id=${this.canonicalNode('alias.id')} JOIN entity en ON en.id=alias.entity_id
        WHERE en.name=${sql.param(kind.name, '::text')} AND alias.key=${sql.param(JSON.stringify(key), '::jsonb')}
        AND ${this.active('vertex', 'n', new Set([kind.name]))}${filters.map(filter => ` AND ${filter}`).join('')} LIMIT 2)`;
    });
    this.taskNaturalFlush ??= scheduled(async () => {
      const pending = this.taskNaturalQueue;
      this.taskNaturalQueue = [];
      this.taskNaturalFlush = undefined;
      const sql = new Sql();
      const statements = pending.map((query, index) => query(sql, index));
      const { rows } = await withSpan('graph.task.entity', {}, () => this.tx.query<Record<string, unknown>>(
        statements.join(' UNION ALL '), sql.params));
      const batches = pending.map((): Record<string, unknown>[] => []);
      for (const row of rows) batches[Number(row['batch_slot'])]!.push(row);
      return batches;
    });
    const result = this.taskNaturalFlush.then(batches => batches[index]!);
    this.taskNaturalCache.set(identity, result);
    return result;
  }

  private async taskEntityRow(row: Record<string, unknown>): Promise<EntityValue | undefined> {
    if (!this.published.kinds.some(kind => kind.name === row['entity'])) return undefined;
    if (row['entity'] !== 'manifest.kind') return this.entityFromRow(row);
    const entry = await this.catalogueEntry({
      nodeId: String(row['node_id']), uid: String(row['uid']), name: String((row['key'] as { name: string }).name),
    });
    return { ...this.catalogueEntityValue(entry, undefined), kind: 'manifest.kind' };
  }

  /** Read active identities across the supplied kinds in one snapshot. */
  async taskEntities(kinds: readonly string[]): Promise<EntityValue[]> {
    await this.developmentSnapshot();
    const present = await this.kindsWithRecords(kinds);
    const wanted = new Set(kinds.filter(kind => present.has(kind)));
    if (wanted.size === 0) return [];
    const query = [
      'WITH active AS (' + this.activeSet('vertex', wanted) + ')',
      'SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity',
      'FROM node n JOIN entity en ON en.id = n.entity_id JOIN active ON active.subject_id = n.id',
      'WHERE en.name = ANY($1::text[])' + this.canonicalAlias('n'),
    ].join(' ');
    const { rows } = await withSpan('graph.task.entities', {}, () =>
      this.tx.query<Record<string, unknown>>(query, [[...wanted]]));
    return rows.flatMap(row => {
      const entity = this.entityFromRow(row);
      return entity === undefined ? [] : [entity];
    });
  }

  async taskParentBatch(entities: readonly Pick<EntityValue, 'nodeId' | 'kind'>[]) {
    const requests: TaskLinkRequest[] = [];
    const roles = entities.map(entity => (this.declaredContract.vertex.find(kind => kind.name === entity.kind)?.keyEdges ?? []).map(role => {
      const index = requests.length;
      requests.push({ nodeId: entity.nodeId, side: role.direction, kinds: [role.edge], limit: 1 });
      return { role: role.role, index };
    }));
    const links = await this.taskLinkBatch(requests);
    return roles.map(group => group.map(({ role, index }) => ({ role, parent: links[index]?.[0]?.other })));
  }

  async taskIdentities(entities: readonly EntityValue[]) {
    const parents = await this.taskParentBatch(entities);
    return entities.map((entity, index) => {
      const roles = parents[index]!;
      return {
        kind: entity.kind, key: entity.key,
        ...(roles.length === 0 ? {} : { keyEdges: Object.fromEntries(roles.flatMap(({ role, parent }) => parent === undefined ? [] : [[role, { uid: parent.uid }]])) }),
      };
    });
  }

  /**
   * The immutable content one target retains (ADR 0042 R3): the selected opinion of its declared content field, read from
   * the graph's own assertions. A published catalogue hides that field from ordinary reads — its value is the content a
   * citation stands on, not graph text a caller edits — so a proof of evidence reads it here, bounded to one target and
   * one field, with no support chains walked.
   */
  async taskImmutableContent(target: EntityValue, contentField: string): Promise<string | undefined> {
    const rows = await loadAssertions(this.tx, 'vertex', target.kind, [contentField], [Number(target.nodeId)],
      { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, projectMergedSubjects: this.hasMerges, resolvedAssertionIds: this.resolutionAssertionIds });
    const selection = this.selection(rows.filter(row => row.property === contentField));
    return selection.contested || selection.selected === null || typeof selection.selected.value !== 'string'
      ? undefined : selection.selected.value;
  }

  async taskFields(entity: EntityValue, wanted?: readonly (string | undefined)[]) {
    const declared = this.published.kinds.find(kind => kind.name === entity.kind)?.fields ?? [];
    const fields = wanted === undefined ? declared : declared.filter(field => wanted.includes(field.name));
    if (fields.length === 0) return [];
    await this.ensureFields(entity.kind, entity.nodeId, fields.map(field => field.name));
    return [...fields].sort((a, b) => byCodePoint(a.name, b.name)).map(field => ({
      field,
      ...this.selection(this.chosenAssertions(entity.kind, entity.nodeId, field, entity.lang)),
    }));
  }

  taskLabel(entity: EntityValue): Promise<string> {
    return this.labelOf(entity);
  }

  /** Batch bounded, ordered link windows without pulling preceding pages out of storage. */
  async taskLinkBatch(requests: readonly TaskLinkRequest[]) {
    type Link = {
      kind: string; uid: string; direction: 'out' | 'in'; discriminator?: string;
      other: { nodeId: string; uid: string; kind: string; key: Record<string, unknown> };
    };
    const batches = requests.map((): Link[] => []);
    if (requests.length === 0) return batches;
    await this.developmentSnapshot();
    const [present, relations] = await Promise.all([
      this.taskKinds(), this.taskRelationsPresent ??= this.kindsWithRecords(this.visibleRelations, 'edge'),
    ]);
    const windows = requests.map(({ nodeId, side, kinds = this.visibleRelations, limit, after }, index) => ({
      index, node_id: nodeId, side, kinds: kinds.filter(kind => relations.has(kind)), take: limit,
      after_kind: after?.kind, after_uid: after?.uid,
    })).filter(window => window.kinds.length > 0);
    if (windows.length === 0) return batches;
    const selected = new Set(windows.flatMap(window => window.kinds));
    const select = (side: 'from' | 'to') => {
      const far = side === 'from' ? 'to_node' : 'from_node';
      return `SELECT w.index, linked.* FROM windows w CROSS JOIN LATERAL (
        SELECT e.uid AS edge, ek.name AS kind, e.discriminator, n.id::text AS node_id, n.uid::text AS uid, nk.name AS entity, n.key
        FROM ${this.effectiveEdges()} e JOIN entity ek ON ek.id=e.entity_id
        JOIN node n ON n.id=e.${far} JOIN entity nk ON nk.id=n.entity_id
        WHERE e.${side}_node=w.node_id AND ek.name=ANY(w.kinds) AND nk.name=ANY($2::text[])
        AND (w.after_kind IS NULL OR (ek.name COLLATE "C", e.uid) > (w.after_kind COLLATE "C", w.after_uid))
        AND ${this.active('edge', 'e', selected)} AND ${this.active('vertex', 'n', present)}
        ORDER BY ek.name COLLATE "C", e.uid LIMIT w.take
      ) linked WHERE w.side='${side}'`;
    };
    const { rows } = await withSpan('graph.task.links', {}, () => this.tx.query<{
      index: number; edge: string; kind: string; discriminator: string; node_id: string; uid: string; entity: string; key: Record<string, unknown>;
    }>(`WITH windows AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS w(index int, node_id bigint, side text, kinds text[], take int, after_kind text, after_uid uuid)
    ) SELECT links.* FROM (${select('from')} UNION ALL ${select('to')}) links
      ORDER BY links.index, links.kind COLLATE "C", links.edge`,
    [JSON.stringify(windows), this.published.kinds.map(kind => kind.name)]));
    for (const row of rows) batches[row.index]!.push({
      kind: row.kind, uid: row.edge, direction: requests[row.index]!.side === 'from' ? 'out' : 'in',
      other: { nodeId: row.node_id, uid: row.uid, kind: row.entity, key: row.key },
      ...(this.declaredContract.edge.some(edge => edge.name === row.kind && edge.repeats) ? { discriminator: row.discriminator } : {}),
    });
    return batches;
  }

  async taskEvidenceWindow(assertions: readonly StoredAssertion[], skip: number, limit: number) {
    if (assertions.length === 0) return [];
    const { rows } = await withSpan('graph.task.evidence', {}, () => this.tx.query<{
      position: string; uid: string; discriminator: string; support_edge_id: string | null;
    }>(`SELECT requested.position, linked.* FROM unnest($1::uuid[]) WITH ORDINALITY AS requested(uid, position)
      JOIN node assertion ON assertion.uid=requested.uid
      CROSS JOIN LATERAL (
        SELECT target.uid::text AS uid, lineage.discriminator, lineage.uid AS edge, lineage.support_edge_id::text AS support_edge_id
        FROM edge lineage
        JOIN entity kind ON kind.id=lineage.entity_id AND kind.name='system.assertion-evidence'
        JOIN node target ON target.id=lineage.to_node
        WHERE lineage.from_node=assertion.id
        ORDER BY lineage.discriminator COLLATE "C", lineage.uid
        OFFSET CASE WHEN requested.position=1 THEN $2::int ELSE 0 END LIMIT $3::int
      ) linked ORDER BY requested.position, linked.discriminator COLLATE "C", linked.edge LIMIT $3::int`,
    [assertions.map(row => row.id), skip, limit]));
    const evidence = rows.map(row => {
      // The position the caller asked by is this window's own: the discriminator's index is the write's evidence
      // entry number, and spreading it here let a second entry answer for a candidate the window never held.
      const { relation, locator } = JSON.parse(row.discriminator) as { relation: string; locator: Record<string, unknown> };
      return { index: Number(row.position) - 1, uid: row.uid, relation, locator, supportEdgeId: row.support_edge_id };
    });
    const states = await readEvidenceStates(this.tx, this.readContract, evidence.map(link => ({
      targetUid: link.uid, locator: link.locator, assertion: assertions[link.index]!, supportEdgeId: link.supportEdgeId,
    })), { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough },
    evidenceSupportRoles(this.manifest.semanticBindings));
    const present = await this.taskKinds();
    return await Promise.all(evidence.map(async (link, index) => {
      const target = await this.metadataEntityRow(link.uid, present);
      const { historicalValidity, currentApplicability, availability } = states[index]!;
      const state = { historicalValidity, currentApplicability, availability };
      const item = target?.['uid'] !== link.uid
        ? { relation: link.relation, state: { ...state, availability: 'unavailable' } }
        : { target: { uid: link.uid }, relation: link.relation, locator: link.locator, state };
      return { index: link.index, item };
    }));
  }

  /** Resolve pinned source coordinates in the snapshot, before the caller opens the Git object. */
  async taskFile(entity: EntityValue, publishedPin: boolean) {
    const roles = resolveFileText(this.manifest);
    if (entity.kind !== roles.kind || roles.parent === undefined) return undefined;
    const [fields, [links = []]] = await Promise.all([
      this.taskFields(entity, [roles.path, roles.blob, roles.mode, roles.removedAt]), this.taskLinkBatch([{ nodeId: entity.nodeId, side: roles.parent.direction, kinds: [roles.parent.edge], limit: 2 }]),
    ]);
    const field = (name: string | undefined) => fields.find(held => held.field.name === name);
    const value = (name: string | undefined) => {
      const held = field(name);
      return held?.contested ? undefined : held?.selected?.value ?? entity.key[name ?? ''];
    };
    const path = value(roles.path);
    const blob = value(roles.blob);
    const parent = links.length === 1 ? links[0]?.other : undefined;
    const repository = fileRepositoryOf(roles, parent === undefined ? {} : { [roles.parent.role]: parent });
    if (repository === undefined || typeof path !== 'string' || typeof blob !== 'string' ||
      !visibleSourcePath(path, roles.exclusions) || ['120000', '160000'].includes(String(value(roles.mode))) ||
      value(roles.removedAt) != null) return undefined;
    if (!publishedPin) return { repository, path, blob };
    const repoRole = this.manifest.semanticBindings?.get('repository');
    const commitRole = this.manifest.semanticBindings?.get('commit');
    const asIs = repoRole?.edges?.['asIs'];
    if (parent === undefined || parent.kind !== repoRole?.kind || asIs === undefined || commitRole === undefined) return undefined;
    const [pins] = await this.taskLinkBatch([{ nodeId: parent.nodeId, side: asIs.direction, kinds: [asIs.kind], limit: 2 }]);
    const pin = pins?.length === 1 ? pins[0]?.other : undefined;
    if (pin === undefined || pin.kind !== commitRole.kind) return undefined;
    const commit = pin.key[commitRole.fields['hash'] ?? ''];
    return typeof commit === 'string' && commit.length === 40 && [...commit].every(point => '0123456789abcdef'.includes(point))
      ? { repository, path, blob, commit } : undefined;
  }

  private async developmentSnapshot(): Promise<void> {
    this.layersReady ??= this.contextLayers();
    await this.layersReady;
  }

  /** Read one layer, matching the catalogue routes on both ends before selecting representative edges. */
  async developmentAdjacency(
    steps: readonly DevelopmentStep[], subject: string, retained: readonly string[], remaining: number,
  ): Promise<readonly { step: number; node: DevelopmentNode; link: DevelopmentLink }[]> {
    if (steps.length === 0) return [];
    const edgeKinds = new Set(steps.map(step => step.edge));
    const otherKinds = new Set(steps.flatMap(step => step.kinds));
    const side = (side: 'from' | 'to') => {
      const other = side === 'from' ? 'to' : 'from';
      return `SELECT s.step, s.phase, e.id, e.uid, en.name AS kind, e.${other}_node AS other_id, s.kinds,
          e.from_node AS projected_from, e.to_node AS projected_to
        FROM steps s JOIN entity en ON en.name=s.edge
        JOIN ${this.effectiveEdges()} e ON e.entity_id=en.id AND e.${side}_node=s.near
        WHERE s.side='${side}' AND ${this.active('edge', 'e', edgeKinds)}`;
    };
    const { rows } = await withSpan('graph.development.adjacency', {}, async () => await this.tx.query<{
      step: number; edge_id: string; edge_uid: string; edge_kind: string; from_uid: string; to_uid: string;
      projected_from_uid: string; projected_to_uid: string; node_id: string; uid: string; kind: string;
    }>(`WITH steps AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS s(step int, near bigint, edge text, side text, kinds text[], phase text)
    ), adjacent AS (${side('from')} UNION ALL ${side('to')}),
    chosen AS (
      SELECT DISTINCT ON (s.phase, n.id) s.step, s.id, s.uid AS edge_uid, s.kind AS edge_kind, n.id AS node_id, n.uid, en.name AS kind,
        n.id=ANY($3::bigint[]) AS retained, s.projected_from, s.projected_to
      FROM adjacent s JOIN node n ON n.id=s.other_id JOIN entity en ON en.id=n.entity_id AND en.name=ANY(s.kinds)
      WHERE n.id<>$2::bigint AND ${this.active('vertex', 'n', otherKinds)}
      ORDER BY s.phase, n.id, s.kind COLLATE "C", s.uid, s.step
    ), ranked AS (
      SELECT *, dense_rank() OVER (PARTITION BY retained ORDER BY kind COLLATE "C", uid) AS target_rank FROM chosen
    )
    SELECT c.step, c.id::text AS edge_id, c.edge_uid::text, c.edge_kind, src.uid::text AS from_uid, dst.uid::text AS to_uid,
      projected_src.uid::text AS projected_from_uid, projected_dst.uid::text AS projected_to_uid, c.node_id::text, c.uid::text, c.kind
    FROM ranked c JOIN edge e ON e.id=c.id JOIN node src ON src.id=e.from_node JOIN node dst ON dst.id=e.to_node
    JOIN node projected_src ON projected_src.id=c.projected_from JOIN node projected_dst ON projected_dst.id=c.projected_to
    WHERE c.retained OR c.target_rank<=$4::int`,
    [JSON.stringify(steps.map((step, index) => ({ ...step, step: index }))), subject, retained, remaining + 1]));
    return rows.map(row => ({
      step: row.step, node: { id: row.node_id, uid: row.uid, kind: row.kind },
      link: { id: row.edge_id, uid: row.edge_uid, kind: row.edge_kind, from: row.from_uid, to: row.to_uid,
        ...(row.from_uid === row.projected_from_uid && row.to_uid === row.projected_to_uid ? {} : {
          projectedEnds: { from: row.projected_from_uid, to: row.projected_to_uid },
        }) },
    }));
  }

  /** The typed value tables can nominate candidates without deciding which opinion wins. */
  private searchCandidatesSql(
    fields: readonly { kind: string; property: string; is_key: boolean }[],
    sql: Sql,
    predicate: (index: number) => string,
  ): string {
    const matches = fields.map((field, index) => `SELECT v.assertion_id, v.value::text AS value,
      ${sql.param(field.kind, '::text')} AS kind, ${sql.param(field.property, '::text')} AS property, ${field.is_key} AS is_key
      FROM "${assertionValueTableName(field.kind, 'vertex', field.property)}" v WHERE ${predicate(index)}`);
    const subject = this.hasMerges
      ? `CASE WHEN m.is_key THEN link.to_node ELSE graph_assertion_target(link.to_node,m.assertion_id,${this.contexts[0]},${sql.param(this.validAt, '::timestamptz')},${sql.param(this.recordedAt, '::timestamptz')}) END`
      : 'link.to_node';
    return `SELECT m.*, ${subject} AS subject_id
      FROM (${matches.join(' UNION ALL ')}) m
      CROSS JOIN LATERAL (
        SELECT e.to_node FROM assertion_vertex_subject attachment
        JOIN edge e ON e.id=attachment.subject_edge_id WHERE attachment.assertion_id=m.assertion_id OFFSET 0
      ) link`;
  }

  private developmentNames(kind: PublishedKind): { labels: readonly PublishedField[]; synonyms?: PublishedField } {
    const declared = this.manifest.kinds.get(kind.name);
    const naming = declared?.naming;
    const field = (name: string | undefined) => kind.fields.find(field => field.name === name);
    const synonyms = declared === undefined ? undefined : field(synonymFieldOf(declared, this.manifest.valueTypes));
    const labels = naming === undefined
      ? [...new Set([field(declared?.title), ...kind.key.map(field).filter(key => key !== undefined && (key.type === 'text' || declared?.fields?.find(f => f.name === key.name)?.valueType === 'path'))])]
      : [field(naming.label)];
    return { labels: labels.filter(label => label !== undefined), synonyms };
  }

  /** The catalogue's published entries can answer a search for a kind's name or definition. */
  async developmentCatalogueMatches(text: string) {
    const needle = text.toLowerCase();
    const { byName } = await this.catalogueData();
    return [...byName.values()].flatMap(entry => {
      const label = this.catalogueTitle(entry, undefined);
      const definition = this.catalogueDefinition(entry, undefined) ?? '';
      const words = label.toLowerCase();
      if (words === needle) return [{ uid: entry.uid, label, preview: label, rank: 0 }];
      if (words.startsWith(needle)) return [{ uid: entry.uid, label, preview: label, rank: 1 }];
      if (words.includes(needle)) return [{ uid: entry.uid, label, preview: label, rank: 2 }];
      if (definition.toLowerCase().includes(needle)) return [{ uid: entry.uid, label, preview: definition, rank: 3 }];
      return [];
    });
  }

  /** Filter and order visible names in SQL. Only the requested page and one overflow row leave PostgreSQL. */
  async developmentMatches(text: string, wanted: readonly string[] | undefined, limit: number, page?: { readonly offset: number; readonly pathOnly?: boolean; readonly pathSuffix?: string | undefined }): Promise<readonly (DevelopmentMatch & { readonly total?: number; readonly line?: number })[]> {
    await this.developmentSnapshot();
    const available = new Map(this.published.kinds.map(kind => [kind.name, kind]));
    for (const [index, kind] of (wanted ?? []).entries()) {
      if (!available.has(kind)) throw new GraphRefusal(`/kinds/${index}`, 'declared kind', kind);
    }
    const sql = new Sql();
    const needle = sql.param(text, '::text');
    const folded = (value: string) => `casefold(${value} COLLATE pg_catalog.pg_unicode_fast)`;
    const position = (value: string) => `strpos(${folded(value)}, ${folded(needle)})`;
    const contains = (value: string) => `${position(value)} > 0`;
    const suffix = page?.pathOnly === true && page.pathSuffix !== undefined ? sql.param(page.pathSuffix, '::text') : undefined;
    const matches = (value: string) => suffix === undefined ? contains(value)
      : `${contains(value)} AND right(${folded(value)}, length(${folded(suffix)}))=${folded(suffix)}`;
    const present = page === undefined ? undefined : await this.kindsWithRecords(wanted ?? [...available.keys()]);
    const file = resolveFileText(this.manifest);
    const fileBinding = this.manifest.semanticBindings?.get('file');
    const formField = fileBinding?.kind === file.kind ? fileBinding.fields['form'] : undefined;
    const fields = [...new Set(wanted ?? available.keys())].flatMap(name => {
      const kind = available.get(name)!;
      if (present !== undefined && !present.has(name)) return [];
      const names = this.developmentNames(kind);
      const path = page !== undefined && file.kind === name ? kind.fields.find(field => field.name === file.path) : undefined;
      const form = page !== undefined && file.kind === name ? kind.fields.find(field => field.name === formField) : undefined;
      const declaration = this.manifest.kinds.get(name);
      const pathFields = page === undefined ? [] : (declaration?.fields ?? [])
        .filter(field => field.valueType === 'path').map(field => field.name);
      const paths = kind.fields.filter(field => pathFields.includes(field.name) && kind.key.includes(field.name));
      const labels = [...new Set([...names.labels, ...paths, ...(path === undefined ? [] : [path])])];
      const synonyms = names.synonyms;
      const fieldOf = (field: PublishedField, priority: number | null) => ({
        kind: name, property: field.name, priority, is_key: kind.key.includes(field.name), is_path: field === path || pathFields.includes(field.name), localized: field.type === 'text',
      });
      const formMetadata = form === undefined || labels.includes(form) || synonyms === form ? [] : [fieldOf(form, -2)];
      if (page?.pathOnly === true) return path === undefined ? [] : [fieldOf(path, 0), ...formMetadata];
      const body = page === undefined ? [] : kind.fields.filter(field => field.type === 'text' && field !== form &&
        !labels.includes(field) && field.name !== this.manifest.kinds.get(name)?.evidence?.contentField);
      return [...labels.map(fieldOf), ...(synonyms === undefined ? [] : [fieldOf(synonyms, null)]), ...body.map(field => fieldOf(field, -1)), ...formMetadata];
    });
    if (fields.length === 0) return [];
    const names = new Set(fields.map(field => field.kind));
    const kinds = sql.param([...names], '::text[]');
    const properties = sql.param(JSON.stringify(fields), '::jsonb');
    const lang = sql.param(this.lang, '::text');
    const fallback = sql.param(this.fallbackLang, '::text');
    const selector = { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts,
      contextRecordedThrough: this.contextRecordedThrough, projectMergedSubjects: this.hasMerges, resolvedAssertionIds: this.resolutionAssertionIds, currentValues: true };
    const context = sql.param(this.contexts, '::bigint[]');
    const recorded = sql.param(this.recordedAt, '::timestamptz');
    // Project each relevant assertion once, before the active-candidate join. Natural keys belong to their stored node.
    const subject = this.hasMerges
      ? `CASE WHEN f.is_key THEN n.id ELSE graph_assertion_target(n.id, a.assertion_id, ${sql.param(this.contexts[0], '::bigint')}, ${sql.param(this.validAt, '::timestamptz')}, ${recorded}) END`
      : 'n.id';
    const selection = assertionSelectionSql(
      'SELECT p.* FROM projected p JOIN active_vertices n ON n.id=p.subject_id', selector, value => sql.param(value, ''),
    );
    const values = fields.map(field => {
      const table = assertionValueTableName(field.kind, 'vertex', field.property);
      const typed = field.priority === null ? 'NULL::text AS label, v.value::jsonb AS synonyms' : "NULLIF(v.value::text, '') AS label, NULL::jsonb AS synonyms";
      return `SELECT p.subject_id, p.original_subject_id, p.property, p.id, p.priority, p.is_path, ${typed}
        FROM preferred p JOIN "${table}" v USING (assertion_id)
        WHERE p.kind=${sql.param(field.kind, '::text')} AND p.property=${sql.param(field.property, '::text')}`;
    });
    const matching = page === undefined ? undefined : this.searchCandidatesSql(fields, sql, index => {
      if (fields[index]!.priority === -2) return 'FALSE';
      if (fields[index]!.priority !== null) return matches('v.value::text');
      return `EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.value::jsonb)='array' THEN v.value::jsonb END) synonym(value)
        WHERE ${contains('synonym.value')}
      )`;
    });
    const active = this.activeSet('vertex', names, names.has('system.assertion'), undefined,
      matching === undefined ? undefined : 'SELECT subject_id FROM candidates');
    const narrow = matching === undefined || this.hasMerges ? '' : 'JOIN active_vertices candidate ON candidate.id=n.id';
    const attachments = narrow === ''
      ? `JOIN edge subject_edge ON subject_edge.to_node=n.id AND subject_edge.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
         JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject_edge.id
         JOIN assertion a ON a.assertion_id=attachment.assertion_id AND a.property=f.property`
      : `CROSS JOIN LATERAL (
          SELECT header.* FROM edge subject_edge
          JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject_edge.id
          JOIN assertion header ON header.assertion_id=attachment.assertion_id
          WHERE subject_edge.to_node=n.id AND subject_edge.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
            AND header.property=f.property OFFSET 0
        ) a`;
    const bound = sql.param(limit, '::int');
    const pageOffset = page === undefined ? '' : ` OFFSET ${sql.param(page.offset, '::int')}`;
    const taskMatches = `SELECT subject_id, property, id, label AS value, is_path,
        CASE WHEN priority = -1 THEN 4 WHEN ${folded('label')}=${folded(needle)} THEN 0
          WHEN ${position('label')}=1 THEN 1 ELSE 2 END AS rank
        FROM field_values WHERE priority >= -1 AND label IS NOT NULL AND ${matches('label')}
      UNION ALL
      SELECT subject_id, property, id, value, false, 3 AS rank FROM aliases`;
    const forms = fileBinding?.values?.['form'];
    const priority = fields.some(field => field.priority === -2) && forms !== undefined
      ? `CASE form.label WHEN ${sql.param(forms['text'] ?? null, '::text')} THEN 0
          WHEN ${sql.param(forms['binary'] ?? null, '::text')} THEN 2 ELSE 1 END` : '1';
    const taskResult = `SELECT n.id::text, n.uid::text, n.kind, coalesce(l.label, n.uid::text) AS label, l.id AS label_assertion,
        hit.id AS match_assertion, hit.property AS match_field, hit.rank AS match_rank,
        CASE WHEN hit.is_path THEN hit.value END AS match_path,
        CASE WHEN hit.is_path THEN length(hit.value) - length(replace(hit.value, '/', '')) ELSE 0 END AS path_depth,
        ${priority} AS file_priority,
        left(split_part(hit.value, chr(10), 1 + length(prefix.text) - length(replace(prefix.text, chr(10), ''))), 240) AS match_value,
        1 + length(prefix.text) - length(replace(prefix.text, chr(10), '')) AS match_line,
        count(*) OVER()::int AS total
      FROM active_vertices n JOIN (
        SELECT DISTINCT ON(subject_id) * FROM (${taskMatches}) matches
        ORDER BY subject_id, rank, property COLLATE "C", id COLLATE "C"
      ) hit ON hit.subject_id=n.id LEFT JOIN labels l ON l.subject_id=n.id
      ${priority === '1' ? '' : 'LEFT JOIN field_values form ON form.subject_id=n.id AND form.priority=-2'}
      CROSS JOIN LATERAL (SELECT left(${folded('hit.value')}, greatest(${position('hit.value')} - 1, 0)) AS text) prefix
      ORDER BY hit.rank, file_priority, path_depth,
        (CASE WHEN hit.is_path THEN hit.value END) COLLATE "C" NULLS FIRST, n.kind COLLATE "C", n.uid LIMIT ${bound}${pageOffset}`;
    const { rows } = await withSpan('graph.development.search', {}, async () => await this.tx.query<{
      id: string; uid: string; kind: string; label: string; label_assertion: string | null;
      match_assertion: string; match_field: string; match_value: string; total?: number; match_line?: number; match_rank?: number; match_path?: string | null; file_priority?: number;
    }>(`WITH ${matching === undefined ? '' : `candidates AS MATERIALIZED (
      SELECT DISTINCT subject_id FROM (${matching}) matching
    ), `}active_vertices AS MATERIALIZED (
      SELECT n.id, n.uid, en.name AS kind FROM node n JOIN entity en ON en.id=n.entity_id
      ${matching === undefined ? '' : 'JOIN candidates ON candidates.subject_id=n.id'}
      WHERE (n.id IN (SELECT subject_id FROM (${active}) active)) IS TRUE
        AND en.name=ANY(${kinds})${this.canonicalAlias('n')}
    ), projected AS MATERIALIZED (
      SELECT 0 AS request_index, a.assertion_id, statement.uid::text AS id, n.id AS original_subject_id, ${subject} AS subject_id,
        f.kind, f.priority, f.is_path, a.property, a.context_id, a.language, a.operation, a.valid_from, a.valid_to, a.recorded_at, a.recorded_sequence,
        source.to_node AS source,
        CASE WHEN NOT f.localized OR a.language=${lang} THEN 0 WHEN a.language=${fallback} THEN 1 ELSE 2 END AS language_rank
      FROM jsonb_to_recordset(${properties}) AS f(kind text, property text, priority int, is_key boolean, is_path boolean, localized boolean)
      JOIN entity en ON en.name=f.kind JOIN node n ON n.entity_id=en.id
      ${narrow}
      ${attachments}
      JOIN node statement ON statement.id=a.assertion_id
      JOIN edge source ON source.from_node=a.assertion_id AND source.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
      WHERE a.context_id=ANY(${context}) AND a.recorded_at<=${recorded}
        AND (NOT f.localized OR a.language IS NULL OR a.language IN (${lang}, ${fallback}))
    ), preferred AS MATERIALIZED (
      SELECT DISTINCT ON (subject_id, property) subject_id, original_subject_id, property, assertion_id, id, kind, priority, is_path
      FROM (${selection}) selected WHERE selected.selected
      ORDER BY subject_id, property, language_rank, valid_from DESC, recorded_sequence DESC, id COLLATE "C" DESC
    ), field_values AS MATERIALIZED (
      ${values.join(' UNION ALL ')}
    ), labels AS (
      SELECT DISTINCT ON (subject_id) subject_id, original_subject_id, property, id, label, ${contains('label')} AS matches
      FROM field_values WHERE label IS NOT NULL AND priority>=0 ORDER BY subject_id, priority
    ), aliases AS (
      SELECT DISTINCT ON (v.subject_id) v.subject_id, v.property, v.id, s.value
      FROM field_values v
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.synonyms)='array' THEN v.synonyms END)
        WITH ORDINALITY s(value, position)
      WHERE ${contains('s.value')} ORDER BY v.subject_id, s.position
    )${page === undefined ? `, hits AS (
      SELECT n.id, n.uid, n.kind, coalesce(l.label, n.uid::text) AS label, l.id AS label_assertion,
        CASE WHEN preferred_label THEN l.id ELSE s.id END AS match_assertion,
        CASE WHEN preferred_label THEN l.property ELSE s.property END AS match_field,
        CASE WHEN preferred_label THEN 2 ELSE 3 END AS match_rank,
        CASE WHEN preferred_label THEN l.label ELSE s.value END AS match_value
      FROM active_vertices n LEFT JOIN labels l ON l.subject_id=n.id LEFT JOIN aliases s ON s.subject_id=n.id
      CROSS JOIN LATERAL (SELECT l.matches AND (s.id IS NULL OR l.original_subject_id=n.id) AS preferred_label) match
      WHERE l.matches OR s.id IS NOT NULL
    )
    SELECT id::text, uid::text, kind, label, label_assertion, match_assertion, match_field, match_value, match_rank FROM hits
    ORDER BY kind COLLATE "C", label COLLATE "C", uid LIMIT ${bound}` : taskResult}`, sql.params));
    return rows.map(row => ({
      node: { id: row.id, uid: row.uid, kind: row.kind }, label: row.label,
      labelAssertion: row.label_assertion, matchAssertion: row.match_assertion,
      match: { field: row.match_field, value: row.match_value },
      ...(row.match_rank == null ? {} : { rank: row.match_rank }),
      ...(row.match_path == null ? {} : { path: row.match_path }),
      ...(row.file_priority === undefined ? {} : { filePriority: row.file_priority }),
      total: row.total, line: row.match_line,
    }));
  }

  /** Hydrate the retained graph and its selected proof in one assertion batch. */
  async developmentProof(nodes: readonly DevelopmentNode[], links: readonly DevelopmentLink[], matches: readonly DevelopmentMatch[] = []) {
    const kindMap = new Map(this.published.kinds.map(kind => [kind.name, kind]));
    const groups = new Map<string, { sort: 'vertex' | 'edge'; kind: string; subjectIds: number[]; properties: Set<string> }>();
    for (const [sort, subjects] of [['vertex', nodes], ['edge', links]] as const) {
      for (const subject of subjects) {
        const key = `${sort}/${subject.kind}`;
        const group = groups.get(key) ?? { sort, kind: subject.kind, subjectIds: [], properties: new Set(['$exists']) };
        group.subjectIds.push(Number(subject.id));
        if (sort === 'vertex') {
          const kind = kindMap.get(subject.kind)!;
          const { labels, synonyms } = this.developmentNames(kind);
          for (const field of labels) group.properties.add(field.name);
          if (matches.length > 0 && synonyms !== undefined) group.properties.add(synonyms.name);
        }
        groups.set(key, group);
      }
    }
    const requests = [...groups.values()].map(group => ({
      ...group, properties: [...group.properties], keyProperties: kindMap.get(group.kind)?.key ?? [],
    }));
    const loaded = await loadAssertionsBatch(this.tx, requests, {
      validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough,
      projectMergedSubjects: this.hasMerges, resolvedAssertionIds: this.resolutionAssertionIds,
    });
    const bySubject = new Map<string, StoredAssertion[]>();
    for (const [index, request] of requests.entries()) {
      for (const row of loaded[index]!) {
        const key = `${request.sort}/${row.subjectId}`;
        const rows = bySubject.get(key) ?? [];
        rows.push(row);
        bySubject.set(key, rows);
      }
    }
    const matched = new Map(matches.map(hit => [hit.node.id, hit]));
    return {
      nodes: nodes.map(node => {
        const rows = bySubject.get(`vertex/${node.id}`) ?? [];
        const kind = kindMap.get(node.kind)!;
        const { labels } = this.developmentNames(kind);
        const selected = (property: string) => {
          const type = kind.fields.find(field => field.name === property)?.type;
          const relevant = rows.filter(row => row.property === property);
          return this.selection(type === undefined ? relevant : this.languageAssertions(relevant, type, this.lang)).selected;
        };
        const hit = matched.get(node.id);
        const name = hit === undefined
          ? labels.map(field => selected(field.name)).find(row => row !== null && row.value != null && row.value !== '')
          : rows.find(row => row.id === hit.labelAssertion);
        const assertions = new Map<string, StoredAssertion>();
        for (const row of [selected('$exists'), name, rows.find(row => row.id === hit?.matchAssertion)]) {
          if (row != null) assertions.set(row.id, row);
        }
        const words = this.manifest.kinds.get(node.kind)?.labels;
        return { uid: node.uid, kind: node.kind, kindLabel: words?.[this.lang]?.one ?? words?.[this.fallbackLang]?.one ?? node.kind,
          label: hit?.label ?? (name == null ? node.uid : String(name.value)), assertions: [...assertions.values()].map(developmentAssertion) };
      }),
      links: links.map((link): DevelopmentLinkProof => {
        const row = this.selection(bySubject.get(`edge/${link.id}`) ?? []).selected;
        const { uid, kind, from, to, projectedEnds } = link;
        return { uid, kind, from, to, ...(projectedEnds === undefined ? {} : { projectedEnds }), assertions: row === null ? [] : [developmentAssertion(row)] };
      }),
    };
  }

  private selection(rows: readonly StoredAssertion[], disputes = this.disputeSlots, resolutions = this.resolutionAssertionIds) {
    const selected = rows.find(row => row.selected) ?? null;
    const candidates = rows.filter(row => row.active);
    const ids = new Set(rows.map(row => row.id));
    const contested = disputes.some(slot => slot.dispute.state === 'OPEN' && slot.rows.some(row => ids.has(row.id)));
    const resolved = candidates.find(row => resolutions.includes(row.id));
    return { selected: resolved ?? selected, candidates, contested: resolved === undefined && contested };
  }

  private async contestedOf(entity: EntityValue): Promise<string[]> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined) return [];
    const fields = kind.fields;
    await this.ensureFields(kind.name, entity.nodeId, fields.map((field) => field.name));
    return fields.filter((field) => this.selection(this.chosenAssertions(kind.name, entity.nodeId, field, entity.lang)).contested).map((field) => fieldNameOf(field.name));
  }

  private async fieldRead(entity: EntityValue, field: PublishedField): Promise<{ value: unknown; count: number }> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined) return { value: null, count: 0 };
    await this.ensureFields(kind.name, entity.nodeId, [field.name]);
    const selected = this.selection(this.chosenAssertions(kind.name, entity.nodeId, field, entity.lang));
    return { value: selected.selected?.value ?? null, count: selected.candidates.length };
  }

  private async fieldAssertions(entity: EntityValue, field: PublishedField): Promise<unknown[]> {
    const kind = this.kindByType.get(entity.typeName);
    if (kind === undefined) return [];
    await this.ensureFields(kind.name, entity.nodeId, [field.name]);
    const rows = this.chosenAssertions(kind.name, entity.nodeId, field, entity.lang).filter((row) => this.contexts.includes(row.context) && Date.parse(row.recordedAt) <= Date.parse(this.recordedAt) && (this.contextRecordedThrough[row.context] == null || row.recordedSequence <= BigInt(this.contextRecordedThrough[row.context]!)));
    const selected = this.selection(rows).selected;
    return await Promise.all(rows.sort((left, right) => left.recordedSequence === right.recordedSequence ? byCodePoint(right.id, left.id) : left.recordedSequence > right.recordedSequence ? -1 : 1).map((row) => this.assertionValue(row, selected?.id === row.id, entity.lang)));
  }

  private chosenAssertions(kind: string, nodeId: string, field: PublishedField, lang: string | undefined): StoredAssertion[] {
    return this.languageAssertions((this.fieldCache.get(kind)?.get(nodeId)?.rows ?? []).filter((row) => row.property === field.name), field.type, lang);
  }

  private languageAssertions(rows: readonly StoredAssertion[], type: FieldType, lang: string | undefined): StoredAssertion[] {
    if (type !== 'text') return [...rows];
    for (const language of [lang ?? this.lang, this.fallbackLang, null]) {
      const held = rows.filter((row) => row.language === language);
      if (this.selection(held).candidates.length > 0) return held;
    }
    return [];
  }

  private readonly evidenceCache = new Map<string, { uid: string; relation: string; locator: Record<string, unknown>; state: EvidenceState }[]>();
  private readonly evidenceQueue = new Map<string, StoredAssertion>();
  private evidenceFlush: Promise<void> | undefined;

  private async assertionEvidence(row: StoredAssertion) {
    if (!this.evidenceCache.has(row.id)) {
      this.evidenceQueue.set(row.id, row);
      this.evidenceFlush ??= Promise.resolve().then(async () => {
        const rows = new Map(this.evidenceQueue);
        this.evidenceQueue.clear();
        this.evidenceFlush = undefined;
        const links = await withSpan('graph.assertion.evidence', {}, async () => await this.tx.query<{ assertion_uid: string; uid: string; discriminator: string; support_edge_id: string | null }>(
          `SELECT assertion.uid::text AS assertion_uid,target.uid::text AS uid,lineage.discriminator,lineage.support_edge_id::text AS support_edge_id FROM edge lineage
           JOIN entity kind ON kind.id=lineage.entity_id AND kind.name='system.assertion-evidence'
           JOIN node assertion ON assertion.id=lineage.from_node JOIN node target ON target.id=lineage.to_node
           WHERE assertion.uid=ANY($1::uuid[]) ORDER BY lineage.discriminator COLLATE "C"`, [[...rows.keys()]]));
        const evidence = links.rows.map(link => ({ ...link, ...JSON.parse(link.discriminator) as { relation: string; locator: Record<string, unknown> } }));
        const states = await readEvidenceStates(this.tx, this.readContract,
          evidence.map(link => ({ targetUid: link.uid, locator: link.locator, assertion: rows.get(link.assertion_uid)!, supportEdgeId: link.support_edge_id })),
          { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough }, evidenceSupportRoles(this.manifest.semanticBindings));
        for (const id of rows.keys()) this.evidenceCache.set(id, []);
        evidence.forEach((link, index) => this.evidenceCache.get(link.assertion_uid)!.push({ uid: link.uid, relation: link.relation, locator: link.locator, state: states[index]! }));
      });
      await this.evidenceFlush;
    }
    return this.evidenceCache.get(row.id)!;
  }

  private readonly entityRows = new Map<string, Promise<Record<string, unknown> | null>>();
  private readonly entityQueue = new Map<string, { resolve: (row: Record<string, unknown> | null) => void; reject: (error: unknown) => void }>();
  private entityFlush: Promise<void> | undefined;

  private metadataEntityRow(uid: string, kinds?: ReadonlySet<string>): Promise<Record<string, unknown> | null> {
    let pending = this.entityRows.get(uid);
    if (pending === undefined) {
      pending = new Promise((resolve, reject) => this.entityQueue.set(uid, { resolve, reject }));
      this.entityRows.set(uid, pending);
      this.entityFlush ??= Promise.resolve().then(async () => {
        const queue = new Map(this.entityQueue);
        this.entityQueue.clear();
        this.entityFlush = undefined;
        try {
          const result = await withSpan('graph.entity.batch', {}, async () => await this.tx.query<Record<string, unknown>>(
            `SELECT alias.uid::text AS requested_uid,n.id::text AS node_id,n.uid::text AS uid,n.key,en.name AS entity
             FROM node alias JOIN node n ON n.id=${this.canonicalNode('alias.id')} JOIN entity en ON en.id=n.entity_id WHERE alias.uid=ANY($1::uuid[]) AND ${this.active('vertex', 'n', kinds)}`, [[...queue.keys()]]));
          const rows = new Map(result.rows.map(row => [String(row['requested_uid']), row]));
          for (const [id, pending] of queue) pending.resolve(rows.get(id) ?? null);
        } catch (error) {
          for (const pending of queue.values()) pending.reject(error);
        }
      });
    }
    return pending;
  }

  private readonly delegationReads = new Map<string, Promise<{ client: string; confirmedBy: string } | null>>();
  private readonly delegationQueue = new Set<string>();
  private delegationBatch: Promise<Map<string, { client: string; confirmedBy: string }>> | undefined;

  private assertionDelegation(operation: string) {
    const cached = this.delegationReads.get(operation);
    if (cached !== undefined) return cached;
    this.delegationQueue.add(operation);
    this.delegationBatch ??= scheduled(async () => {
      const uids = [...this.delegationQueue];
      this.delegationQueue.clear();
      this.delegationBatch = undefined;
      const rows = await readKindAssertions(this.tx, 'vertex', 'system.operation', ['delegation'], {
        contract: this.readContract, subjectUids: uids, validAt: this.validAt, recordedAt: this.recordedAt,
        contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, currentValues: true,
      });
      const values = new Map<string, { client: string; confirmedBy: string }>();
      for (const row of rows) {
        const raw = row.values['delegation'];
        if (typeof raw !== 'string') continue;
        const value = delegatedAttribution.parse(JSON.parse(raw));
        values.set(row.uid, { client: value.client, confirmedBy: value.confirmedBy });
      }
      return values;
    });
    const result = this.delegationBatch.then(values => values.get(operation) ?? null);
    this.delegationReads.set(operation, result);
    return result;
  }

  private async assertionValue(row: StoredAssertion, selected: boolean, lang: string | undefined, includeQuestion = true): Promise<unknown> {
    const evidencePromise = this.assertionEvidence(row);
    const entity = async (uid: string) => await this.root('entity', { id: uid, lang });
    const subject = row.subject.type === 'vertex'
      ? { __typename: 'VertexIdentity', id: row.subject.uid, entity: await entity(row.subject.uid) }
      : { __typename: 'GraphEdge', id: row.subject.id, kind: row.subject.kind, from: await entity(row.subject.from), to: await entity(row.subject.to) };
    return { id: row.id, subject, property: row.property, value: row.value, operationUid: row.operationUid,
      operation: row.operation.toUpperCase(), source: await entity(row.source), author: await entity(row.author),
      unit: row.unit === null ? null : await entity(row.unit), validFrom: row.validFrom, validTo: row.validTo,
      recordedAt: row.recordedAt, evidence: await Promise.all((await evidencePromise).map(async evidence => ({
        targetUid: evidence.uid, target: await entity(evidence.uid), relation: evidence.relation, locator: evidence.locator,
        historicalValidity: evidence.state.historicalValidity.toUpperCase(), currentApplicability: evidence.state.currentApplicability.toUpperCase(), availability: evidence.state.availability.toUpperCase(), issues: evidence.state.issues,
      }))),
      selected, question: includeQuestion ? await this.assertionQuestion(row, lang) : null };
  }

  private readonly resolutionAssertions = new Map<string, Promise<StoredAssertion | null>>();

  private async assertionQuestion(row: StoredAssertion, lang: string | undefined): Promise<unknown> {
    const slot = this.disputeSlots.find(slot => slot.rows.some(candidate => candidate.id === row.id));
    if (slot === undefined) return null;
    const { dispute } = slot;
    const contract = this.readContract;
    const selectors = { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough };
    const resolution = async (uid: string) => {
      let pending = this.resolutionAssertions.get(uid);
      if (pending === undefined) {
        pending = loadResolutionAssertion(this.tx, contract, uid, slot.rows, selectors);
        this.resolutionAssertions.set(uid, pending);
      }
      const assertion = await pending;
      if (assertion === null) throw new Error(`${import.meta.path}:1: dispute resolution ${uid} has no visible assertion lineage`);
      return await this.assertionValue(assertion, uid === dispute.resolution, lang, false);
    };
    return { id: dispute.id, state: dispute.state,
      candidates: await Promise.all(dispute.candidates.map(id => this.assertionValue(slot.rows.find(candidate => candidate.id === id)!, id === dispute.selectedAssertionUid, lang, false))),
      resolution: dispute.resolution === null ? null : await resolution(dispute.resolution),
      supersededResolutions: await Promise.all(dispute.supersededResolutions.map(resolution)),
    };
  }

  private async ensureFields(kind: string, nodeId: string, columns: readonly string[]): Promise<void> {
    for (;;) {
      const loaded = this.fieldCache.get(kind)?.get(nodeId);
      if (loaded !== undefined && columns.every((column) => loaded.columns.has(column))) return;
      this.fieldQueue ??= new Map();
      const byNode = this.fieldQueue.get(kind) ?? new Map<string, Set<string>>();
      const held = byNode.get(nodeId) ?? new Set<string>();
      for (const column of columns) held.add(column);
      byNode.set(nodeId, held);
      this.fieldQueue.set(kind, byNode);
      this.fieldFlush ??= scheduled(() => this.flushFields());
      await this.fieldFlush;
    }
  }

  private async flushFields(): Promise<void> {
    await Promise.resolve();
    const queue = this.fieldQueue;
    this.fieldQueue = undefined;
    this.fieldFlush = undefined;
    if (queue === undefined) return;
    const requests = [...queue].map(([kind, nodes]) => {
      const cache = this.fieldCache.get(kind) ?? new Map<string, { columns: Set<string>; rows: StoredAssertion[] }>();
      const declared = this.kindByType.get(kindTypeNameOf(kind));
      if (declared === undefined) throw new Error(`Cannot read fields of undeclared kind: ${kind}`);
      const wanted = new Set<string>();
      for (const [id, columns] of nodes) {
        const held = cache.get(id);
        for (const column of columns) wanted.add(column);
        // A node fetched again keeps every column it was fetched with: the statement replaces its rows.
        for (const column of held?.columns ?? []) wanted.add(column);
      }
      return { kind, nodes, cache, wanted, declared };
    });
    const batches = await loadAssertionsBatch(this.tx, requests.map(({ kind, nodes, wanted, declared }) => ({ sort: 'vertex', kind, properties: [...wanted], subjectIds: [...nodes.keys()].map(Number), keyProperties: declared.key })), { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, projectMergedSubjects: this.hasMerges, resolvedAssertionIds: this.resolutionAssertionIds });
    for (const [index, { kind, nodes, cache, wanted }] of requests.entries()) {
      const rows = batches[index]!;
      const byId = new Map<string, StoredAssertion[]>();
      for (const id of nodes.keys()) byId.set(id, []);
      for (const row of rows) byId.get(String(row.subjectId))?.push(row);
      for (const id of nodes.keys()) cache.set(id, { columns: new Set(wanted), rows: byId.get(id) ?? [] });
      this.fieldCache.set(kind, cache);
    }
  }

  // ---- relations ---------------------------------------------------------------------------------------------

  /** Project each active occurrence from its owning vertex assertion to the entity that assertion describes. */
  private mentionEdges(sql: Sql, side: 'from' | 'to', parents: string): string {
    const edgeKind = (name: string) => `(SELECT id FROM entity WHERE name='${name}')`;
    const subjectFor = (assertion: string) => this.hasMerges
      ? `graph_assertion_target(subject.to_node,${assertion},${this.contexts[0]},${sql.param(this.validAt, '::timestamptz')},${sql.param(this.recordedAt, '::timestamptz')})`
      : 'subject.to_node';
    const target = this.canonicalNode('mention.to_node');
    const near = side === 'from' ? subjectFor('mention.from_node') : target;
    // A newer opinion can remove a mention without adding an occurrence. Select among all assertions of each
    // matching subject and field before keeping the occurrences owned by the still-active assertions.
    const assertions = assertionSelectionSql(`
      SELECT 0 AS request_index, h.assertion_id, statement.uid::text AS id, subject.to_node AS original_subject_id,
        ${subjectFor('h.assertion_id')} AS subject_id, h.property, h.context_id, h.language, h.operation,
        h.valid_from, h.valid_to, h.recorded_at, h.recorded_sequence, source.to_node AS source
      FROM (SELECT DISTINCT original_subject_id, property FROM occurrences) slot
      JOIN edge subject ON subject.to_node=slot.original_subject_id AND subject.entity_id=${edgeKind('system.assertion-subject')}
      JOIN assertion_vertex_subject av ON av.subject_edge_id=subject.id
      JOIN assertion h ON h.assertion_id=av.assertion_id AND h.property=slot.property
      JOIN node statement ON statement.id=h.assertion_id
      JOIN edge source ON source.from_node=h.assertion_id AND source.entity_id=${edgeKind('system.assertion-source')}`, {
      validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough,
      projectMergedSubjects: this.hasMerges, currentValues: true,
    }, value => sql.param(value, ''));
    return `WITH occurrences AS MATERIALIZED (
      SELECT mention.id, mention.discriminator, mention.from_node AS assertion_id, ${target} AS to_node,
        subject.to_node AS original_subject_id, h.property
      FROM edge mention
      JOIN assertion_vertex_subject av ON av.assertion_id=mention.from_node
      JOIN edge subject ON subject.id=av.subject_edge_id
      JOIN assertion h ON h.assertion_id=av.assertion_id
      WHERE mention.entity_id=${edgeKind('system.assertion-mentions')} AND ${near}=ANY(${parents})
    )
    SELECT o.id, o.discriminator, a.subject_id AS from_node, o.to_node
    FROM occurrences o JOIN (${assertions}) a USING (assertion_id) WHERE a.active`;
  }

  private async relation(parent: EntityValue, edge: PublishedEdge, side: 'from' | 'to', args: ConnectionArgs, countsOnly = false): Promise<unknown> {
    const key = `${edge.name}\u0000${side}\u0000${JSON.stringify(args)}\u0000${parent.lang ?? ''}\u0000${countsOnly}`;
    this.edgeQueue ??= new Map();
    const held = this.edgeQueue.get(key) ?? { edge, side, ids: new Set<string>(), args, countsOnly, lang: parent.lang };
    held.ids.add(parent.nodeId);
    this.edgeQueue.set(key, held);
    this.edgeFlush ??= scheduled(() => this.flushEdges());
    await this.edgeFlush;
    const batch = this.edgeCache.get(key)?.get(parent.nodeId);
    const first = clampFirst(args.first);
    const rows = batch?.rows ?? [];
    const page = rows.slice(0, first);
    return {
      edges: page.map((row) => ({ cursor: row.cursor, node: row })),
      pageInfo: { endCursor: page.length === 0 ? null : page[page.length - 1]!.cursor, hasNextPage: rows.length > first },
      totalCount: batch?.total ?? 0,
      relationLabel: this.relationWord(edge.name, parent.lang, side === 'to'),
    };
  }

  private async flushEdges(): Promise<void> {
    await Promise.resolve();
    const queue = this.edgeQueue;
    this.edgeQueue = undefined;
    this.edgeFlush = undefined;
    if (queue === undefined) return;
    for (const [key, held] of queue) {
      const { edge, side, ids, args, lang } = held;
      const sql = new Sql();
      const parentColumn = side === 'from' ? 'e.from_node' : 'e.to_node';
      const otherColumn = side === 'from' ? 'e.to_node' : 'e.from_node';
      const first = clampFirst(args.first);
      const parents = sql.param([...ids], '::bigint[]');
      const kindName = sql.param(edge.name, '::text');
      const ends = side === 'from' ? edge.to : edge.from;
      const unrestricted = this.active('vertex', 'n2');
      const sharedMembers = held.countsOnly && args.where == null && !this.hasMerges && edge.name !== 'mentions' && ends.length === 1
        ? await this.memberIds.get(ends[0]!)
        : undefined;
      if (sharedMembers !== undefined) {
        // A requested aggregate already selected these endpoints. A records connection reads its own page and opinions.
        // Historical edges outside the current declaration keep the generic existence test.
        const matchingKinds = sql.param(ends, '::text[]');
        const activeOther = sql.param(sharedMembers, '::bigint[]');
        const result = await withSpan('graph.edge.count', {}, () => this.tx.query<{ parent: string; total: string }>(`
          WITH candidates AS MATERIALIZED (
            SELECT e.id, e.from_node, e.to_node FROM edge e
            WHERE e.entity_id=(SELECT id FROM entity WHERE name=${kindName}) AND ${parentColumn}=ANY(${parents})
          ), active_edge AS MATERIALIZED (${this.activeSet('edge', new Set([edge.name]), false, 'SELECT id FROM candidates')}),
             active_other AS (SELECT unnest(${activeOther}) AS subject_id)
          SELECT ${parentColumn}::text AS parent, count(*)::text AS total
          FROM candidates e JOIN active_edge active ON active.subject_id=e.id
          CROSS JOIN LATERAL (SELECT id, entity_id FROM node WHERE id=${otherColumn} OFFSET 0) n2
          LEFT JOIN active_other member ON member.subject_id=n2.id
          WHERE CASE WHEN n2.entity_id IN (SELECT id FROM entity WHERE name=ANY(${matchingKinds}))
              THEN member.subject_id IS NOT NULL
              ELSE ${unrestricted} END
          GROUP BY ${parentColumn}`, sql.params));
        this.edgeCache.set(key, new Map(result.rows.map(row => [row.parent, { rows: [], total: Number(row.total), assertions: new Map() }])));
        continue;
      }
      // Edges published under an earlier declaration can still reach other kinds. Use the narrower lookup when the
      // endpoint matches the current declaration and keep the same existence check for older endpoints and wildcards.
      const otherActive = ends.includes('any') || ends.length === 0 ? unrestricted
        : `CASE WHEN en2.name=ANY(${sql.param(ends, '::text[]')}) THEN ${this.active('vertex', 'n2', new Set(ends))}
           ELSE ${unrestricted} END`;
      const projections = edge.fields.map((field) => {
        const expr = this.edgeValueExpr(edge, field, sql, lang);
        return field.type === 'bigint' ? `${expr} AS "attr_${field.name}", (${expr})::text AS "attr_out_${field.name}"` : `${expr} AS "attr_${field.name}", ${expr} AS "attr_out_${field.name}"`;
      }).join(', ');
      const where = this.edgeWhere(edge, args.where, sql, lang);
      const order = this.edgeOrder(edge, args.orderBy);
      const edges = edge.name === 'mentions' ? `(
        SELECT e.id, e.discriminator, e.from_node, e.to_node FROM ${this.effectiveEdges()} e
        JOIN entity en ON en.id=e.entity_id AND en.name=${kindName}
        WHERE ${parentColumn}=ANY(${parents}) AND ${this.active('edge', 'e', new Set([edge.name]))}
        UNION ALL
        (${this.mentionEdges(sql, side, parents)})
      )` : this.effectiveEdges();
      const directEdge = edge.name === 'mentions' ? '' : `JOIN entity en ON en.id=e.entity_id AND en.name=${kindName}`;
      const edgeActive = edge.name === 'mentions' ? '' : ` AND ${this.active('edge', 'e', new Set([edge.name]))}`;
      const afterKeys = order.keys.map((one) => ({ ...one, expr: `"${one.column}"` }));
      const after = this.afterClause(afterKeys, args.after, sql, 'id');
      const rankOrder = order.keys.length === 0 ? 'rows.id' : order.keys.map((one) => one.rank).join(', ');
      const answer = await withSpan('graph.edge.batch', {}, async () => await this.tx.query<Record<string, unknown>>(
        `WITH filtered AS (
           SELECT ${parentColumn}::text AS parent, e.id, e.discriminator, n2.id::text AS other_id, n2.uid::text AS other_uid,
                  n2.key AS other_key, en2.name AS other_entity${projections === '' ? '' : `, ${projections}`}
           FROM ${edges} e
           ${directEdge}
           JOIN node n2 ON n2.id = ${otherColumn}
           JOIN entity en2 ON en2.id = n2.entity_id
           WHERE ${parentColumn} = ANY(${parents}) AND ${otherActive}${edgeActive}${where === '' ? '' : ` AND (${where})`}
         ), counted AS (
           SELECT filtered.*, count(*) OVER (PARTITION BY parent) AS total FROM filtered
         ), rows AS (
           SELECT * FROM counted${after === '' ? '' : ` WHERE ${after}`}
         ), ranked AS (
           SELECT rows.*, row_number() OVER (PARTITION BY parent ORDER BY ${rankOrder}, rows.id) AS rn FROM rows
         )
         SELECT * FROM ranked WHERE rn <= ${sql.param(first + 1, '::int')} ORDER BY parent, rn`,
        sql.params,
      ));
      const opinionRows = await this.fetchEdgeAssertions(edge, [...new Set(answer.rows.map((row) => String(row['id'])))]);
      // A relation may reach a catalogue entity: its values come from the manifest the start published.
      if (answer.rows.some((row) => String(row['other_entity']) === 'manifest.kind')) await this.catalogueData();
      const batches = new Map<string, EdgeBatch>();
      for (const row of answer.rows) {
        const parent = String(row['parent']);
        const node = this.entityFromRow({ node_id: row['other_id'], uid: row['other_uid'], key: row['other_key'], entity: row['other_entity'] }, lang);
        if (node === undefined) continue;
        const values: Record<string, unknown> = {};
        for (const attribute of edge.fields) values[fieldNameOf(attribute.name)] = row[`attr_out_${attribute.name}`] ?? null;
        const orderValues = order.keys.map((one) => row[one.column] ?? null);
        const heldBatch = batches.get(parent) ?? { rows: [], total: Number(row['total']), assertions: opinionRows };
        heldBatch.rows.push({ edgeId: String(row['id']), discriminator: String(row['discriminator']), node, values, cursor: encodeCursor({ o: orderValues, id: String(row['id']) }), ...(lang === undefined ? {} : { lang }) });
        batches.set(parent, heldBatch);
      }
      const loaded = new Map<string, EdgeBatch>();
      for (const parent of ids) loaded.set(parent, batches.get(parent) ?? { rows: [], total: 0, assertions: opinionRows });
      this.edgeCache.set(key, loaded);
    }
  }

  /** One edge attribute's agreed value in the reader's language, the newest opinion of each producer counted once. */
  private edgeValueExpr(edge: PublishedEdge, field: PublishedField, sql: Sql, lang: string | undefined): string {
    return this.assertionExpr('edge', edge.name, field, 'e', sql, lang);
  }

  /** Same typed stream selection as the field resolver, for filters, sorts and aggregates. */
  private assertionExpr(sort: 'vertex' | 'edge', kind: string, field: PublishedField, alias: string, sql: Sql, lang: string | undefined, resolvedAssertionIds = this.resolutionAssertionIds): string {
    const table = assertionValueTableName(kind, sort, field.name);
    const attachment = sort === 'vertex'
      ? `JOIN assertion_vertex_subject av ON av.assertion_id = a.assertion_id JOIN edge se ON se.id = av.subject_edge_id`
      : `JOIN assertion_edge_subject av ON av.assertion_id = a.assertion_id`;
    const subject = sort === 'vertex' && this.hasMerges && !this.kindByType.get(kindTypeNameOf(kind))?.key.includes(field.name) ? `graph_assertion_target(se.to_node,a.assertion_id,${this.contexts[0]},'${this.validAt}'::timestamptz,'${this.recordedAt}'::timestamptz)` : sort==='vertex'?'se.to_node':'av.edge_id';
    const languages = [lang ?? this.lang, this.fallbackLang];
    const languageRank = field.type === 'text'
      ? `CASE a.language WHEN ${sql.param(languages[0], '::text')} THEN 0 WHEN ${sql.param(languages[1], '::text')} THEN 1 ELSE 2 END`
      : '0';
    const property = sql.param(field.name, '::text');
    const validAt = sql.param(this.validAt, '::timestamptz');
    const recordedAt = sql.param(this.recordedAt, '::timestamptz');
    const targetAssertions = sort === 'vertex'
      ? `SELECT attachment.assertion_id FROM edge subject_edge CROSS JOIN LATERAL (SELECT s.assertion_id FROM assertion_vertex_subject s WHERE s.subject_edge_id=subject_edge.id OFFSET 0) attachment WHERE ${sort === 'vertex' && this.hasMerges && !this.kindByType.get(kindTypeNameOf(kind))?.key.includes(field.name) ? 'TRUE' : `subject_edge.to_node=${alias}.id`}`
      : `SELECT attachment.assertion_id FROM assertion_edge_subject attachment WHERE attachment.edge_id=${alias}.id`;
    return `(WITH target_assertions AS MATERIALIZED (${targetAssertions}), eligible AS (
      SELECT a.*, an.uid, v.value, source.to_node AS source, ${sort === 'vertex' ? 'se.to_node' : 'av.edge_id'} AS original_subject, ${languageRank} AS language_rank,
        array_position(${sql.param(this.contexts, '::bigint[]')}, a.context_id) AS layer
      FROM target_assertions target CROSS JOIN LATERAL (SELECT header.* FROM assertion header WHERE header.assertion_id=target.assertion_id OFFSET 0) a JOIN node an ON an.id = a.assertion_id ${attachment}
      LEFT JOIN "${table}" v ON v.assertion_id = a.assertion_id
      JOIN edge source ON source.from_node = a.assertion_id
      JOIN entity sk ON sk.id = source.entity_id AND sk.name = 'system.assertion-source'
      WHERE ${subject} = ${alias}.id AND a.property = ${property} AND a.recorded_at <= ${recordedAt}
        ${Object.entries(this.contextRecordedThrough).filter(([, cutoff]) => cutoff !== null).map(([id, cutoff]) => `AND (a.context_id <> ${Number(id)} OR a.recorded_sequence <= ${sql.param(cutoff, '::bigint')})`).join(' ')}
        AND a.context_id = ANY(${sql.param(this.contexts, '::bigint[]')})
        ${field.type === 'text' ? `AND (a.language IS NULL OR a.language = ANY(${sql.param(languages, '::text[]')}))` : ''}
    ), layered AS (
      SELECT eligible.*, min(layer) OVER (PARTITION BY original_subject, source, language) AS nearest FROM eligible
    ), streams AS (
      SELECT DISTINCT ON (original_subject, source, language) * FROM layered
      WHERE layer = nearest AND valid_from <= ${validAt} AND (valid_to IS NULL OR valid_to > ${validAt})
      ORDER BY original_subject, source, language, recorded_sequence DESC, uid::text COLLATE "C" DESC
    ), candidates AS (
      SELECT DISTINCT ON (language) * FROM streams WHERE operation = 'assert'
      ORDER BY language,(uid = ANY(${sql.param(resolvedAssertionIds, '::uuid[]')})) DESC,valid_from DESC,recorded_sequence DESC,uid::text COLLATE "C" DESC
    ) SELECT value FROM candidates WHERE language_rank = (SELECT min(language_rank) FROM candidates)
      ORDER BY valid_from DESC, recorded_sequence DESC, uid::text COLLATE "C" DESC LIMIT 1)`;
  }

  /** The operators a `<Edge>EdgeWhere` gives one attribute. */
  private edgeWhere(edge: PublishedEdge, where: Readonly<Record<string, unknown>> | undefined, sql: Sql, lang: string | undefined): string {
    if (where === undefined || where === null) return '';
    const clauses: string[] = [];
    for (const [name, filter] of Object.entries(where)) {
      const attribute = edge.fields.find((field) => fieldNameOf(field.name) === name);
      if (attribute === undefined) throw new GraphRefusal(`/where/${name}`, 'declared edge field', name);
      if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) throw new GraphRefusal(`/where/${name}`, 'filter object', filter);
      const expr = this.edgeValueExpr(edge, attribute, sql, lang);
      for (const [operator, value] of Object.entries(filter as Record<string, unknown>)) {
        const clause = compareClause(expr, attribute.type, operator, value, sql);
        if (clause !== undefined) clauses.push(clause);
      }
    }
    return clauses.join(' AND ');
  }

  /** The edge record's connection order: its attributes, then its id. */
  private edgeOrder(edge: PublishedEdge, orderBy: readonly Readonly<Record<string, unknown>>[] | undefined): { keys: { expr: string; column: string; rank: string; direction: 'ASC' | 'DESC'; nulls: 'FIRST' | 'LAST'; type: FieldType }[] } {
    const keys: { expr: string; column: string; rank: string; direction: 'ASC' | 'DESC'; nulls: 'FIRST' | 'LAST'; type: FieldType }[] = [];
    for (const one of orderBy ?? []) {
      const field = edge.fields.find((held) => fieldNameOf(held.name) === one['field']);
      if (field === undefined) throw new GraphRefusal('/orderBy/field', 'declared edge field', one['field']);
      const direction = one['direction'] === 'DESC' ? 'DESC' : 'ASC';
      const nulls = one['nulls'] === 'FIRST' ? 'FIRST' : 'LAST';
      keys.push({ expr: `"attr_${field.name}"`, column: `attr_${field.name}`, rank: `rows."attr_${field.name}" ${direction} NULLS ${nulls}`, direction, nulls, type: field.type });
    }
    return { keys };
  }

  /** The assertions of a batch of edges, one statement for all of them. */
  private async fetchEdgeAssertions(edge: PublishedEdge, ids: readonly string[]): Promise<Map<string, StoredAssertion[]>> {
    const out = new Map<string, StoredAssertion[]>();
    const rows = await loadAssertions(this.tx, 'edge', edge.name, ['$exists', ...edge.fields.map((field) => field.name)], ids.map(Number), { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough });
    for (const row of rows) {
      const id = String(row.subjectId);
      const list = out.get(id) ?? [];
      list.push(row);
      out.set(id, list);
    }
    for (const [id, rows] of out) this.edgeAssertions.set(id, rows);
    return out;
  }

  private async edgeField(edge: EdgeRow, name: string): Promise<unknown> {
    if (name === 'id') return edge.edgeId;
    if (name === 'discriminator') return edge.discriminator;
    if (name === 'node') return edge.node;
    if (name in edge.values) return edge.values[name];
    const all = this.edgeAssertions.get(edge.edgeId) ?? [];
    const field = name.endsWith('Assertions') ? name.slice(0, -'Assertions'.length) : undefined;
    const rows = field === undefined ? all : all.filter((row) => fieldNameOf(row.property) === field);
    if (name !== 'assertions' && field === undefined) return null;
    const selected = new Set<string>();
    for (const property of new Set(rows.map((row) => row.property))) {
      const candidates = this.languageAssertions(rows.filter((row) => row.property === property), 'text', edge.lang);
      const chosen = this.selection(candidates).selected;
      if (chosen !== null) selected.add(chosen.id);
    }
    return await Promise.all(rows.map((row) => this.assertionValue(row, selected.has(row.id), edge.lang)));
  }

  /**
   * One entity's neighbourhood at a depth, for a rendered diagram (decision 0036, sections 7 and 8): the graph read layer
   * both ways per level, one snapshot, and every relation's field name as the schema answers it. A page folds what it shows
   * by kind above its bound; this step answers the whole neighbourhood it read, so the same graph revision gives the same
   * picture. A relation is read once per end and once per edge: the pair and its relation name decide the dedup.
   */
  /**
   * One entity's neighbourhood as a picture reads it (decision 0036, sections 7 and 8): the root, and its neighbours
   * grouped by the relation and the kind they came through, counted in the query and sampled by a stable order. A group
   * above the fold is one node with its count and the page that lists it, so a folder of 1 300 children is a handful of
   * nodes and the layout never sees the children. Two statements: the root, and every group with its sample.
   */
  async diagramNeighbourhood(id: string, depth: number, lang: string | undefined, first = 12): Promise<DiagramNeighbourhood | undefined> {
    if (depth !== 1) throw new Error(`${import.meta.path}:1: "depth" must be 1; deeper diagram neighbourhoods are not supported`);
    const root = entityOf(await this.root('entity', { id, ...(lang === undefined ? {} : { lang }) }));
    if (root === undefined) return undefined;
    const groups = new Map<string, DiagramGroup>();
    const nodes = new Map<string, EntityValue>([[root.uid, root]]);
    const links: DiagramLink[] = [];
    const kindWords = new Map<string, string>();
    const kindPages = new Map<string, string>();
    const found = await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const statementSql = `WITH around AS (
         SELECT 'out' AS side, CASE WHEN en.name = '${MANIFEST_RELATION_EDGE}' THEN e.discriminator ELSE en.name END AS relation,
                en.name IN ('${MANIFEST_DEPENDS_ON}', '${MANIFEST_RELATION_EDGE}') AS metadata, e.to_node AS other
         FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id
         WHERE e.from_node = $1::bigint AND ${this.active('edge', 'e')} AND en.name = ANY($3::text[])
         UNION ALL
         SELECT 'in' AS side, CASE WHEN en.name = '${MANIFEST_RELATION_EDGE}' THEN e.discriminator ELSE en.name END AS relation,
                en.name IN ('${MANIFEST_DEPENDS_ON}', '${MANIFEST_RELATION_EDGE}') AS metadata, e.from_node AS other
         FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id
         WHERE e.to_node = $1::bigint AND ${this.active('edge', 'e')} AND e.from_node <> e.to_node AND en.name = ANY($3::text[])
       ), live AS (
         SELECT around.side, around.relation, around.metadata, n2.id::text AS node_id, n2.uid::text AS uid, n2.key, en2.name AS kind
         FROM around
         JOIN node n2 ON n2.id = around.other AND ${this.active('vertex', 'n2')}
         JOIN entity en2 ON en2.id = n2.entity_id
       ), counted AS (
         SELECT live.*, count(*) OVER (PARTITION BY side, relation, kind)::int AS total,
                row_number() OVER (PARTITION BY side, relation, kind ORDER BY node_id::bigint) AS rn
         FROM live
       )
       SELECT * FROM counted WHERE rn <= $2::int ORDER BY side, relation, kind, rn`;
      span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
      const answer = await this.tx.query<Record<string, unknown>>(statementSql, [root.nodeId, Math.max(1, first), this.visibleRelations]);
      span.setAttribute('db.rows', answer.rows.length);
      return answer;
    });
    const sample = new Map<string, Record<string, unknown>[]>();
    for (const row of found.rows) {
      const key = `${row['side']}\u0000${row['relation']}\u0000${row['kind']}`;
      const held = sample.get(key) ?? [];
      held.push(row);
      sample.set(key, held);
    }
    // A folded group's link only needs the catalogue entry's UID.
    const hasFold = [...sample.values()].some(rows => Number(rows[0]?.['total'] ?? 0) > first);
    const catalogue = hasFold ? new Map((await this.catalogueKinds().catch(() => [])).map(entry => [entry.name, entry.uid])) : undefined;
    const catalogueNeighbours = new Map<string, CatalogueIdentity>();
    for (const row of found.rows) {
      if (row['kind'] !== 'manifest.kind') continue;
      const uid = String(row['uid']);
      const nodeId = String(row['node_id']);
      if (uid === root.uid || this.catalogueRead?.byId.has(nodeId)) continue;
      catalogueNeighbours.set(nodeId, {
        uid,
        nodeId,
        name: String((row['key'] as { name: string }).name),
      });
    }
    // Diagram labels use only the kind declarations. Fields and dependency edges are already outside this read.
    const declarations = catalogueNeighbours.size === 0 ? []
      : await this.catalogueDeclarations('manifest.kind', [...catalogueNeighbours.values()]);
    const catalogueEntries = new Map(declarations.map(row => [row.nodeId, this.catalogueValue(row, [])]));
    for (const [key, rows] of sample) {
      const [side, relation, kind] = key.split('\u0000') as ['in' | 'out', string, string];
      const total = Number(rows[0]?.['total'] ?? rows.length);
      groups.set(key, { relation, side, kind, total, label: this.relationWord(relation, lang, side === 'in' && rows[0]?.['metadata'] !== true), ...(rows[0]?.['metadata'] === true ? { canonicalLabel: true } : {}), nodes: rows.map((row) => String(row['uid'])) });
      const entry = catalogue?.get(kind);
      if (entry !== undefined) kindPages.set(kind, `/e/catalogue/${encodeURIComponent(entry)}`);
      const label = this.kindWord(kind, lang);
      kindWords.set(kind, label);
      for (const row of rows) {
        const node = row['uid'] === root.uid ? root
          : this.entityFromRow({ ...row, entity: row['kind'] }, lang, catalogueEntries.get(String(row['node_id'])));
        if (node === undefined) continue;
        nodes.set(node.uid, node);
        links.push(side === 'out' ? { from: root.uid, to: node.uid, relation } : { from: node.uid, to: root.uid, relation });
      }
    }
    const labels = new Map(await Promise.all([...nodes].map(async ([uid, entity]) => [uid, await this.labelOf(entity)] as const)));
    const truncated = [...groups.values()].some((group) => group.total > (sample.get(`${group.side}\u0000${group.relation}\u0000${group.kind}`)?.length ?? 0));
    return { entity: root, nodes, links, labels, groups: [...groups.values()], kindWords, kindPages, truncated };
  }

  /**
   * The words a relation reads as, from the published catalogue alone: the edge kind's own `labels`, or the relation
   * vocabulary's for a relation no edge carries. The engine holds no product words and derives none from a key (owner's
   * decision, 2026-11-15); a relation the catalogue names no words for has none, and no key reaches a page or a diagram.
   */
  private relationWord(name: string, lang: string | undefined, inverse: boolean): string {
    return publishedRelationWords(this.published, name, lang ?? this.lang, inverse);
  }

  // ---- links both ways ---------------------------------------------------------------------------------------

  private statusWorkflowOf(kindName: string): { field: string; statuses: readonly string[]; satisfies: readonly string[] | null } | null {
    const workflow = this.published.kinds.find((one) => one.name === kindName)?.statusWorkflow;
    if (workflow === undefined) return null;
    return {
      field: workflow.field,
      statuses: [...workflow.statuses],
      satisfies: workflow.satisfies === undefined ? null : [...workflow.satisfies],
    };
  }

  private async problemsOf(entity: EntityValue): Promise<readonly { readonly id: string; readonly rule: string; readonly fingerprint: string; readonly reason: string; readonly locator: string | null; readonly relation: string }[]> {
    const cached = this.problemCache.get(entity.nodeId);
    if (cached !== undefined) return cached;
    this.problemQueue ??= new Map();
    this.problemQueue.set(entity.nodeId, entity);
    this.problemFlush ??= scheduled(() => this.flushProblems());
    await this.problemFlush;
    return this.problemCache.get(entity.nodeId) ?? [];
  }

  private async flushProblems(): Promise<void> {
    await withSpan('graph.problems.batch', {}, async () => {
      await Promise.resolve();
      const queue = this.problemQueue;
      this.problemQueue = undefined;
      this.problemFlush = undefined;
      if (queue === undefined || queue.size === 0) return;
      if (this.problemSurfacePresent === undefined) {
        const present = (await this.tx.query<{ vertex: boolean; about: boolean }>(
          `SELECT ${vertexKindPresentSql(SYSTEM_PROBLEM)} AS vertex, ${edgeKindPresentSql(SYSTEM_PROBLEM_ABOUT)} AS about`,
        )).rows[0];
        this.problemSurfacePresent = { vertex: present?.vertex === true, about: present?.about === true };
      }
      if (!this.problemSurfacePresent.vertex) {
        for (const nodeId of queue.keys()) this.problemCache.set(nodeId, []);
        return;
      }
      const targetIds = [...queue.keys()];
      const sql = new Sql();
      const targets = sql.param(targetIds, '::bigint[]');
      const outboundEdges = this.published.edges
        .filter((edge) => edge.to.includes(SYSTEM_PROBLEM))
        .map((edge) => edge.name);
      const activeProblem = this.active('vertex', 'p', new Set([SYSTEM_PROBLEM]));
      const branches: string[] = [];
      if (this.problemSurfacePresent.about) {
        const aboutEdges = this.adjacentEdgesSql(sql, `SELECT unnest(${targets}) AS id`, targets, 'to_node', [SYSTEM_PROBLEM_ABOUT]);
        branches.push(`SELECT e.to_node AS target_id, e.edge_name AS relation, p.id::text AS problem_id, p.uid::text AS problem_uid
          FROM (${aboutEdges}) e
          JOIN node p ON p.id = ${this.canonicalNode('e.from_node')}
          WHERE ${this.active('edge', 'e', new Set([SYSTEM_PROBLEM_ABOUT]))}
            AND ${activeProblem}`);
      }
      if (outboundEdges.length > 0) {
        const outboundSql = this.adjacentEdgesSql(sql, `SELECT unnest(${targets}) AS id`, targets, 'from_node', outboundEdges);
        branches.push(`SELECT e.from_node AS target_id, e.edge_name AS relation, p.id::text AS problem_id, p.uid::text AS problem_uid
          FROM (${outboundSql}) e
          JOIN node p ON p.id = ${this.canonicalNode('e.to_node')}
          WHERE ${this.active('edge', 'e', new Set(outboundEdges))}
            AND ${activeProblem}`);
      }
      if (branches.length === 0) {
        for (const nodeId of targetIds) this.problemCache.set(nodeId, []);
        return;
      }
      const links = (await this.tx.query<{ target_id: string | number; relation: string; problem_id: string; problem_uid: string }>(
        branches.join(' UNION ALL '),
        sql.params,
      )).rows;
      const problemIds = [...new Set(links.map((row) => Number(row.problem_id)))];
      const byProblemId = new Map<string, { id: string; rule: string; fingerprint: string; reason: string; locator: string | null }>();
      if (problemIds.length > 0) {
        const records = await readKindAssertions(this.tx, 'vertex', SYSTEM_PROBLEM, ['rule', 'fingerprint', 'reason', 'locator'], {
          contract: this.readContract,
          subjectIds: problemIds,
          validAt: this.validAt,
          recordedAt: this.recordedAt,
          contexts: this.contexts,
          contextRecordedThrough: this.contextRecordedThrough,
          currentValues: true,
        });
        for (const record of records) {
          byProblemId.set(String(record.id), {
            id: record.uid,
            rule: String(record.values['rule'] ?? ''),
            fingerprint: String(record.values['fingerprint'] ?? ''),
            reason: String(record.values['reason'] ?? ''),
            locator: typeof record.values['locator'] === 'string' ? record.values['locator'] : null,
          });
        }
      }
      const perTarget = new Map<string, Map<string, { id: string; rule: string; fingerprint: string; reason: string; locator: string | null; relation: string }>>();
      for (const link of links) {
        const problem = byProblemId.get(String(link.problem_id));
        if (problem === undefined) continue;
        const targetId = String(link.target_id);
        const held = perTarget.get(targetId) ?? new Map();
        if (!held.has(problem.id)) held.set(problem.id, { ...problem, relation: String(link.relation) });
        perTarget.set(targetId, held);
      }
      for (const nodeId of targetIds) {
        const entries = [...(perTarget.get(nodeId)?.values() ?? [])].sort((left, right) =>
          byCodePoint(left.rule, right.rule) || byCodePoint(left.id, right.id));
        this.problemCache.set(nodeId, entries);
      }
    });
  }

  private async backlinks(entity: EntityValue, args: ConnectionArgs): Promise<unknown> {
    return await this.links(entity, args, 'in');
  }

  private async outgoing(entity: EntityValue, args: ConnectionArgs): Promise<unknown> {
    return await this.links(entity, args, 'out');
  }

  /**
   * One entity's relations, both ways (section 3): `in` is the row of every edge that ends at it and of every
   * reference that points at it — the inverse field's name is the relation — and `out` is the row of every edge that
   * starts at it. A page draws them as one picture: the same edge seen from either end.
   */
  private async links(entity: EntityValue, args: ConnectionArgs, direction: 'in' | 'out'): Promise<unknown> {
    const excludedNames = [...new Set(args.excludeEdges ?? [])].sort(byCodePoint);
    const key = JSON.stringify([direction, entity.nodeId, entity.lang ?? '', excludedNames]);
    this.linkQueue ??= new Map();
    this.linkQueue.set(key, { entity, direction, excluded: excludedNames });
    this.linkFlush ??= scheduled(() => this.flushLinks());
    await this.linkFlush;
    const rows = this.linkCache.get(key) ?? [];
    const first = clampFirst(args.first);
    const cursor = decodeCursor(args.after) as { relation?: string; id?: string } | undefined;
    const ordered = [...rows].sort((left, right) => byCodePoint(left.relation, right.relation) || Number(left.id) - Number(right.id));
    const after = cursor?.relation === undefined
      ? ordered
      : ordered.filter((row) => row.relation > cursor.relation! || (row.relation === cursor.relation && Number(row.id) > Number(cursor.id ?? 0)));
    const page = after.slice(0, first);
    const nodeOf = (row: { relation: string; other: EntityValue }): unknown =>
      direction === 'in'
        ? { relation: row.relation, label: this.relationWord(this.edgeNameOf(row.relation), entity.lang, true), edge: this.edgeNameOf(row.relation), inverse: true, from: row.other }
        : { relation: row.relation, label: this.relationWord(this.edgeNameOf(row.relation), entity.lang, false), edge: this.edgeNameOf(row.relation), inverse: false, to: row.other };
    return {
      edges: page.map((row) => ({ cursor: encodeCursor({ relation: row.relation, id: row.id }), node: nodeOf(row) })),
      pageInfo: { endCursor: page.length === 0 ? null : encodeCursor({ relation: page[page.length - 1]!.relation, id: page[page.length - 1]!.id }), hasNextPage: after.length > first },
      totalCount: this.linkTotals.get(key) ?? ordered.length,
    };
  }

  private async flushLinks(): Promise<void> {
    return await withSpan('graph.links.batch', {}, async () => {
      await Promise.resolve();
      const queue = this.linkQueue;
      this.linkQueue = undefined;
      this.linkFlush = undefined;
      if (queue === undefined) return;
      // Targets of one type, one direction and one reader language share a statement; the other end carries that language on.
      const byType = new Map<string, { ids: string[]; entity: EntityValue; direction: 'in' | 'out'; excluded: readonly string[] }>();
      for (const held of queue.values()) {
        const key = JSON.stringify([held.direction, held.entity.typeName, held.entity.lang ?? '', held.excluded]);
        const bucket = byType.get(key) ?? { ids: [], entity: held.entity, direction: held.direction, excluded: held.excluded };
        bucket.ids.push(held.entity.nodeId);
        byType.set(key, bucket);
      }
      for (const [, held] of byType) {
        const sql = new Sql();
        const ids = sql.param(held.ids, '::bigint[]');
        const visibleEdges = sql.param(this.visibleRelations, '::text[]');
        const excluded = sql.param(held.excluded, '::text[]');
        const parts: string[] = [
          held.direction === 'in'
            ? `SELECT e.to_node AS target, CASE WHEN en.name = '${MANIFEST_RELATION_EDGE}' THEN e.discriminator ELSE en.name END AS relation, e.id::text AS source_id, e.from_node AS other
           FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id WHERE e.to_node = ANY(${ids}) AND en.name = ANY(${visibleEdges}) AND ${this.active('edge', 'e')}`
            : `SELECT e.from_node AS target, CASE WHEN en.name = '${MANIFEST_RELATION_EDGE}' THEN e.discriminator ELSE en.name END AS relation, e.id::text AS source_id, e.to_node AS other
           FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id WHERE e.from_node = ANY(${ids}) AND en.name = ANY(${visibleEdges}) AND ${this.active('edge', 'e')}`,
        ];
        const near = held.direction === 'in' ? 'to_node' : 'from_node';
        const far = held.direction === 'in' ? 'from_node' : 'to_node';
        parts.push(`SELECT m.${near} AS target, 'mentions' AS relation, m.id::text AS source_id, m.${far} AS other
           FROM (${this.mentionEdges(sql, held.direction === 'in' ? 'to' : 'from', ids)}) m`);
        const rows = await this.tx.query<{ target: string | number; relation: string; source_id: string; other: string | number; total: string | number }>(
          `WITH links AS (${parts.join(' UNION ALL ')}), distinct_links AS (
             SELECT DISTINCT target, relation, source_id, other FROM links JOIN node link_other ON link_other.id=links.other WHERE NOT (relation = ANY(${excluded})) AND ${this.active('vertex', 'link_other')}
           ), ranked AS (
             SELECT distinct_links.*, row_number() OVER (PARTITION BY target ORDER BY relation, source_id) AS rn,
                    count(*) OVER (PARTITION BY target) AS total
             FROM distinct_links
           )
           SELECT * FROM ranked ORDER BY target, rn`,
          sql.params,
        );
        const others = [...new Set(rows.rows.map((row) => String(row.other)))];
        const nodes = others.length === 0 ? [] : (await this.tx.query<Record<string, unknown>>(
          `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity FROM node n JOIN entity en ON en.id = n.entity_id WHERE n.id = ANY($1::bigint[])`,
          [others],
        )).rows;
        if (nodes.some((row) => row['entity'] === 'manifest.kind')) await this.catalogueData();
        const byId = new Map<string, EntityValue>();
        for (const row of nodes) {
          const node = this.entityFromRow(row, held.entity.lang);
          if (node !== undefined) byId.set(node.nodeId, node);
        }
        const lists = new Map<string, { relation: string; other: EntityValue; id: string }[]>();
        for (const row of rows.rows) {
          const target = String(row.target);
          const other = byId.get(String(row.other));
          if (other === undefined) continue;
          const relationName = held.direction === 'in' ? this.backlinkRelation(String(row.relation)) : fieldNameOf(String(row.relation));
          const list = lists.get(target) ?? [];
          list.push({ relation: relationName, other, id: String(row.source_id) });
          lists.set(target, list);
          this.linkTotals.set(JSON.stringify([held.direction, target, held.entity.lang ?? '', held.excluded]), Number(row.total));
        }
        for (const id of held.ids) this.linkCache.set(JSON.stringify([held.direction, id, held.entity.lang ?? '', held.excluded]), lists.get(id) ?? []);
      }
    });
  }

  /**
   * The edge kind a relation row was read through, by the name the row carries: the field's name in camelCase, or the
   * `<field>Of` inverse of it. A reference's inverse has no edge kind and answers the name it was read by.
   */
  private edgeNameOf(relation: string): string {
    for (const name of this.manifest.catalog?.schema.relations.keys() ?? []) {
      if (fieldNameOf(name) === relation || `${fieldNameOf(name)}Of` === relation) return name;
    }
    for (const declared of this.published.relations) {
      if (fieldNameOf(declared.name) === relation || `${fieldNameOf(declared.name)}Of` === relation) return declared.name;
    }
    for (const edge of this.published.edges) {
      if (fieldNameOf(edge.name) === relation || `${fieldNameOf(edge.name)}Of` === relation) return edge.name;
    }
    return relation;
  }

  /** The relation name an inverse field gives a backlink: the edge's `<edge>Of` name, or the reference's `<field>Of<Type>`. */
  private backlinkRelation(relation: string): string {
    const edge = this.published.edges.find((one) => one.name === relation);
    return edge === undefined ? relation : `${fieldNameOf(edge.name)}Of`;
  }

  // ---- roots -------------------------------------------------------------------------------------------------

  /** A retained snapshot is readable only through a file it was published about in this graph. */
  private async retainedSourceOf(uid: string, repository: string, path: string, file: PublishedKind | undefined, roles: FileTextRole, range: SourceRange): Promise<unknown> {
    const support = evidenceSupportRoles(this.manifest.semanticBindings);
    if (support === undefined || file === undefined || !file.key.includes(roles.path)) return null;
    const parent = roles.parent;
    const evidence = this.declaredContract.vertex.find(one => one.name === support.kind)?.evidence;
    if (parent === undefined || roles.repositories.size === 0 || evidence?.digestAlgorithm !== 'sha256' || evidence.contentField === undefined || evidence.digestField === undefined) return null;
    const aboutEnd = support.direction === 'from' ? 'from_node' : 'to_node';
    const aboutFile = support.direction === 'from' ? 'to_node' : 'from_node';
    const parentFile = parent.direction === 'from' ? 'from_node' : 'to_node';
    const parentEnd = parent.direction === 'from' ? 'to_node' : 'from_node';
    const matches = await withSpan('graph.source.retained.lookup', {}, () => this.tx.query<{ id: string; fileUid: string; link: string; key: Record<string, unknown> }>(
      `SELECT s.id::text, s.key, f.uid::text AS "fileUid", about.id::text AS link
       FROM node s JOIN entity sk ON sk.id=s.entity_id
       JOIN edge about ON about.${aboutEnd}=s.id JOIN entity ak ON ak.id=about.entity_id
       JOIN node f ON f.id=about.${aboutFile} JOIN entity fk ON fk.id=f.entity_id
       JOIN edge parent ON parent.${parentFile}=f.id JOIN entity pk ON pk.id=parent.entity_id
       JOIN node r ON r.id=parent.${parentEnd} JOIN entity rk ON rk.id=r.entity_id
       WHERE s.uid=$1::uuid AND sk.name=$2 AND ak.name=$3 AND fk.name=$4 AND pk.name=$5
         AND f.key->>$6=$7 AND r.key->>($9::jsonb->>rk.name)=$8`,
      [uid, support.kind, support.edgeKind, file.name, parent.edge, roles.path, repositoryPath(path), repository, JSON.stringify(Object.fromEntries(roles.repositories))],
    ));
    const target = matches.rows[0];
    if (target === undefined) return null;
    const selector = { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough };
    const links = await loadAssertions(this.tx, 'edge', support.edgeKind, ['$exists'], matches.rows.map(row => Number(row.link)), selector, 'values');
    // Losing current support leaves the original version readable. Future or other-context support cannot authorize it.
    const linked = links.some(row => row.operation === 'assert' && row.value === true
      && Date.parse(row.validFrom) <= Date.parse(this.validAt) && Date.parse(row.recordedAt) <= Date.parse(this.recordedAt)
      && this.contexts.includes(row.context)
      && (this.contextRecordedThrough[row.context] == null || row.recordedSequence <= BigInt(this.contextRecordedThrough[row.context]!)));
    if (!linked) return null;
    const digestField = evidence.digestField;
    const contentField = evidence.contentField;
    const disputes = await this.readDisputeSlots({ vertex: [Number(target.id)], hasMerges: this.hasMerges });
    const resolutions = resolvedAssertions(disputes);
    const rows = await loadAssertions(this.tx, 'vertex', support.kind, [contentField, digestField].filter(field => !(field in target.key)), [Number(target.id)], { ...selector, currentValues: true }, 'values');
    const valueOf = (field: string) => {
      if (Object.hasOwn(target.key, field)) return target.key[field];
      const value = this.selection(rows.filter(row => row.property === field), disputes, resolutions);
      return value.contested ? null : value.selected?.value;
    };
    const digest = valueOf(digestField);
    const content = valueOf(contentField);
    if (typeof content !== 'string' || typeof digest !== 'string' || (range.blob !== undefined && range.blob !== digest)) return null;
    return { ...sourceTextOf(content, range, digest), fileId: target.fileUid, fileKind: roles.kind };
  }

  async prepareSourceRead(): Promise<void> {
    this.sourceLayersReady ??= this.readContextLayers();
    await this.sourceLayersReady;
  }

  /** Select one linked file in the current transaction and temporal scope. Null denies fallback. */
  async fileBlob(repository: string, path: string): Promise<{ fileId?: string; blob?: string } | null> {
    return await withSpan('graph.source.file', {}, async () => {
      const roles = resolveFileText(this.manifest);
      const { kind, parent } = roles;
      const declaration = this.published.kinds.find(one => one.name === kind);
      const blobField = declaration?.fields.find(one => one.name === roles.blob);
      const pathField = declaration?.fields.find(one => one.name === roles.path);
      if (roles.repositories.size === 0 || declaration === undefined || blobField === undefined || pathField === undefined || parent === undefined) return {};
      await this.prepareSourceRead();
      const modeField = declaration.fields.find(one => one.name === roles.mode);
      const parentFile = parent.direction === 'from' ? 'from_node' : 'to_node';
      const parentRepository = parent.direction === 'from' ? 'to_node' : 'from_node';
      type Match = { uid: string | null; blob: unknown; mode: unknown; vertices?: string[]; edges?: string[] };

      const lookup = async (resolutionIds?: readonly string[]) => {
        const sql = new Sql();
        const wantedPath = sql.param(path, '::text');
        const narrow = pathField.type === 'text';
        const pathSubject = narrow && this.hasMerges && !declaration.key.includes(pathField.name)
          ? `graph_assertion_target(subject.to_node,path_opinion.assertion_id,${this.contexts[0]},${sql.param(this.validAt, '::timestamptz')},${sql.param(this.recordedAt, '::timestamptz')})`
          : this.canonicalNode('subject.to_node');
        const candidates = narrow ? `path_candidates AS MATERIALIZED (
          SELECT DISTINCT ${pathSubject} AS id
          FROM "${assertionValueTableName(kind, 'vertex', pathField.name)}" path_opinion
          JOIN assertion_vertex_subject attachment USING (assertion_id) JOIN edge subject ON subject.id=attachment.subject_edge_id
          WHERE path_opinion.value=${wantedPath}
        ),` : '';
        const pathValue = this.assertionExpr('vertex', kind, pathField, 'n', sql, undefined, resolutionIds ?? []);
        const blobValue = this.assertionExpr('vertex', kind, blobField, 'n', sql, undefined, resolutionIds ?? []);
        const modeValue = modeField === undefined ? 'NULL' : this.assertionExpr('vertex', kind, modeField, 'n', sql, undefined, resolutionIds ?? []);
        const linked = `linked AS MATERIALIZED (
          SELECT n.id AS file_id,e.id AS edge_id,repository.id AS repo_id
          FROM node n JOIN entity k ON k.id=n.entity_id
          ${narrow ? 'JOIN path_candidates ON path_candidates.id=n.id' : ''}
          JOIN edge e ON e.${parentFile}=n.id JOIN entity ek ON ek.id=e.entity_id
          JOIN node repository ON repository.id=e.${parentRepository} JOIN entity rk ON rk.id=repository.entity_id
          WHERE k.name=${sql.param(kind, '::text')} AND ek.name=${sql.param(parent.edge, '::text')}
            AND repository.key->>(${sql.param(JSON.stringify(Object.fromEntries(roles.repositories)), '::jsonb')}->>rk.name)=${sql.param(repository, '::text')}
        )`;
        const found = `SELECT n.uid::text AS uid, ${blobValue} AS blob, ${modeValue} AS mode
          FROM linked JOIN node n ON n.id=linked.file_id JOIN node repository ON repository.id=linked.repo_id
          JOIN edge e ON e.id=linked.edge_id
          WHERE ${pathValue}=${wantedPath}
            AND ${this.active('vertex', 'n', new Set([kind]), resolutionIds ?? [])}
            AND ${this.active('vertex', 'repository', new Set(roles.repositories.keys()), resolutionIds ?? [])}
            AND ${this.active('edge', 'e', new Set([parent.edge]), resolutionIds ?? [])} LIMIT 2`;
        if (resolutionIds !== undefined) return (await this.tx.query<Match>(`WITH ${candidates} ${linked} ${found}`, sql.params)).rows;

        // A resolution can change membership as well as the blob. Probe anchors before applying path or activity
        // selection, starting at the linked candidates. The usual lookup still returns just the matching file row.
        const vertices = 'SELECT file_id AS id FROM linked UNION SELECT repo_id AS id FROM linked';
        const edges = 'SELECT DISTINCT edge_id AS id FROM linked';
        const anchors = scopedDisputeAnchorsSql(vertices, edges, this.hasMerges);
        return (await this.tx.query<Match>(`WITH ${candidates} ${linked}, disputed AS MATERIALIZED (
          SELECT ARRAY(${vertices}) AS vertices, ARRAY(${edges}) AS edges
          WHERE CASE WHEN ${edgeKindPresentSql('system.dispute-anchor')} THEN EXISTS (${anchors}) ELSE FALSE END
        ), found AS (${found})
        SELECT found.*, NULL::bigint[] AS vertices, NULL::bigint[] AS edges FROM found WHERE NOT EXISTS (SELECT 1 FROM disputed)
        UNION ALL SELECT NULL, NULL, NULL, vertices, edges FROM disputed`, sql.params)).rows;
      };

      let matches = await lookup();
      const disputed = matches[0];
      if (disputed?.uid === null && disputed.vertices !== undefined && disputed.edges !== undefined) {
        const slots = await this.readDisputeSlots({ vertex: disputed.vertices.map(Number), edge: disputed.edges.map(Number), hasMerges: this.hasMerges });
        matches = await lookup(resolvedAssertions(slots));
      }
      if (matches.length > 1 || ['120000', '160000'].includes(String(matches[0]?.mode))) return null;
      const candidate = matches[0]?.blob;
      return { fileId: matches[0]?.uid ?? undefined, blob: typeof candidate === 'string' && candidate !== '' ? candidate : undefined };
    });
  }

  /**
   * One file's text, read by the blob the graph names (decision 0037): the entity is found by the roles the product
   * declares, and the bytes are read by the role that answers a read — never from a working copy.
   */
  private async sourceOf(args: Record<string, unknown>): Promise<unknown> {
    return await withSpan('graph.sourceOf', {}, async () => {
      const repository = typeof args['repository'] === 'string' ? args['repository'] : '';
      const path = typeof args['path'] === 'string' ? args['path'] : '';
      if (repository === '' || path === '') return null;
      const roles = resolveFileText(this.manifest);
      const { kind, exclusions } = roles;
      const declaration = this.published.kinds.find(one => one.name === kind);
      const own = this.sourceProduct?.own === repository;
      if (!own && !this.sourceProduct?.linked.includes(repository) && this.sourceProduct !== undefined) return null;
      if (!visibleSourcePath(path, exclusions)) return null;
      const held = typeof args['blob'] === 'string' ? args['blob'] : undefined;
      const integer = (value: unknown): number | undefined => typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
      const from = integer(args['from']);
      const to = integer(args['to']);
      const fromColumn = integer(args['fromColumn']);
      const range = { ...(held === undefined ? {} : { blob: held }), ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), ...(fromColumn === undefined ? {} : { fromColumn }) };
      const snapshot = args['evidenceTarget'];
      if (snapshot != null) {
        if (typeof snapshot !== 'string' || !z.uuid().safeParse(snapshot).success
          || (args['from'] != null && from === undefined) || (args['to'] != null && to === undefined)
          || (args['fromColumn'] != null && fromColumn === undefined) || (to !== undefined && to < (from ?? 1))) return null;
        await this.prepareSourceRead();
        return await this.retainedSourceOf(snapshot, repository, path, declaration, roles, range);
      }
      if (this.readText === undefined) return null;
      const selected = own ? { fileId: undefined, blob: undefined } : await this.fileBlob(repository, path);
      if (selected === null) return null;
      const { fileId, blob } = selected;
      if (blob === undefined) {
        if (own) {
          const stored = await publishedSourceText(this.tx, this.manifest, path);
          if (stored !== undefined) return sourceTextOf(stored, range);
        }
        const answer = await this.readPinnedText?.(repository, path, exclusions, range);
        return answer == null ? null : { ...answer, fileId, fileKind: fileId === undefined ? undefined : kind };
      }
      const { moved, ...lines } = sourceRange(blob, range);
      const answer = await this.readText({ repository, path, blob, moved, ...lines });
      return answer == null ? null : { ...answer, fileId, fileKind: kind };
    });
  }

  private async root(field: string, args: Record<string, unknown>): Promise<unknown> {
    return await withSpan('graph.root.resolve', {}, async () => {
      const lang = typeof args['lang'] === 'string' ? args['lang'] : undefined;
      if (field === 'pageJournal') {
        return await this.pageJournal(String(args['id']), args['run'] as string | null | undefined, lang);
      }
      if (field === 'entityByKey') {
        const kind = typeof args['kind'] === 'string' ? args['kind'] : '';
        const key = args['key'];
        if (!this.published.kinds.some((one) => one.name === kind) || key === null || typeof key !== 'object' || Array.isArray(key)) return null;
        const rows = await this.tx.query<Record<string, unknown>>(
          `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity
           FROM node alias JOIN node n ON n.id=${this.canonicalNode('alias.id')} JOIN entity en ON en.id=alias.entity_id
           WHERE en.name=$1 AND alias.key=$2::jsonb AND ${this.active('vertex', 'n', new Set([kind]))} LIMIT 1`,
          [kind, JSON.stringify(key)]);
        return rows.rows[0] === undefined ? null : this.entityFromRow(rows.rows[0], lang) ?? null;
      }
      if (field === 'entity') {
        const id = typeof args['id'] === 'string' ? args['id'] : '';
        if (id === '') return null;
        const row = await this.metadataEntityRow(id);
        if (row === null) return null;
        if (row['entity'] === 'manifest.kind') {
          const value = await this.catalogueEntry({
            nodeId: String(row['node_id']), uid: String(row['uid']), name: String((row['key'] as { name: string }).name),
          });
          return this.catalogueEntityValue(value, lang);
        }
        return this.entityFromRow(row, lang) ?? null;
      }
      const kind = this.kindByRoot.get(field);
      if (kind !== undefined) return this.listOfKind(kind, args as ConnectionArgs, lang);
      if (field.endsWith('Aggregate') && this.kindByRoot.has(field.slice(0, -'Aggregate'.length))) {
        const held = this.kindByRoot.get(field.slice(0, -'Aggregate'.length))!;
        return this.aggregateOfKind(held, args['where'] as Readonly<Record<string, unknown>> | undefined, lang);
      }
      if (field === 'cochange') return this.cochange(args, lang);
      if (field === 'contributors') return this.contributors(args, lang);
      if (field === 'catalogueDependencies') return this.catalogueDependencies(lang);
      if (field === 'logs') return this.logs === undefined ? null : this.logs(args);
      if (field === 'related') return this.related(args, lang);
      if (field === 'relatedHierarchy') return this.relatedHierarchy(args, lang);
      if (field === 'catalogueEntity') {
        const value = (await this.catalogueData()).byName.get(typeof args['name'] === 'string' ? args['name'] : '');
        if (value === undefined) throw new GraphRefusal('/name', 'declared catalogue kind', args['name']);
        return this.catalogueEntityValue(value, lang);
      }
      if (field === 'allCatalogueEntity') return this.allCatalogue(args as ConnectionArgs, lang);
      if (field === 'home') return this.home(lang);
      if (field === 'source') return await this.sourceOf(args);
      if (field === 'bootstrap') return this.bootstrap();
      if (field === 'navigation') return this.navigation(lang);
      if (field === 'catalogueIndex') return this.catalogueIndex(lang);
      // The templates a page draws are the graph's entities (the owner's decision of 2026-11-15): their findings are read from
      // the same revision the page is read at, and no folder is opened here.
      if (field === 'templateFindings') return checkProductTemplates(this.templateFiles, this.templateBodies, this.templateFindings, this.manifest).map((finding) => ({ ...finding, file: join(this.folder, finding.file) }));
      return null;
    });
  }

  /** One page of a kind's vertices, filtered and ordered in SQL over the agreed values; the total is before the cursor. */
  private async pageJournal(uid: string, run: string | null | undefined, lang: string | undefined): Promise<unknown> {
    const row = await this.metadataEntityRow(uid);
    // A run-scoped journal can open a retired subject. Its history must contain that run's retraction.
    const retired = row === null;
    const subject = row ?? (typeof run !== 'string' || run === '' ? undefined
      : (await withSpan('graph.journal.retired-subject', {}, () => this.tx.query<Record<string, unknown>>(
        `SELECT n.id::text AS node_id, en.name AS entity FROM node n
         JOIN entity en ON en.id=n.entity_id WHERE n.uid=$1::uuid`, [uid]))).rows[0]);
    const kind = this.published.kinds.find(one => one.name === subject?.['entity']);
    if (subject === undefined || kind === undefined) return null;

    const fileRole = resolveFileText(this.manifest);
    const fileKind = this.published.kinds.find(one => one.name === fileRole.kind);
    const removedAt = fileKind?.fields.find(field => field.name === fileRole.removedAt && field.type === 'timestamp')?.name;
    const binding = this.manifest.semanticBindings?.get(SYSTEM_QUESTION);
    const questionText = binding?.fields['questionText'];
    const question = binding === undefined || questionText === undefined ||
      !this.published.edges.some(edge => edge.name === 'question-about') ? undefined : {
        kind: binding.kind, text: questionText, answer: binding.fields['answerText'], resolvedAt: binding.fields['resolvedAt'],
        about: 'question-about',
      };
    const declaredContract = this.declaredContract;
    const pageRelations = new Set(declaredContract.edge.filter(edge => edge.capability !== 'system' &&
      (edge.from.includes(kind.name) || edge.from.includes('any'))).map(edge => edge.name));
    return await readPageJournal({
      tx: this.tx,
      snapshot: { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts,
        contextRecordedThrough: this.contextRecordedThrough, projectMergedSubjects: this.hasMerges,
        resolvedAssertionIds: this.resolutionAssertionIds, includeEvidence: false },
      question,
      questionEdge: 'question-about',
      relations: this.published.edges.filter(edge => pageRelations.has(edge.name)),
      vertexKinds: this.readContract.vertex.map(kind => kind.name),
      activeQuestionEdge: question === undefined ? 'FALSE' : this.active('edge', 'e', new Set(['question-about'])),
      author: async id => await this.root('entity', { id, lang }),
      file: fileKind === undefined || !fileKind.fields.some(field => field.name === fileRole.path) ? undefined : {
        kind: fileKind, blob: fileRole.blob, path: fileRole.path, removedAt, exclusions: fileRole.exclusions,
      },
    }, Number(subject['node_id']), kind, run, [...new Set([lang ?? this.lang, this.fallbackLang, null])], retired);
  }

  private async listOfKind(kind: PublishedKind, args: ConnectionArgs, lang: string | undefined, ownerName?: string): Promise<unknown> {
    const sql = new Sql();
    const kindName = sql.param(kind.name, '::text');
    const where = [
      this.vertexWhere(kind, args.where, sql, 'n', lang),
      ownerName === undefined ? '' : this.keyOwnerNameFilter(kind, sql, ownerName),
    ].filter(Boolean).join(' AND ');
    const order = this.vertexOrder(kind, args.orderBy, sql, 'n', lang);
    const first = clampFirst(args.first);
    const selectOrder = order.keys.map((one) => `${one.expr} AS "order_${String(one.at)}"`).join(', ');
    const afterKeys = order.keys.map((one) => ({ ...one, expr: `"order_${String(one.at)}"` }));
    const after = this.afterClause(afterKeys, args.after, sql, 'node_id::bigint');
    const pageOrder = [...order.keys.map(one => `"order_${one.at}" ${one.direction} NULLS ${one.nulls}`), 'node_id'].join(', ');
    const answer = await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const share = this.memberIds.has(kind.name)
        || [...this.aggregateQueue.values()].some(({ aggregate }) => aggregate.kind.name === kind.name);
      const active = share ? await this.memberSet(kind.name, sql) : this.activeSet('vertex', new Set([kind.name]));
      const filtered = where === '' && selectOrder === '' && !this.hasMerges
        ? `SELECT subject_id AS node_id FROM (${active}) active`
        : `SELECT n.id AS node_id${selectOrder === '' ? '' : `, ${selectOrder}`}
           FROM (${active}) active JOIN node n ON n.id=active.subject_id
           WHERE n.entity_id=(SELECT id FROM entity WHERE name=${kindName})${this.canonicalAlias('n')}${where === '' ? '' : ` AND (${where})`}`;
      const statementSql = `WITH filtered AS (${filtered}
       ), page AS (
         SELECT * FROM filtered${after === '' ? '' : ` WHERE ${after}`}
         ORDER BY ${pageOrder} LIMIT ${sql.param(first + 1, '::int')}
       )
       SELECT page.*, page.node_id::text AS cursor_id, n.uid::text AS uid, n.key, ${kindName} AS entity, total.n AS total
       FROM (SELECT count(*) AS n FROM filtered) total
       LEFT JOIN page ON TRUE
       LEFT JOIN node n ON n.id=page.node_id
       ORDER BY ${pageOrder}`;
      span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
      const answer = await this.tx.query<Record<string, unknown>>(statementSql, sql.params);
      span.setAttribute('db.rows', answer.rows.length);
      return answer;
    });
    const values = answer.rows.filter((row) => row['node_id'] !== null)
      .map((row) => this.entityFromRow({ ...row, node_id: row['cursor_id'] }, lang)).filter((one): one is EntityValue => one !== undefined);
    const total = Number(answer.rows[0]?.['total'] ?? 0);
    const page = values.slice(0, first);
    const cursorOf = (at: number, node: EntityValue): string => encodeCursor({ o: order.keys.map((one) => answer.rows[at]![`order_${String(one.at)}`] ?? null), id: node.nodeId });
    return {
      edges: page.map((node, at) => ({ cursor: cursorOf(at, node), node })),
      pageInfo: { endCursor: page.length === 0 ? null : cursorOf(page.length - 1, page[page.length - 1]!), hasNextPage: values.length > first },
      totalCount: total,
    };
  }

  private async home(lang: string | undefined): Promise<unknown> {
    this.homePending ??= this.readHome();
    const row = await this.homePending;
    if (row === undefined) return null;
    if (String(row['entity']) === 'manifest.kind') await this.catalogueData();
    return this.entityFromRow(row, lang) ?? null;
  }

  private async readHome(): Promise<Record<string, unknown> | undefined> {
    return await withSpan('graph.home.read', {}, async () => {
      const product = this.manifest.productHome;
      if (product === undefined) return undefined;
      const rows = await this.tx.query<Record<string, unknown>>(
        `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity
         FROM node n JOIN entity en ON en.id = n.entity_id WHERE en.name = $1 AND n.key=$2::jsonb AND ${this.active('vertex', 'n', new Set([product.kind]))}`,
        [product.kind, JSON.stringify(product.key)],
      );
      return rows.rows[0];
    });
  }

  /** An identity absent from this SQL snapshot cannot contribute a visible fact at any graph time. */
  private async kindsWithRecords(names: readonly string[], table: 'node' | 'edge' = 'node'): Promise<Set<string>> {
    const { rows } = await withSpan('db.query', { 'db.system': 'postgres' }, () => this.tx.query<{ name: string }>(
      `SELECT en.name
       FROM entity en
       WHERE en.name = ANY($1::text[]) AND EXISTS (SELECT 1 FROM ${table} WHERE entity_id = en.id)`,
      [names],
    ));
    return new Set(rows.map(({ name }) => name));
  }

  /** The catalogue's word for a kind in the reader's language, else its English word, else the kind's name. */
  private kindWord(kind: string, lang: string | undefined): string {
    const decl = this.manifest.kinds.get(kind);
    const language = lang ?? this.lang;
    return decl?.labels?.[language]?.many ?? decl?.labels?.[this.fallbackLang]?.many ?? kind;
  }

  private async bootstrap(): Promise<unknown> {
    const home = entityOf(await this.home(undefined));
    return {
      structureRevision: this.structure,
      // The product's own language (its manifest's `language:`), so the wiki opens in it: the setting the wiki already
      // reads, and the one a first run writes (madarch-64o5.84).
      language: this.manifest.language ?? 'en',
      home: home === undefined ? null : { id: home.uid, kind: home.kind, template: this.templateOf(home, home.kind) },
      catalogueTemplate: this.productTemplates.catalogue,
      templates: this.productTemplates.templates,
      recordTemplates: [...this.productTemplates.records.entries()]
        .map(([kind, template]) => ({ kind, template }))
        .sort((left, right) => byCodePoint(left.kind, right.kind)),
      ownTemplates: [
        ...[...this.productTemplates.own.entries()].map(([id, template]) => ({ id, template })),
        // A catalogue entry's page is its kind's catalogue template, when the product names one for that kind.
        ...(await this.catalogueKinds())
          .map((entry) => ({ id: entry.uid, template: this.productTemplates.catalogueOf.get(entry.name) }))
          .filter((one): one is { id: string; template: string } => one.template !== undefined),
      ].sort((left, right) => byCodePoint(left.id, right.id)),
      roles: [...this.manifest.roles.keys()].sort(byCodePoint),
      // The groups each role lists first, as the manifest declares them: the sidebar reads no manifest of its own.
      roleLeads: [...this.manifest.roles.values()]
        .sort((left, right) => byCodePoint(left.name, right.name))
        .map((role) => ({ role: role.name, lead: [...role.lead] })),
    };
  }

  /**
   * The frame's one read (decision 0036, sections 6 and 7): the product's groups in the manifest's order and every kind
   * it declares, each with the count of the entities the graph holds and the id of its catalogue entry. The sidebar is
   * drawn from this answer alone, so the app names no kind of its own.
   */
  private async navigation(lang: string | undefined): Promise<unknown> {
    const language = lang ?? this.lang;
    const visible = [...this.manifest.kinds.values()].filter((kind) => kind.templatePolicy !== 'none')
      .sort((a, b) => {
        if (a.order === b.order) return 0;
        return (a.order ?? Infinity) - (b.order ?? Infinity);
      });
    const counts = await this.vertexCounts(visible.map(kind => kind.name));
    const catalogue = new Map((await this.catalogueKinds()).map(({ name, uid }) => [name, uid]));
    // The product's own name is the home entity's label, as the top bar and the product card show it.
    const home = entityOf(await this.home(language));
    const groups = [...this.manifest.groups.values()]
      .map((group) => ({
        name: group.name,
        labels: { ...group.labels },
        short: group.short === undefined ? null : { ...group.short },
        open: group.open === true,
        parent: group.parent ?? null,
      }));
    const kinds = visible
      .map((kind) => ({
        kind: kind.name,
        one: kind.labels?.[language]?.one ?? kind.labels?.[this.fallbackLang]?.one ?? kind.name,
        many: kind.labels?.[language]?.many ?? kind.labels?.[this.fallbackLang]?.many ?? kind.name,
        definition: kind.descriptions?.[language] ?? kind.descriptions?.[this.fallbackLang] ?? null,
        taken: catalogue.has(kind.name),
        authored: isPersonAuthored(kind),
        group: kind.group ?? null,
        nav: kind.nav ?? null,
        count: counts.get(kind.name) ?? 0,
        entryId: catalogue.get(kind.name) ?? null,
        purpose: kind.purpose ?? null,
        audience: kind.audience === undefined ? null : [...kind.audience],
        statusWorkflow: kind.statusWorkflow === undefined ? null : {
          field: kind.statusWorkflow.field,
          statuses: [...kind.statusWorkflow.statuses],
          satisfies: kind.statusWorkflow.satisfies === undefined ? null : [...kind.statusWorkflow.satisfies],
        },
      }));
    const purposes = [...(this.manifest.purposes?.values() ?? [])]
      .sort((left, right) => left.order - right.order || byCodePoint(left.id, right.id))
      .map((purpose) => ({ id: purpose.id, labels: { ...purpose.labels } }));
    return { product: home === undefined ? null : await this.labelOf(home), groups, kinds, purposes };
  }

  /**
   * The entity catalogue's own index (ALX-3059, slice 1): every kind the product declares, read from the published
   * declarations of the same snapshot — the menu keeps only the connected kinds, so this read is not the navigation's.
   * The engine's service vertices (a protected kind the manifest names as a prerequisite without declaring it) are left
   * out; a kind declared with `template-policy: none` stays, without an entry id, because it is a kind a person may
   * connect. The counts are one batched read, so a catalogue of five hundred kinds costs no query per row.
   */
  private async catalogueIndex(lang: string | undefined): Promise<unknown> {
    const language = lang ?? this.lang;
    const data = await this.catalogueData();
    const kinds = [...data.byName.values()]
      .filter((value) => this.manifest.kinds.has(value.name) || (this.manifest.catalog?.kinds.has(value.name) ?? false))
      .sort((left, right) => byCodePoint(left.name, right.name));
    const counts = await this.vertexCounts(kinds.map((value) => value.name));
    return {
      kinds: kinds.map((value) => {
        const kind = this.manifest.kinds.get(value.name);
        const policy = kind?.templatePolicy ?? (typeof value.entry['templatePolicy'] === 'string' ? value.entry['templatePolicy'] : 'none');
        // In the product: the product takes the kind and its policy shows a page or a member. A `none` kind the product
        // takes (it declares a graph contract) is still only available to connect, and `taken` alone does not say either.
        const inProduct = kind !== undefined && policy !== 'none';
        const subgroup = value.entry['subgroup'];
        return {
          key: value.name,
          one: this.catalogueWord(value, language, 'one'),
          many: this.catalogueWord(value, language, 'many'),
          definition: this.catalogueDefinition(value, language),
          group: typeof subgroup === 'string' ? subgroup : typeof value.entry['group'] === 'string' ? value.entry['group'] : null,
          count: counts.get(value.name) ?? 0,
          inProduct,
          templatePolicy: policy,
          entryId: inProduct ? value.uid : null,
        };
      }),
      groups: [...this.manifest.groups.values()].map((group) => ({
        name: group.name,
        labels: { ...group.labels },
        short: group.short === undefined ? null : { ...group.short },
        open: group.open === true,
        parent: group.parent ?? null,
      })),
    };
  }

  /**
   * Count visible vertices in one aggregate. Narrow its existence tables to kinds with identities in the snapshot.
   */
  async vertexCounts(wanted: readonly string[]): Promise<Map<string, number>> {
    await this.developmentSnapshot();
    const published = new Set(this.published.kinds.map(kind => kind.name));
    const candidates = wanted.filter(kind => published.has(kind));
    if (candidates.length === 0) return new Map();
    const present = await this.kindsWithRecords(candidates);
    const names = candidates.filter(kind => present.has(kind));
    if (names.length === 0) return new Map();
    const sql = new Sql();
    const kinds = sql.param(names, '::text[]');
    const found = await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const statementSql = `WITH active AS (${this.activeSet('vertex', new Set(names))})
        SELECT en.name AS kind, count(*)::int AS n
        FROM node n JOIN entity en ON en.id = n.entity_id JOIN active ON active.subject_id = n.id
        WHERE en.name = ANY(${kinds})${this.canonicalAlias('n')}
        GROUP BY en.name`;
      span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
      const answer = await this.tx.query<Record<string, unknown>>(statementSql, sql.params);
      span.setAttribute('db.rows', answer.rows.length);
      return answer;
    });
    return new Map(found.rows.map((row) => [String(row['kind']), Number(row['n'])]));
  }


  // ---- aggregates (decision 0036, section 4) ----------------------------------------------------------------

  /** One kind's aggregate object: its count, groups, buckets and ranking are answered field by field, each in SQL. */
  private aggregateOfKind(kind: PublishedKind, where: Readonly<Record<string, unknown>> | undefined, lang: string | undefined): AggregateValue {
    return { __aggregate: true, kind, where, lang };
  }

  /**
   * The kind's vertices under the aggregate's filter, with one field's agreed value: the one source every aggregate
   * field reads, so the filter is written once and the values are the values a page shows.
   */
  private async aggregateSource(aggregate: AggregateValue, wanted: readonly PublishedField[]) {
    const sql = new Sql();
    const { kind, lang } = aggregate;
    const fields = new Map<PublishedField, string>();
    const column = (field: PublishedField) => {
      const alias = fields.get(field) ?? `field_${fields.size}`;
      fields.set(field, alias);
      return alias;
    };
    const where = this.vertexWhere(kind, aggregate.where, sql, 'n', lang, field => `n.${column(field)}`);
    for (const field of wanted) column(field);
    const columns = [...fields];
    // Merge the membership and each field's one row per subject in a single group by id. Joining the independent
    // selections lets PostgreSQL underestimate every side and compare every selected field row with every member.
    const slots = (wanted?: PublishedField) => columns.map(([field, alias]) =>
      `${field === wanted ? 'value' : `NULL${castOf(field.type)}`} AS ${alias}`).join(', ');
    const active = await this.memberSet(kind.name, sql);
    const narrow = !this.hasMerges && columns.length > 0 && await this.memberIds.get(kind.name) !== undefined;
    const rows = columns.length === 0 ? 'members' : `(
      SELECT node_id, ${columns.map(([, alias]) => `(array_agg(${alias}) FILTER (WHERE ${alias} IS NOT NULL))[1] AS ${alias}`).join(', ')}
      FROM (
        SELECT node_id, true AS member, ${slots()} FROM members
        ${columns.map(([field]) => `UNION ALL SELECT subject_id, false, ${slots(field)} FROM (${this.aggregateValues(kind, field, sql, lang, narrow)}) opinions`).join('\n')}
      ) fields GROUP BY node_id HAVING bool_or(member)
    )`;
    const members = !this.hasMerges ? `SELECT subject_id AS node_id FROM (${active}) active` : `
      SELECT n.id AS node_id FROM node n JOIN (${active}) active ON active.subject_id=n.id
      WHERE n.entity_id=(SELECT id FROM entity WHERE name=${sql.param(kind.name, '::text')})${this.canonicalAlias('n')}`;
    return {
      sql: `WITH members AS MATERIALIZED (${members})
            SELECT n.* FROM ${rows} n
            ${where === '' ? '' : `WHERE ${where}`}`,
      params: sql.params,
      fields,
    };
  }

  private readAggregate(aggregate: AggregateValue, field: PublishedField | undefined, select: AggregateRead['select']): Promise<Record<string, unknown>[]> {
    const key = JSON.stringify([aggregate.kind.name, aggregate.lang ?? this.lang, aggregate.where]);
    const batch = this.aggregateQueue.get(key) ?? { aggregate, reads: [] };
    this.aggregateQueue.set(key, batch);
    const result = new Promise<Record<string, unknown>[]>((resolve, reject) => {
      batch.reads.push({ ...(field === undefined ? {} : { field }), select, resolve, reject });
    });
    this.aggregateFlush ??= scheduled(async () => {
      const queue = this.aggregateQueue;
      this.aggregateQueue = new Map();
      this.aggregateFlush = undefined;
      await Promise.all([...queue.values()].map(async ({ aggregate, reads }) => {
        try {
          // Counts and charts over the same filter share membership and each selected field in this snapshot.
          const source = await this.aggregateSource(aggregate, reads.flatMap(read => read.field === undefined ? [] : [read.field]));
          const projections = reads.map((read, index) => {
            const select = read.select(read.field === undefined ? '' : source.fields.get(read.field)!);
            return `to_jsonb(ARRAY(SELECT to_jsonb(result) FROM (${select}) result)) AS "r${index}"`;
          });
          const answer = await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
            const statementSql = `WITH v AS MATERIALIZED (${source.sql}) SELECT ${projections.join(', ')}`;
            span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
            const result = await this.tx.query<Record<string, Record<string, unknown>[]>>(statementSql, source.params);
            span.setAttribute('db.rows', result.rows.length);
            return result;
          });
          reads.forEach((read, index) => read.resolve(answer.rows[0]![`r${index}`]!));
        } catch (error) {
          for (const read of reads) read.reject(error);
        }
      }));
    });
    return result;
  }

  /** Select the field's opinion across the kind before joining it to the filtered set. */
  private aggregateValues(kind: PublishedKind, field: PublishedField, sql: Sql, lang: string | undefined, narrow: boolean): string {
    const table = assertionValueTableName(kind.name, 'vertex', field.name);
    const property = sql.param(field.name, '::text');
    const { validAt, recordedAt, contexts, contextRecordedThrough, resolutionAssertionIds } = this;
    const projected = this.hasMerges && !kind.key.includes(field.name);
    const recorded = sql.param(recordedAt, '::timestamptz');
    const subject = projected
      ? `graph_assertion_target(link.to_node,a.assertion_id,${sql.param(contexts[0], '::bigint')},${sql.param(validAt, '::timestamptz')},${recorded})`
      : 'link.to_node';
    const localized = field.type === 'text';
    const primary = localized ? sql.param(lang ?? this.lang, '::text') : '';
    const fallback = localized ? sql.param(this.fallbackLang, '::text') : '';
    // Assertions have exactly one typed value. Retractions have none and must still compete in their stream.
    const visibleContexts = sql.param(contexts, '::bigint[]');
    const kindName = narrow ? undefined : sql.param(kind.name, '::text');
    const valid = sql.param(validAt, '::timestamptz');
    const fences = Object.entries(contextRecordedThrough).flatMap(([context, sequence]) =>
      sequence === null ? [] : [`(a.context_id<>${sql.param(Number(context), '::bigint')} OR a.recorded_sequence<=${sql.param(sequence, '::bigint')})`]);
    const resolved = resolutionAssertionIds.length === 0 ? 'FALSE' : `a.assertion_id IN (
      SELECT id FROM node WHERE uid=ANY(${sql.param(resolutionAssertionIds, '::uuid[]')}))`;
    // Select the nearest visible stream before checking the valid instant, the same order as other item 25 reads.
    // The database assigns a unique recorded sequence, which also gives a total order to these picks.
    const oneContext = contexts.length === 1;
    // When membership is already bounded, PostgreSQL can join each field's candidates to it as a batch.
    const fence = narrow ? '' : 'OFFSET 0';
    return `WITH eligible AS (
      SELECT a.assertion_id, link.to_node AS original_subject_id, ${subject} AS subject_id, a.language,
        candidate.value, a.operation, a.valid_from, a.valid_to, a.recorded_sequence, source.to_node AS source,
        ${oneContext ? '' : `array_position(${visibleContexts},a.context_id) AS layer, `}${resolved} AS resolved,
        ${localized ? `CASE a.language WHEN ${primary} THEN 0 WHEN ${fallback} THEN 1 ELSE 2 END` : '0'} AS language_rank
      FROM (
        SELECT assertion_id,value FROM "${table}"
        UNION ALL SELECT assertion_id,NULL${castOf(field.type)} FROM assertion
          WHERE property=${property} AND operation='retract'
            AND context_id=ANY(${visibleContexts}) AND recorded_at<=${recorded}
      ) candidate
      CROSS JOIN LATERAL (
        SELECT a.* FROM assertion a
        WHERE a.assertion_id=candidate.assertion_id AND a.context_id=ANY(${visibleContexts}) AND a.recorded_at<=${recorded}
          ${fences.map(fence => `AND ${fence}`).join(' ')}
          ${localized ? `AND (a.language IS NULL OR a.language IN (${primary}, ${fallback}))` : ''}
        ${fence}
      ) a
      CROSS JOIN LATERAL (
        SELECT link.to_node FROM assertion_vertex_subject attachment JOIN edge link ON link.id=attachment.subject_edge_id
        ${narrow ? '' : `JOIN node original ON original.id=link.to_node AND original.entity_id=(SELECT id FROM entity WHERE name=${kindName})`}
        WHERE attachment.assertion_id=a.assertion_id
        ${fence}
      ) link
      ${narrow ? 'JOIN members ON members.node_id=link.to_node' : ''}
      CROSS JOIN LATERAL (
        SELECT to_node FROM edge WHERE from_node=a.assertion_id
          AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
        ${fence}
      ) source
    )${oneContext ? '' : `, layers AS (
      SELECT *, min(layer) OVER (PARTITION BY original_subject_id,subject_id,source,language) AS nearest FROM eligible
    )`}, streams AS (
      SELECT DISTINCT ON (original_subject_id,subject_id,source,language) * FROM ${oneContext ? 'eligible' : 'layers'}
      WHERE ${oneContext ? '' : 'layer=nearest AND '}valid_from<=${valid} AND (valid_to IS NULL OR valid_to>${valid})
      ORDER BY original_subject_id,subject_id,source,language,recorded_sequence DESC
    ), opinions AS (
      SELECT DISTINCT ON (subject_id,language) * FROM streams WHERE operation='assert'
      ORDER BY subject_id,language,resolved DESC,valid_from DESC,recorded_sequence DESC
    )
    SELECT DISTINCT ON (subject_id) subject_id,value FROM opinions
    ORDER BY subject_id,language_rank,valid_from DESC,recorded_sequence DESC`;
  }

  /** One field of an aggregate, sharing its kind's filtered rows with the other fields at this level. */
  private async aggregateField(aggregate: AggregateValue, name: string, args: Record<string, unknown>): Promise<unknown> {
    const { kind, lang } = aggregate;
    if (name === 'count') {
      const key = JSON.stringify([kind.name, lang ?? this.lang, aggregate.where]);
      const held = this.aggregateCounts.get(key);
      if (held !== undefined) return await held;
      const count = this.readAggregate(aggregate, undefined, () => 'SELECT count(*)::int AS n FROM v')
        .then(rows => Number(rows[0]?.n ?? 0));
      this.aggregateCounts.set(key, count);
      return await count;
    }
    const fieldName = typeof args['field'] === 'string' ? args['field'] : '';
    const field = this.fieldsByType.get(kindTypeNameOf(kind.name))?.get(fieldName);
    if (field === undefined) throw new GraphRefusal('/field', `field of ${kind.name}`, fieldName);
    if (name === 'histogram' && !['integer', 'bigint', 'timestamp'].includes(field.type)) throw new GraphRefusal('/field', 'numeric or timestamp field', fieldName);
    if (name === 'groupBy') {
      const limit = boundedInteger(args['limit'], 20, 0, 20, '/limit');
      const rows = await this.readAggregate(aggregate, field, column =>
        `SELECT to_jsonb(${column}) AS key, count(*)::int AS n FROM v
         GROUP BY ${column} ORDER BY n DESC, ${column} ${field.type === 'text' ? 'COLLATE "C" ' : ''}ASC NULLS LAST LIMIT ${String(limit)}`);
      return rows.map((row) => ({ key: row.key, count: Number(row.n) }));
    }
    if (name === 'histogram') {
      const supplied = args['bounds'];
      if (!Array.isArray(supplied) || supplied.some((one, at) => typeof one !== 'number' || !Number.isFinite(one) || (at > 0 && one <= Number(supplied[at - 1])))) throw new GraphRefusal('/bounds', 'strictly increasing finite numeric bounds', supplied);
      const bounds = supplied as number[];
      // A timestamp's histogram counts its age in days, so a bucket says how long ago; a number's counts the value.
      const edges: (number | null)[] = [null, ...bounds, null];
      const buckets = edges.slice(0, -1).map((from, at) => {
        const to = edges[at + 1] ?? null;
        const clause = from === null && to === null ? 'TRUE'
          : from === null ? `m < ${String(to)}` : to === null ? `m >= ${String(from)}` : `m >= ${String(from)} AND m < ${String(to)}`;
        return { clause, from, to };
      });
      const rows = await this.readAggregate(aggregate, field, column => {
        const measured = field.type === 'timestamp' ? `EXTRACT(EPOCH FROM (now() - ${column})) / 86400` : `${column}::numeric`;
        return `WITH m AS (SELECT ${measured} AS m FROM v WHERE ${column} IS NOT NULL),
         b AS (SELECT * FROM (VALUES ${buckets.map((_, at) => `(${String(at)})`).join(', ')}) AS t(at))
         SELECT b.at, ${buckets.map((one, at) => `count(*) FILTER (WHERE b.at = ${String(at)} AND ${one.clause})`).join(' + ')}::int AS n
         FROM m CROSS JOIN b GROUP BY b.at ORDER BY b.at`;
      });
      const counted = new Map(rows.map((row) => [Number(row.at), Number(row.n)]));
      return buckets.map((one, at) => ({ from: one.from, to: one.to, count: counted.get(at) ?? 0 }));
    }
    if (name === 'topN') {
      const n = boundedInteger(args['n'], RANKED_ROWS.default, 0, RANKED_ROWS.max, '/n');
      const found = await this.readAggregate(aggregate, field, column => {
        // Keep bigint values and node ids exact when the result crosses the JSON batch boundary.
        const value = field.type === 'bigint' ? `v.${column}::text` : `v.${column}`;
        return `SELECT v.node_id::text, ${value} AS value FROM v WHERE v.${column} IS NOT NULL
         ORDER BY v.${column} DESC NULLS LAST, v.node_id ASC LIMIT ${String(n)}`;
      });
      const ids = found.map((row) => String(row['node_id']));
      const nodes = ids.length === 0 ? [] : (await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
        const statementSql = `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity FROM node n JOIN entity en ON en.id = n.entity_id WHERE n.id = ANY($1::bigint[])`;
        span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
        const answer = await this.tx.query<Record<string, unknown>>(statementSql, [ids]);
        span.setAttribute('db.rows', answer.rows.length);
        return answer;
      })).rows;
      const byId = new Map(nodes.map((row) => [String(row['node_id']), this.entityFromRow(row, lang)]));
      return found
        .map((row) => ({ node: byId.get(String(row['node_id'])), value: row['value'] }))
        .filter((one) => one.node !== undefined);
    }
    return null;
  }

  /**
   * The rows of one relation of one entity (decision 0036, section 3 read as a root): the links of an edge kind that
   * leave the entity — or arrive at it, under `inverse` — ordered by the entity they reach, with the edge each link is,
   * the page's cursor and the reader's language carried to the other end.
   *
   * One link is one row, so two constraints between the same two entities are two rows and an entity's link to itself is
   * its own row; nothing the graph holds is folded away by the entity it happens to reach. Every resolver of a level
   * states its entity here, and the statement is made once for all of them (`flushRelated`), so a picture of a hundred
   * entities costs the statements of a picture of one.
   */
  private async related(args: Record<string, unknown>, lang: string | undefined): Promise<unknown> {
    const uid = typeof args['id'] === 'string' ? args['id'] : '';
    const edgeName = typeof args['edge'] === 'string' ? args['edge'] : '';
    const inverse = args['inverse'] === true;
    if (uid === '' || edgeName === '') return { edges: [], pageInfo: { endCursor: null, hasNextPage: false }, totalCount: 0 };
    const edge = this.published.edges.find((one) => one.name === edgeName);
    const depth = Math.trunc(Number(args['depth'] ?? 1));
    if (depth < 1 || depth > 3) throw new GraphRefusal('/depth', 'integer from 1 to 3', depth);
    const requestedKinds = Array.isArray(args['kinds']) ? args['kinds'] as string[] : undefined;
    const kinds = requestedKinds ?? (inverse ? edge?.from : edge?.to) ?? [];
    const kind = kinds.length === 1 ? this.published.kinds.find((one) => one.name === kinds[0]) : undefined;
    if (kind === undefined && (args['where'] != null || Array.isArray(args['orderBy']) && args['orderBy'].length > 0)) {
      throw new GraphRefusal('/kinds', 'one declared target kind for related where or orderBy', kinds);
    }
    const question: RelatedQuestion = {
      edgeName, inverse, depth, first: clampFirst(args['first'] as number | null | undefined),
      ...(requestedKinds === undefined ? {} : { kinds: requestedKinds }),
      ...(args['where'] === undefined || args['where'] === null ? {} : { where: args['where'] as Readonly<Record<string, unknown>> }),
      ...(Array.isArray(args['orderBy']) ? { orderBy: args['orderBy'] as readonly Readonly<Record<string, unknown>>[] } : {}),
      ...(typeof args['after'] === 'string' ? { after: args['after'] } : {}),
    };
    const key = `${JSON.stringify(question)}\u0000${lang ?? this.lang}`;
    this.relatedQueue ??= new Map();
    const queued = this.relatedQueue.get(key) ?? { question, uids: new Set<string>(), ...(lang === undefined ? {} : { lang }) };
    queued.uids.add(uid);
    this.relatedQueue.set(key, queued);
    this.relatedFlush ??= scheduled(() => this.flushRelated());
    await this.relatedFlush;
    const held = this.relatedCache.get(key)?.get(uid) ?? { links: [], total: 0 };
    const page = held.links.slice(0, question.first);
    return {
      edges: page.map((link) => ({ cursor: link.cursor, node: link.node, edgeId: link.edgeId })),
      pageInfo: { endCursor: page.length === 0 ? null : page[page.length - 1]!.cursor, hasNextPage: held.links.length > question.first },
      totalCount: held.total,
      relationLabel: this.relationWord(edgeName, lang, inverse),
    };
  }

  /** An ownership step is described from the child to its single owner. */
  private projectionStep(value: unknown, path: string): ProjectionStep {
    const asked = value as { edge: string; direction: 'IN' | 'OUT' };
    const edge = this.published.edges.find(edge => edge.name === asked.edge);
    const declared = this.declaredContract.edge.find(edge => edge.name === asked.edge);
    const outgoing = asked.direction === 'OUT';
    const children = outgoing ? edge?.from : edge?.to;
    const owners = outgoing ? edge?.to : edge?.from;
    const ownership = outgoing ? declared?.cardinality.to : declared?.cardinality.from;
    if (edge === undefined || !this.visibleRelations.includes(edge.name) || edge.repeats || children?.length !== 1 || owners?.length !== 1
      || children[0] === 'any' || owners[0] === 'any' || children[0] === 'manifest.kind' || owners[0] === 'manifest.kind'
      || (ownership !== 'one' && ownership !== 'optional')) {
      throw new GraphRefusal(path, 'a declared step from one child kind to its single owner kind', value);
    }
    return {
      edge: edge.name, childKind: children[0]!, ownerKind: owners[0]!,
      childSide: outgoing ? 'from_node' : 'to_node', ownerSide: outgoing ? 'to_node' : 'from_node',
    };
  }

  /** SQL for a visible ownership step, shared by the ERD and the two-step count. */
  private projectionSql(sql: Sql) {
    const kindId = (name: string) => `(SELECT id FROM entity WHERE name=${sql.param(name, '::text')})`;
    const kindActive = (alias: string, kind: string) => `${alias}.entity_id=${kindId(kind)} AND ${this.active('vertex', alias, new Set([kind]))}`;
    const keyEdges = new Set(this.declaredContract.vertex.flatMap(kind => (kind.keyEdges ?? []).map(role => role.edge)));
    const keepsEndpoints = (edge: string) => !this.hasMerges || keyEdges.has(edge)
      || this.declaredContract.edge.some(kind => kind.name === edge && kind.capability === 'system');
    let endpoints: string | undefined;
    const selectors = () => endpoints ??= `${sql.param(this.contexts[0], '::bigint')},${sql.param(this.validAt, '::timestamptz')},${sql.param(this.recordedAt, '::timestamptz')}`;
    const adjacent = (seed: string, side: ProjectionStep['childSide'], edge: string, range = 'TRUE') => {
      const kind = kindId(edge);
      if (keepsEndpoints(edge)) {
        return `SELECT e.id, e.entity_id, e.from_node, e.to_node FROM edge e
          WHERE e.${side}=${seed} AND e.entity_id=${kind} AND ${range}`;
      }
      const endpoint = (side: 'from' | 'to') =>
        `graph_edge_endpoint(e.id,e.${side}_node,'${side}',${selectors()})`;
      return `SELECT * FROM (
        SELECT e.id, e.entity_id, ${endpoint('from')} AS from_node, ${endpoint('to')} AS to_node
        FROM (${mergedEdgeCandidatesSql(`SELECT ${seed}`, side, kind, range)}) e OFFSET 0
      ) effective WHERE effective.${side}=${seed}`;
    };
    const activeEdge = (alias: string, edge: string) => this.active('edge', alias, new Set([edge]));
    const owned = (step: ProjectionStep, seed: string, direction: 'children' | 'owners', boundary?: string) => {
      const children = direction === 'children';
      const near = children ? step.ownerSide : step.childSide;
      const far = children ? step.childSide : step.ownerSide;
      const target = children ? step.childKind : step.ownerKind;
      const range = boundary === undefined ? 'TRUE' : `e.${far}${boundary}`;
      return `SELECT DISTINCT candidate.endpoint AS id FROM (
        SELECT e.${far} AS endpoint, e.id, e.entity_id
        FROM (${adjacent(seed, near, step.edge, keepsEndpoints(step.edge) ? range : 'TRUE')}) e
        WHERE ${range} OFFSET 0
      ) candidate
      CROSS JOIN LATERAL (SELECT id FROM node n WHERE n.id=candidate.endpoint AND ${kindActive('n', target)} OFFSET 0) target
      WHERE ${activeEdge('candidate', step.edge)}`;
    };
    return { kindActive, adjacent, activeEdge, owned };
  }

  private async ownedLinkCount(entity: EntityValue, args: Record<string, unknown>): Promise<number> {
    const fields = this.projectionStep(args['fieldOwner'], '/fieldOwner');
    const link = this.published.edges.find(edge => edge.name === args['link']);
    if (entity.kind !== fields.ownerKind) throw new GraphRefusal('/fieldOwner', `an ownership step owned by ${entity.kind}`, args['fieldOwner']);
    if (link?.discriminatorOwner === undefined || !this.visibleRelations.includes(link.name)) {
      throw new GraphRefusal('/link', 'a declared link with an owner-scoped discriminator', args['link']);
    }
    if (link.discriminatorOwner.edge !== fields.edge || `${link.discriminatorOwner.side}_node` !== fields.childSide
      || link.from.length !== 1 || link.from[0] !== fields.childKind
      || link.to.length !== 1 || link.to[0] !== fields.childKind) {
      throw new GraphRefusal('/fieldOwner', 'the declared owner of the link discriminator', args['fieldOwner']);
    }
    const key = JSON.stringify([fields, link.name]);
    let batch = this.ownedLinkCounts.get(key);
    if (batch === undefined) {
      const ids = new Set<string>();
      const result = scheduled(async () => {
        this.ownedLinkCounts.delete(key);
        const sql = new Sql();
        const { kindActive, owned, adjacent, activeEdge } = this.projectionSql(sql);
        const { rows } = await withSpan('graph.owned-link-count.batch', {}, () => this.tx.query<{ parent: string; total: string }>(`
          SELECT parent.id::text AS parent, count(DISTINCT e.discriminator)::text AS total
          FROM node parent
          LEFT JOIN LATERAL (${owned(fields, 'parent.id', 'children')}) field ON TRUE
          LEFT JOIN LATERAL (
            SELECT original.discriminator FROM (${adjacent('field.id', 'from_node', link.name)}) e
            JOIN edge original ON original.id=e.id
            WHERE ${activeEdge('e', link.name)}
              AND EXISTS (SELECT 1 FROM node endpoint WHERE endpoint.id=e.to_node AND ${kindActive('endpoint', fields.childKind)})
          ) e ON TRUE
          WHERE parent.id=ANY(${sql.param([...ids], '::bigint[]')}) AND ${kindActive('parent', fields.ownerKind)}
          GROUP BY parent.id`, sql.params));
        return new Map(rows.map(row => [row.parent, Number(row.total)]));
      });
      batch = { ids, result };
      this.ownedLinkCounts.set(key, batch);
    }
    batch.ids.add(entity.nodeId);
    const count = (await batch.result).get(entity.nodeId);
    if (count === undefined) throw new GraphRefusal('/fieldOwner', 'a visible owner entity', entity.uid);
    return count;
  }

  private async relationCount(entity: EntityValue, args: Record<string, unknown>): Promise<number> {
    const members = this.projectionStep(args['members'], '/members');
    const fieldOwner = this.projectionStep(args['fieldOwner'], '/fieldOwner');
    if (members.childKind !== fieldOwner.ownerKind) {
      throw new GraphRefusal('/members', `an ownership step for ${fieldOwner.ownerKind}`, args['members']);
    }
    if (entity.kind !== members.ownerKind) {
      throw new GraphRefusal('/members', `an ownership step owned by ${entity.kind}`, args['members']);
    }

    const key = JSON.stringify([members, fieldOwner]);
    let batch = this.relationCounts.get(key);
    if (batch === undefined) {
      const ids = new Set<string>();
      const result = scheduled(async () => {
        this.relationCounts.delete(key);
        return await this.countOwnedTargets(ids, members, fieldOwner);
      });
      batch = { ids, result };
      this.relationCounts.set(key, batch);
    }
    batch.ids.add(entity.nodeId);
    const count = (await batch.result).get(entity.nodeId);
    if (count === undefined) throw new GraphRefusal('/members', 'a visible parent entity', entity.uid);
    return count;
  }

  private async countOwnedTargets(ids: ReadonlySet<string>, members: ProjectionStep, fieldOwner: ProjectionStep): Promise<Map<string, number>> {
    const sql = new Sql();
    const { kindActive, owned } = this.projectionSql(sql);
    const { rows } = await withSpan('graph.relation-count.batch', {}, () => this.tx.query<{ parent: string; total: string }>(`
      WITH parents AS MATERIALIZED (
        SELECT n.id FROM node n
        WHERE n.id=ANY(${sql.param([...ids], '::bigint[]')}) AND ${kindActive('n', members.ownerKind)}
      )
      SELECT parent.id::text AS parent, COUNT(DISTINCT target.id)::text AS total
      FROM parents parent
      LEFT JOIN LATERAL (
        SELECT field.id
        FROM (${owned(members, 'parent.id', 'children')}) member
        CROSS JOIN LATERAL (${owned(fieldOwner, 'member.id', 'children')}) field
      ) target ON TRUE
      GROUP BY parent.id`, sql.params));
    return new Map(rows.map(row => [row.parent, Number(row.total)]));
  }

  /** A flat page of identities. Limit the SQL page before joining the rows' display values or loading assertions. */
  private async relationProjection(args: Record<string, unknown>, cursor: ReturnType<typeof projectionCursor>, selections: ReturnType<typeof projectionSelections>) {
    const id = String(args['id']).toLowerCase();
    const lang = typeof args['lang'] === 'string' ? args['lang'] : this.lang;
    const fields = this.projectionStep(args['fieldOwner'], '/fieldOwner');
    const membersMode = args['mode'] === 'MEMBERS';
    if (membersMode !== (args['members'] != null)) {
      throw new GraphRefusal('/members', 'an ownership step in MEMBERS mode only', args['members']);
    }
    const members = membersMode ? this.projectionStep(args['members'], '/members') : undefined;
    if (members !== undefined && members.childKind !== fields.ownerKind) {
      throw new GraphRefusal('/members', `an ownership step for ${fields.ownerKind}`, args['members']);
    }
    const link = this.published.edges.find(edge => edge.name === args['link']);
    if (link === undefined ? (!membersMode || args['link'] != null)
      : !this.visibleRelations.includes(link.name) || ![link.from, link.to].every(ends => ends.includes(fields.childKind) || ends.includes('any'))) {
      throw new GraphRefusal('/link', `a declared link between ${fields.childKind} entities`, args['link']);
    }
    const names = [...new Set((args['linkFields'] as string[] | undefined) ?? [])].sort(byCodePoint);
    const linkFields = names.map(name => {
      const field = link?.fields.find(field => field.name === name && field.type !== 'json');
      if (field === undefined) throw new GraphRefusal('/linkFields', 'declared scalar link properties', name);
      return field;
    });
    const scope = sha256Hex(new TextEncoder().encode(JSON.stringify([
      this.folder, id, args['mode'], fields, members, link?.name, names, lang, this.contexts[0],
    ])));
    const stamp = await this.tx.query<{ sequence: string }>('SELECT coalesce(max(recorded_sequence),0)::text AS sequence FROM assertion');
    const revision = `${this.publication ?? ''}:${stamp.rows[0]!.sequence}`;
    if (cursor !== undefined && (cursor.scope !== scope || cursor.revision !== revision)) {
      throw new GraphRefusal('/after', 'cursor for this relation projection and graph revision', args['after']);
    }
    const sql = new Sql();
    const { kindActive, adjacent, activeEdge, owned } = this.projectionSql(sql);
    const uid = sql.param(id, '::uuid');
    const center = kindActive('n', members?.ownerKind ?? fields.ownerKind);
    const scopes: string[] = [`anchor AS MATERIALIZED (
      SELECT n.id FROM node requested JOIN node n ON n.id=${this.canonicalNode('requested.id')}
      WHERE requested.uid=${uid} AND ${center}
    )`];
    if (members === undefined) {
      const touch = (side: ProjectionStep['childSide']) => `SELECT e.id, e.from_node, e.to_node
        FROM central_fields f CROSS JOIN LATERAL (
          SELECT e.* FROM (${adjacent('f.id', side, link!.name)}) e WHERE ${activeEdge('e', link!.name)} OFFSET 0
        ) e`;
      scopes.push(
        `central_fields AS (${owned(fields, '(SELECT id FROM anchor)', 'children')})`,
        `touched AS MATERIALIZED (${touch('from_node')} UNION ${touch('to_node')})`,
        'touched_fields AS (SELECT from_node AS id FROM touched UNION SELECT to_node FROM touched)',
        `boxes AS (
          SELECT id FROM anchor UNION
          SELECT owner.id FROM touched_fields f
          CROSS JOIN LATERAL (${owned(fields, 'f.id', 'owners')}) owner
          WHERE EXISTS (SELECT 1 FROM node n WHERE n.id=f.id AND ${kindActive('n', fields.childKind)})
        )`,
        `fields AS (
          SELECT f.id, b.id AS owner FROM boxes b CROSS JOIN LATERAL (${owned(fields, 'b.id', 'children')}) f
        )`,
        `links AS (
          SELECT id, from_node, to_node FROM touched
          WHERE from_node IN (SELECT id FROM fields) AND to_node IN (SELECT id FROM fields)
        )`,
      );
    }

    const boxRows = (boundary?: string) => members === undefined ? 'SELECT id FROM boxes'
      : owned(members, '(SELECT id FROM anchor)', 'children', boundary);
    const memberFields = (boxBoundary: string | undefined, fieldBoundary: (box: string) => string | undefined) => `SELECT b.id AS owner, f.id
      FROM (${boxRows(boxBoundary)} ORDER BY id OFFSET 0) b
      CROSS JOIN LATERAL (${owned(fields, 'b.id', 'children', fieldBoundary('b.id'))} ORDER BY id OFFSET 0) f`;
    const memberLinks = (boxBoundary: string | undefined, fieldBoundary: (box: string) => string | undefined,
      edgeRange: (box: string, field: string) => string, limit?: string) => {
      if (link === undefined) return 'SELECT NULL::bigint AS owner, NULL::bigint AS id, NULL::bigint AS from_node, NULL::bigint AS to_node WHERE FALSE';
      // Test the far endpoint by its own ownership path. Link windows never build a set of every member field.
      const target = `SELECT 1 FROM node n
        CROSS JOIN LATERAL (${owned(fields, 'n.id', 'owners')}) owner
        CROSS JOIN LATERAL (${owned(members!, 'owner.id', 'owners')}) container
        WHERE n.id=e.to_node AND ${kindActive('n', fields.childKind)} AND container.id=(SELECT id FROM anchor)`;
      return `SELECT b.id AS owner, e.id, e.from_node, e.to_node
        FROM (${boxRows(boxBoundary)} ORDER BY id OFFSET 0) b
        CROSS JOIN LATERAL (
          SELECT e.id, e.from_node, e.to_node
          FROM (${owned(fields, 'b.id', 'children', fieldBoundary('b.id'))} ORDER BY id OFFSET 0) f
          CROSS JOIN LATERAL (
            SELECT e.* FROM (${adjacent('f.id', 'from_node', link.name, edgeRange('b.id', 'f.id'))} ORDER BY id OFFSET 0) e
            WHERE ${activeEdge('e', link.name)} AND EXISTS (${target})
            ORDER BY e.id ${limit === undefined ? 'OFFSET 0' : `LIMIT ${limit}`}
          ) e
          ORDER BY f.id, e.id ${limit === undefined ? 'OFFSET 0' : `LIMIT ${limit}`}
        ) e`;
    };
    const first = clampFirst(args['first'] as number | null | undefined);
    const pages: string[] = [];
    const emptyRows = `SELECT NULL::int AS row_type, NULL::bigint AS id, NULL::bigint AS sort_box, NULL::bigint AS sort_field,
      NULL::bigint AS owner, NULL::bigint AS from_node, NULL::bigint AS to_node WHERE FALSE`;
    if (selections.page) for (const rowType of [0, 1, 2]) {
      if ((cursor !== undefined && rowType < cursor.rowType) || (rowType === 2 && link === undefined)) continue;
      const after = cursor?.rowType === rowType ? cursor : undefined;
      const window = sql.param(first + 1, '::int');
      const remaining = pages.length === 0 ? window : `(${window} - (${pages.map(page => `(SELECT count(*) FROM ${page})`).join(' + ')}))`;
      const pageName = `page_${rowType}`;
      let rows: string;
      if (members === undefined) {
        const boundary = after === undefined ? '' : `WHERE id>${sql.param(after.id, '::bigint')}`;
        const source = ['boxes', 'fields', 'links'][rowType]!;
        const owner = rowType === 1 ? 'owner' : 'NULL::bigint';
        const ends = rowType === 2 ? 'from_node, to_node' : 'NULL::bigint AS from_node, NULL::bigint AS to_node';
        rows = `SELECT ${rowType} AS row_type, id, 0::bigint AS sort_box, 0::bigint AS sort_field, ${owner} AS owner, ${ends}
          FROM ${source} ${boundary} ORDER BY id LIMIT ${remaining}`;
      } else if (rowType === 0) {
        rows = `SELECT 0 AS row_type, id, 0::bigint AS sort_box, 0::bigint AS sort_field,
          NULL::bigint AS owner, NULL::bigint AS from_node, NULL::bigint AS to_node
          FROM (${boxRows(after === undefined ? undefined : `>${sql.param(after.id, '::bigint')}`)}) b ORDER BY id LIMIT ${remaining}`;
      } else {
        const box = after === undefined ? undefined : sql.param(after.box, '::bigint');
        const boxBoundary = box === undefined ? undefined : `>=${box}`;
        const field = after === undefined ? undefined : sql.param(rowType === 1 ? after.id : after.field, '::bigint');
        const fieldBoundary = (boxId: string) => field === undefined ? undefined
          : `${rowType === 1 ? '>' : '>='}CASE WHEN ${boxId}=${box} THEN ${field} ELSE 0 END`;
        if (rowType === 1) {
          rows = `SELECT 1 AS row_type, f.id, f.owner AS sort_box, 0::bigint AS sort_field, f.owner,
            NULL::bigint AS from_node, NULL::bigint AS to_node
            FROM (${memberFields(boxBoundary, fieldBoundary)}) f ORDER BY f.owner, f.id LIMIT ${remaining}`;
        } else {
          const edge = after === undefined ? undefined : sql.param(after.id, '::bigint');
          const edgeRange = (boxId: string, fieldId: string) => edge === undefined ? 'TRUE'
            : `e.id>CASE WHEN ${boxId}=${box} AND ${fieldId}=${field} THEN ${edge} ELSE 0 END`;
          rows = `SELECT 2 AS row_type, e.id, e.owner AS sort_box, e.from_node AS sort_field, NULL::bigint AS owner, e.from_node, e.to_node
            FROM (${memberLinks(boxBoundary, fieldBoundary, edgeRange, remaining)}) e
            ORDER BY e.owner, e.from_node, e.id LIMIT ${remaining}`;
        }
      }
      scopes.push(`${pageName} AS MATERIALIZED (${rows})`);
      pages.push(pageName);
    }
    const countFields = selections.fieldCount || selections.total;
    if (countFields) scopes.push(`field_count AS MATERIALIZED (
      SELECT count(*) AS n FROM ${members === undefined ? 'fields' : `(${memberFields(undefined, () => undefined)}) fields`}
    )`);
    const fieldCount = selections.fieldCount ? '(SELECT n FROM field_count)' : 'NULL';
    const total = selections.total ? `(SELECT count(*) FROM (${boxRows()}) boxes) + (SELECT n FROM field_count) +
      (SELECT count(*) FROM ${members === undefined ? 'links' : `(${memberLinks(undefined, () => undefined, () => 'TRUE')}) links`})` : 'NULL';
    scopes.push(`page AS MATERIALIZED (${pages.length === 0 ? emptyRows : pages.map(page => `SELECT * FROM ${page}`).join(' UNION ALL ')})`);
    const { rows } = await withSpan('graph.relation-projection.page', {}, () => this.tx.query<{
      row_type: number | null; id: string | null; sort_box: string | null; sort_field: string | null;
      uid: string | null; key: Record<string, unknown> | null; entity: string | null;
      owner_id: string | null; edge_id: string | null; discriminator: string | null; from_id: string | null; to_id: string | null;
      total: string | null; field_count: string | null;
    }>(`WITH ${scopes.join(',\n')}
      SELECT p.row_type, p.id::text, p.sort_box::text, p.sort_field::text, n.uid::text, n.key, kind.name AS entity, owner.uid::text AS owner_id,
        e.uid::text AS edge_id, e.discriminator, f.uid::text AS from_id, t.uid::text AS to_id, summary.total, summary.field_count
      FROM (SELECT (${total})::text AS total, (${fieldCount})::text AS field_count) summary
      LEFT JOIN page p ON TRUE
      LEFT JOIN node n ON p.row_type<>2 AND n.id=p.id LEFT JOIN entity kind ON kind.id=n.entity_id
      LEFT JOIN node owner ON owner.id=p.owner LEFT JOIN edge e ON p.row_type=2 AND e.id=p.id
      LEFT JOIN node f ON f.id=p.from_node LEFT JOIN node t ON t.id=p.to_node
      ORDER BY p.row_type,p.sort_box,p.sort_field,p.id`, sql.params));
    const selected = rows.filter(row => row.id !== null).slice(0, first);
    const edgeIds = selected.filter(row => row.row_type === 2).map(row => Number(row.id));
    const values = new Map<string, StoredAssertion[]>();
    const propertiesToRead = selections.linkEvidence ? [...names, '$exists'] : names;
    if (link !== undefined && edgeIds.length > 0 && propertiesToRead.length > 0) {
      const seen = await loadAssertions(this.tx, 'edge', link.name, propertiesToRead, edgeIds, {
        validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts,
        contextRecordedThrough: this.contextRecordedThrough, resolvedAssertionIds: this.resolutionAssertionIds,
        projectMergedSubjects: this.hasMerges, currentValues: true,
      }, selections.linkEvidence ? undefined : 'values');
      for (const assertion of seen) {
        const key = String(assertion.subjectId);
        const held = values.get(key) ?? [];
        held.push(assertion);
        values.set(key, held);
      }
    }
    const rowTypes = ['BOX', 'FIELD', 'LINK'] as const;
    const edges = selected.map(row => {
      const assertions = row.row_type === 2 ? values.get(row.id!) ?? [] : [];
      const properties = new Map(linkFields.map(field => {
        const candidates = this.languageAssertions(assertions.filter(assertion => assertion.property === field.name), field.type, lang);
        return [field.name, this.selection(candidates).selected?.value ?? null];
      }));
      const existence = selections.linkEvidence
        ? this.selection(assertions.filter(assertion => assertion.property === '$exists')).selected : null;
      const attachment = existence?.value === true && existence.evidenceAttachments.length === 1
        ? existence.evidenceAttachments[0] : undefined;
      const linkEvidence = attachment === undefined ? null : {
        targetUid: attachment.targetUid,
        locator: (JSON.parse(attachment.locator) as { locator: Record<string, unknown> }).locator,
      };
      return {
        cursor: encodeCursor({ o: ['relationProjection', scope, revision, this.validAt, this.recordedAt, row.row_type, row.sort_box, row.sort_field], id: row.id }),
        node: {
          rowType: rowTypes[row.row_type!], entity: row.row_type === 2 ? null : this.entityFromRow({ ...row, node_id: row.id }, lang),
          ownerId: row.owner_id, edgeId: row.edge_id, discriminator: row.discriminator, fromId: row.from_id, toId: row.to_id, properties, linkEvidence,
        },
      };
    });
    return {
      edges, totalCount: Number(rows[0]?.total ?? 0), fieldCount: Number(rows[0]?.field_count ?? 0),
      pageInfo: { endCursor: edges.at(-1)?.cursor ?? null, hasNextPage: rows[0]?.id != null && rows.length > first },
      relationLabel: link === undefined ? null : this.relationWord(link.name, lang, false),
    };
  }

  /**
   * The links of every entity that asked one `related` question at this level: one statement per question and language,
   * with each entity's own page cut from it. The walk is a set of reached nodes with a cycle guard; the rows are the
   * edges that leave those nodes, so a loop back to a reached node — the entity's own loop included — is a row of its own.
   */
  /**
   * Merge-aware neighbor edge lookup over a bounded set of node IDs (`seedsExpr`). When merges exist, probes only
   * candidate edges of the frontier nodes and their merge peers via `mergedEdgeCandidatesForKindsSql` instead of
   * scanning `graph_effective_edges` across the whole product.
   */
  private adjacentEdgesSql(
    sql: Sql,
    seedsExpr: string,
    seedArrayParam: string,
    side: 'from_node' | 'to_node',
    edgeNames: readonly string[],
  ): string {
    const keyEdges = new Set(this.declaredContract.vertex.flatMap((kind) => (kind.keyEdges ?? []).map((role) => role.edge)));
    const keepsEndpoints = (edge: string) => !this.hasMerges || keyEdges.has(edge)
      || this.declaredContract.edge.some((kind) => kind.name === edge && kind.capability === 'system');
    const directEdges = edgeNames.filter(keepsEndpoints);
    const mergedEdges = edgeNames.filter((edge) => !keepsEndpoints(edge));
    const kindCond = (names: readonly string[]): string => {
      if (names.length === 1) return `e.entity_id = (SELECT id FROM entity WHERE name = ${sql.param(names[0]!, '::text')})`;
      return `e.entity_id = ANY(ARRAY(SELECT id FROM entity WHERE name = ANY(${sql.param([...names], '::text[]')})))`;
    };
    const branches: string[] = [];
    if (directEdges.length > 0) {
      branches.push(`SELECT e.id, e.entity_id, en.name AS edge_name, e.from_node, e.to_node
        FROM (${seedsExpr}) seed
        CROSS JOIN LATERAL (
          SELECT e.id, e.entity_id, e.from_node, e.to_node
          FROM edge e
          WHERE e.${side} = seed.id AND ${kindCond(directEdges)}
          OFFSET 0
        ) e
        JOIN entity en ON en.id = e.entity_id`);
    }
    if (mergedEdges.length > 0) {
      const selectors = `${sql.param(this.contexts[0], '::bigint')},${sql.param(this.validAt, '::timestamptz')},${sql.param(this.recordedAt, '::timestamptz')}`;
      branches.push(`SELECT effective.id, effective.entity_id, en.name AS edge_name, effective.from_node, effective.to_node
        FROM (
          SELECT e.id, e.entity_id,
            graph_edge_endpoint(e.id, e.from_node, 'from', ${selectors}) AS from_node,
            graph_edge_endpoint(e.id, e.to_node, 'to', ${selectors}) AS to_node
          FROM (${mergedEdgeCandidatesForKindsSql(seedsExpr, side, kindCond(mergedEdges))}) e OFFSET 0
        ) effective
        JOIN entity en ON en.id = effective.entity_id
        WHERE effective.${side} = ANY(${seedArrayParam})`);
    }
    return branches.join(' UNION ALL ');
  }

  /**
   * Shared bounded breadth-first neighbor traversal used by both `related` (depth > 1) and `relatedHierarchy`.
   * Deduplicates at every depth level via `adjacentEdgesSql` so duplicate paths never exhaust node budgets and
   * merged graphs always probe via endpoint indexes.
   */
  private async traverseNeighbors(options: {
    readonly originUids: readonly string[];
    readonly steps: readonly TraversalStepSpec[];
    readonly maxDepth: number;
    readonly groupKinds: ReadonlySet<string>;
    readonly maxNodesPerOrigin?: number;
    readonly includeSelfLoops?: boolean;
    readonly detectTruncation?: boolean;
    readonly allowedTargetKinds?: ReadonlySet<string>;
  }): Promise<Map<string, TraversalBatchResult>> {
    return await withSpan('graph.traverseNeighbors.read', {}, async () => {
    const results = new Map<string, TraversalBatchResult>();
    for (const uid of options.originUids) {
      results.set(uid, { originFound: false, nodes: [], truncated: false });
    }
    if (options.originUids.length === 0 || options.steps.length === 0) return results;

    const originSql = new Sql();
    const originRows = (await this.tx.query<{ origin_uid: string; node_id: string }>(
      `SELECT requested.uid::text AS origin_uid, n.id::text AS node_id
       FROM node requested
       JOIN node n ON n.id = ${this.canonicalNode('requested.id')}
       WHERE requested.uid = ANY(${originSql.param([...options.originUids], '::uuid[]')})
         AND ${this.active('vertex', 'n')}`,
      originSql.params,
    )).rows;

    if (originRows.length === 0) return results;

    const outSteps = options.steps.filter((step) => step.direction === 'OUT');
    const inSteps = options.steps.filter((step) => step.direction === 'IN');
    const outOrderByEdge = new Map(outSteps.map((step) => [step.edge, step.viaOrder]));
    const inOrderByEdge = new Map(inSteps.map((step) => [step.edge, step.viaOrder]));
    const allEdgeNames = [...new Set(options.steps.map((step) => step.edge))];
    const activeReached = this.active('vertex', 'reached', options.allowedTargetKinds);

    interface GroupRef {
      readonly id: string;
      readonly uid: string;
      readonly key: unknown;
      readonly entity: string;
    }
    interface OriginState {
      readonly originUid: string;
      readonly originNodeId: string;
      readonly bestByNode: Map<string, TraversedNodeRow>;
      readonly expandedUngrouped: Set<string>;
      readonly expandedGrouped: Set<string>;
      frontier: { readonly seedId: string; readonly carryGroup: GroupRef | null }[];
      truncated: boolean;
      hitNodeCap: boolean;
    }

    const states: OriginState[] = originRows.map((row) => ({
      originUid: String(row.origin_uid),
      originNodeId: String(row.node_id),
      bestByNode: new Map(),
      expandedUngrouped: new Set(),
      expandedGrouped: new Set(),
      frontier: [{ seedId: String(row.node_id), carryGroup: null }],
      truncated: false,
      hitNodeCap: false,
    }));

    const buildHopQuery = (seedIds: readonly string[], excludeVisitedIds?: readonly string[], limitOne = false) => {
      const sql = new Sql();
      const seedParam = sql.param([...seedIds], '::bigint[]');
      const seedsExpr = `SELECT unnest(${seedParam}) AS id`;
      const branches: string[] = [];
      if (outSteps.length > 0) {
        const outEdges = outSteps.map((step) => step.edge);
        branches.push(`SELECT 'OUT'::text AS direction, e.from_node AS seed_id, e.id, e.entity_id, e.edge_name,
            e.from_node, e.to_node, e.to_node AS next_id
          FROM (${this.adjacentEdgesSql(sql, seedsExpr, seedParam, 'from_node', outEdges)}) e`);
      }
      if (inSteps.length > 0) {
        const inEdges = inSteps.map((step) => step.edge);
        branches.push(`SELECT 'IN'::text AS direction, e.to_node AS seed_id, e.id, e.entity_id, e.edge_name,
            e.from_node, e.to_node, e.from_node AS next_id
          FROM (${this.adjacentEdgesSql(sql, seedsExpr, seedParam, 'to_node', inEdges)}) e`);
      }
      const excludeClause = excludeVisitedIds === undefined || excludeVisitedIds.length === 0
        ? ''
        : ` AND NOT reached.id = ANY(${sql.param([...excludeVisitedIds], '::bigint[]')})`;
      const limitClause = limitOne ? ' LIMIT 1' : '';
      const statementSql = `WITH step_edges AS (${branches.join(' UNION ALL ')})
        SELECT se.direction, se.seed_id::text AS seed_id, se.id::text AS edge_id, se.edge_name,
               se.from_node::text AS from_node, se.to_node::text AS to_node,
               reached.id::text AS next_id, reached.uid::text AS next_uid, reached.key AS next_key,
               ren.name AS next_entity, parent.uid::text AS parent_uid
        FROM step_edges se
        JOIN node reached ON reached.id = se.next_id AND ${activeReached}
        JOIN entity ren ON ren.id = reached.entity_id
        JOIN node parent ON parent.id = se.seed_id
        WHERE ${this.active('edge', 'se', new Set(allEdgeNames))}${excludeClause}${limitClause}`;
      return { sql, statementSql };
    };

    const isBetter = (next: TraversedNodeRow, curr: TraversedNodeRow): boolean => {
      if (options.includeSelfLoops) {
        return BigInt(next.edgeId) < BigInt(curr.edgeId);
      }
      const nextGrouped = next.groupId !== null ? 0 : 1;
      const currGrouped = curr.groupId !== null ? 0 : 1;
      if (nextGrouped !== currGrouped) return nextGrouped < currGrouped;
      if (next.depth !== curr.depth) return next.depth < curr.depth;
      const nextGroup = BigInt(next.groupId ?? '0');
      const currGroup = BigInt(curr.groupId ?? '0');
      if (nextGroup !== currGroup) return nextGroup < currGroup;
      const nextParent = BigInt(next.parentId ?? '0');
      const currParent = BigInt(curr.parentId ?? '0');
      if (nextParent !== currParent) return nextParent < currParent;
      if (next.viaOrder !== curr.viaOrder) return next.viaOrder < curr.viaOrder;
      return BigInt(next.edgeId) < BigInt(curr.edgeId);
    };

    for (let depth = 1; depth <= options.maxDepth; depth += 1) {
      const allSeeds = [...new Set(states.flatMap((state) => state.frontier.map((item) => item.seedId)))];
      if (allSeeds.length === 0) break;
      const hop = buildHopQuery(allSeeds);
      const rows = (await this.tx.query<{
        direction: 'IN' | 'OUT';
        seed_id: string;
        edge_id: string;
        edge_name: string;
        from_node: string;
        to_node: string;
        next_id: string;
        next_uid: string;
        next_key: unknown;
        next_entity: string;
        parent_uid: string;
      }>(hop.statementSql, hop.sql.params)).rows;

      const bySeed = new Map<string, typeof rows>();
      for (const row of rows) {
        const list = bySeed.get(row.seed_id);
        if (list === undefined) bySeed.set(row.seed_id, [row]);
        else list.push(row);
      }

      for (const state of states) {
        if (state.frontier.length === 0) continue;
        const newlyDiscovered = new Map<string, TraversedNodeRow>();
        const expandUngrouped = new Set<string>();
        const expandGrouped = new Map<string, { readonly row: TraversedNodeRow; readonly carryGroup: GroupRef }>();

        for (const item of state.frontier) {
          for (const edge of bySeed.get(item.seedId) ?? []) {
            const nextId = edge.next_id;
            const isSelfLoop = edge.from_node === edge.to_node;
            if (nextId === state.originNodeId && !(options.includeSelfLoops === true && isSelfLoop)) continue;
            const viaOrder = (edge.direction === 'OUT' ? outOrderByEdge.get(edge.edge_name) : inOrderByEdge.get(edge.edge_name)) ?? 0;
            const candidate: TraversedNodeRow = {
              nodeId: nextId,
              uid: edge.next_uid,
              key: edge.next_key,
              entity: edge.next_entity,
              depth,
              viaEdge: edge.edge_name,
              viaOrder,
              edgeId: edge.edge_id,
              parentId: item.seedId,
              parentUid: edge.parent_uid,
              groupId: item.carryGroup?.id ?? null,
              groupUid: item.carryGroup?.uid ?? null,
              groupKey: item.carryGroup?.key ?? null,
              groupEntity: item.carryGroup?.entity ?? null,
            };
            const existing = state.bestByNode.get(nextId);
            if (existing !== undefined) {
              if (isBetter(candidate, existing)) state.bestByNode.set(nextId, candidate);
            } else {
              const heldNew = newlyDiscovered.get(nextId);
              if (heldNew === undefined || isBetter(candidate, heldNew)) {
                newlyDiscovered.set(nextId, candidate);
              }
            }

            if (nextId === state.originNodeId) continue;
            const nextIsGroup = options.groupKinds.has(edge.next_entity);
            const nextCarry: GroupRef | null = nextIsGroup
              ? { id: nextId, uid: edge.next_uid, key: edge.next_key, entity: edge.next_entity }
              : item.carryGroup;
            if (nextCarry === null) {
              if (!state.expandedUngrouped.has(nextId) && !state.expandedGrouped.has(nextId)) {
                expandUngrouped.add(nextId);
              }
            } else if (!state.expandedGrouped.has(nextId)) {
              const prevGrouped = expandGrouped.get(nextId);
              if (prevGrouped === undefined || isBetter(candidate, prevGrouped.row)) {
                expandGrouped.set(nextId, { row: candidate, carryGroup: nextCarry });
              }
            }
          }
        }

        const acceptedNew = new Set<string>();
        if (options.maxNodesPerOrigin !== undefined && state.bestByNode.size + newlyDiscovered.size > options.maxNodesPerOrigin) {
          const sortedNew = [...newlyDiscovered.values()].sort((left, right) => {
            const leftGroupKind = options.groupKinds.has(left.entity) ? 0 : 1;
            const rightGroupKind = options.groupKinds.has(right.entity) ? 0 : 1;
            if (leftGroupKind !== rightGroupKind) return leftGroupKind - rightGroupKind;
            const leftGrouped = left.groupId !== null ? 0 : 1;
            const rightGrouped = right.groupId !== null ? 0 : 1;
            if (leftGrouped !== rightGrouped) return leftGrouped - rightGrouped;
            const gDiff = BigInt(left.groupId ?? '0') - BigInt(right.groupId ?? '0');
            if (gDiff !== 0n) return gDiff < 0n ? -1 : 1;
            if (left.viaOrder !== right.viaOrder) return left.viaOrder - right.viaOrder;
            const nDiff = BigInt(left.nodeId) - BigInt(right.nodeId);
            return nDiff < 0n ? -1 : nDiff > 0n ? 1 : 0;
          });
          const remaining = Math.max(0, options.maxNodesPerOrigin - state.bestByNode.size);
          for (const one of sortedNew.slice(0, remaining)) {
            state.bestByNode.set(one.nodeId, one);
            acceptedNew.add(one.nodeId);
          }
          state.truncated = true;
          state.hitNodeCap = true;
        } else {
          for (const [nodeId, one] of newlyDiscovered) {
            state.bestByNode.set(nodeId, one);
            acceptedNew.add(nodeId);
          }
        }

        if (state.hitNodeCap) {
          state.frontier = [];
          continue;
        }

        const nextFrontier: { readonly seedId: string; readonly carryGroup: GroupRef | null }[] = [];
        for (const [nodeId, grouped] of expandGrouped) {
          if (!state.bestByNode.has(nodeId) && !acceptedNew.has(nodeId)) continue;
          state.expandedGrouped.add(nodeId);
          nextFrontier.push({ seedId: nodeId, carryGroup: grouped.carryGroup });
        }
        for (const nodeId of expandUngrouped) {
          if (state.expandedGrouped.has(nodeId) || state.expandedUngrouped.has(nodeId)) continue;
          if (!state.bestByNode.has(nodeId) && !acceptedNew.has(nodeId)) continue;
          state.expandedUngrouped.add(nodeId);
          nextFrontier.push({ seedId: nodeId, carryGroup: null });
        }
        state.frontier = nextFrontier;
      }
    }

    // Check whether reaching maxDepth left unvisited neighbors on the frontier so truncated results never look complete.
    for (const state of states) {
      if (options.detectTruncation === true && !state.truncated && state.frontier.length > 0) {
        const probeSeeds = [...new Set(state.frontier.map((item) => item.seedId))];
        const visitedIds = [state.originNodeId, ...state.bestByNode.keys()];
        const hop = buildHopQuery(probeSeeds, visitedIds, true);
        const probeRows = (await this.tx.query<{ next_id: string }>(hop.statementSql, hop.sql.params)).rows;
        if (probeRows.length > 0) state.truncated = true;
      }
      results.set(state.originUid, {
        originFound: true,
        nodes: [...state.bestByNode.values()],
        truncated: state.truncated,
      });
    }
    return results;
    });
  }

  /**
   * Deduplicated bounded multi-step hierarchy traversal from an origin entity, optionally attributing reached nodes
   * to the nearest enclosing group entity matching `groupKinds`. Uses the shared `traverseNeighbors` engine and
   * coalesces identical traversals (such as milestone `stages` + `workOverview`) within the same read snapshot.
   */
  private async relatedHierarchy(args: Record<string, unknown>, lang: string | undefined): Promise<unknown> {
    return await withSpan('graph.relatedHierarchy.read', {}, async (span) => {
      const uid = typeof args['id'] === 'string' ? args['id'] : '';
      if (uid === '') return { edges: [], pageInfo: { endCursor: null, hasNextPage: false }, totalCount: 0, truncated: false };
      const rawSteps = args['steps'];
      if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 16) {
        throw new GraphRefusal('/steps', '1 to 16 traversal steps', rawSteps);
      }
      const stepSeen = new Set<string>();
      const activeSteps: TraversalStepSpec[] = [];
      for (const [index, raw] of rawSteps.entries()) {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new GraphRefusal(`/steps/${index}`, 'traversal step object', raw);
        }
        const entry = raw as Record<string, unknown>;
        const edgeName = entry['edge'];
        const direction = entry['direction'];
        const optional = entry['optional'] === true;
        if (typeof edgeName !== 'string' || edgeName.trim() === '') {
          throw new GraphRefusal(`/steps/${index}/edge`, 'non-empty edge kind', edgeName);
        }
        if (direction !== 'IN' && direction !== 'OUT') {
          throw new GraphRefusal(`/steps/${index}/direction`, 'IN or OUT', direction);
        }
        const edgeDecl = this.published.edges.find((one) => one.name === edgeName);
        if (edgeDecl === undefined || !this.visibleRelations.includes(edgeName)) {
          if (optional) continue;
          throw new GraphRefusal(`/steps/${index}/edge`, 'declared edge kind', edgeName);
        }
        const dedupeKey = `${edgeName}\u0000${direction}`;
        if (stepSeen.has(dedupeKey)) continue;
        stepSeen.add(dedupeKey);
        activeSteps.push({ edge: edgeName, direction, viaOrder: activeSteps.length, edgeDecl });
      }
      const stringList = (value: unknown, path: string): readonly string[] => {
        if (value === null || value === undefined) return [];
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
          throw new GraphRefusal(path, 'list of kind names', value);
        }
        return value as readonly string[];
      };
      const groupKinds = stringList(args['groupKinds'], '/groupKinds');
      const includeKinds = stringList(args['includeKinds'], '/includeKinds');
      const excludeKinds = stringList(args['excludeKinds'], '/excludeKinds');
      const maxDepth = boundedInteger(args['maxDepth'], 6, 1, 12, '/maxDepth');
      const maxNodes = 2000;
      const first = clampFirst(args['first'] as number | null | undefined);
      let afterCursor: { readonly nullFlag: number; readonly groupId: string; readonly depth: number; readonly viaOrder: number; readonly nodeId: string } | undefined;
      if (args['after'] !== null && args['after'] !== undefined) {
        const held = decodeCursor(args['after'] as string) as { o?: unknown; id: string };
        if (!Array.isArray(held.o) || held.o.length !== 5) {
          throw new GraphRefusal('/after', 'cursor returned by this connection', args['after']);
        }
        const [tag, nullFlag, groupId, depth, viaOrder] = held.o;
        const valid = tag === 'relatedHierarchy'
          && (nullFlag === 0 || nullFlag === 1)
          && typeof groupId === 'string'
          && (groupId === '0' || isRowId(groupId))
          && typeof depth === 'number' && Number.isInteger(depth) && depth >= 1 && depth <= 12
          && typeof viaOrder === 'number' && Number.isInteger(viaOrder) && viaOrder >= 0;
        if (!valid) throw new GraphRefusal('/after', 'cursor returned by this connection', args['after']);
        afterCursor = { nullFlag, groupId, depth, viaOrder, nodeId: held.id };
      }

      if (activeSteps.length === 0) {
        return { edges: [], pageInfo: { endCursor: null, hasNextPage: false }, totalCount: 0, truncated: false };
      }

      const allowedKinds = new Set<string>();
      let unrestricted = false;
      for (const step of activeSteps) {
        const ends = step.direction === 'OUT' ? step.edgeDecl.to : step.edgeDecl.from;
        if (ends.includes('any')) { unrestricted = true; break; }
        for (const end of ends) allowedKinds.add(end);
      }

      const walkKey = JSON.stringify([uid, activeSteps.map((s) => [s.edge, s.direction]), groupKinds, maxDepth, maxNodes]);
      let walkPending = this.hierarchyWalkCache.get(walkKey);
      if (walkPending === undefined) {
        walkPending = this.traverseNeighbors({
          originUids: [uid],
          steps: activeSteps,
          maxDepth,
          groupKinds: new Set(groupKinds),
          maxNodesPerOrigin: maxNodes,
          includeSelfLoops: false,
          detectTruncation: true,
          ...(unrestricted ? {} : { allowedTargetKinds: allowedKinds }),
        }).then((byOrigin) => byOrigin.get(uid) ?? { originFound: false, nodes: [], truncated: false });
        this.hierarchyWalkCache.set(walkKey, walkPending);
      }
      const walk = await walkPending;
      span.setAttribute('db.rows', walk.nodes.length);

      const includeSet = includeKinds.length > 0 ? new Set(includeKinds) : undefined;
      const excludeSet = excludeKinds.length > 0 ? new Set(excludeKinds) : undefined;
      const filtered = walk.nodes
        .filter((row) => (includeSet === undefined || includeSet.has(row.entity)) && (excludeSet === undefined || !excludeSet.has(row.entity)))
        .sort((left, right) => {
          const leftNull = left.groupId === null ? 1 : 0;
          const rightNull = right.groupId === null ? 1 : 0;
          if (leftNull !== rightNull) return leftNull - rightNull;
          const leftGroup = BigInt(left.groupId ?? '0');
          const rightGroup = BigInt(right.groupId ?? '0');
          if (leftGroup !== rightGroup) return leftGroup < rightGroup ? -1 : 1;
          if (left.depth !== right.depth) return left.depth - right.depth;
          if (left.viaOrder !== right.viaOrder) return left.viaOrder - right.viaOrder;
          const leftNode = BigInt(left.nodeId);
          const rightNode = BigInt(right.nodeId);
          return leftNode < rightNode ? -1 : leftNode > rightNode ? 1 : 0;
        });

      const total = filtered.length;
      const afterFiltered = afterCursor === undefined
        ? filtered
        : filtered.filter((row) => {
            const nullFlag = row.groupId === null ? 1 : 0;
            if (nullFlag !== afterCursor.nullFlag) return nullFlag > afterCursor.nullFlag;
            const rowGroup = BigInt(row.groupId ?? '0');
            const curGroup = BigInt(afterCursor.groupId);
            if (rowGroup !== curGroup) return rowGroup > curGroup;
            if (row.depth !== afterCursor.depth) return row.depth > afterCursor.depth;
            if (row.viaOrder !== afterCursor.viaOrder) return row.viaOrder > afterCursor.viaOrder;
            return BigInt(row.nodeId) > BigInt(afterCursor.nodeId);
          });

      const sliced = afterFiltered.slice(0, first + 1);
      const pageRows = sliced.slice(0, first);
      if (pageRows.some((row) => row.entity === 'manifest.kind' || row.groupEntity === 'manifest.kind')) {
        await this.catalogueData();
      }
      const edges = pageRows.flatMap((row) => {
        const node = this.entityFromRow({ node_id: row.nodeId, uid: row.uid, key: row.key, entity: row.entity }, lang);
        if (node === undefined) return [];
        const group = row.groupId === null || row.groupUid === null || row.groupEntity === null
          ? null
          : this.entityFromRow({ node_id: row.groupId, uid: row.groupUid, key: row.groupKey, entity: row.groupEntity }, lang) ?? null;
        const cursor = encodeCursor({
          o: ['relatedHierarchy', row.groupId === null ? 1 : 0, row.groupId ?? '0', row.depth, row.viaOrder],
          id: node.nodeId,
        });
        return [{
          cursor,
          node,
          depth: row.depth,
          viaEdge: row.viaEdge,
          parentId: row.parentUid,
          group,
        }];
      });
      return {
        edges,
        pageInfo: {
          endCursor: edges.length === 0 ? null : edges[edges.length - 1]!.cursor,
          hasNextPage: sliced.length > first,
        },
        totalCount: total,
        truncated: walk.truncated,
      };
    });
  }

  private async flushRelated(): Promise<void> {
    await Promise.resolve();
    const queue = this.relatedQueue;
    this.relatedQueue = undefined;
    this.relatedFlush = undefined;
    if (queue === undefined) return;
    for (const [key, queued] of queue) {
      const { question, lang, uids } = queued;
      const edge = this.published.edges.find((one) => one.name === question.edgeName);
      const kinds = question.kinds ?? (question.inverse ? edge?.from : edge?.to) ?? [];
      const kind = kinds.length === 1 ? this.published.kinds.find((one) => one.name === kinds[0]) : undefined;
      const sql = new Sql();
      const nearSide = question.inverse ? 'to_node' : 'from_node';
      const nearColumn = question.inverse ? 'e.to_node' : 'e.from_node';
      const otherColumn = question.inverse ? 'e.from_node' : 'e.to_node';
      const order = kind === undefined ? { keys: [] as { at: number; expr: string; direction: 'ASC' | 'DESC'; nulls: 'FIRST' | 'LAST'; type: FieldType }[] }
        : this.vertexOrder(kind, question.orderBy, sql, 'n2', lang);
      const selectOrder = order.keys.map((one) => `${one.expr} AS "order_${String(one.at)}"`).join(', ');
      const afterKeys = order.keys.map((one) => ({ ...one, expr: `"order_${String(one.at)}"` }));
      const after = this.afterClause(afterKeys, question.after, sql, 'other_id::bigint', 'edge_id');
      const rankOrder = order.keys.length === 0 ? 'rows.other_id::bigint' : order.keys.map((one) => `rows."order_${String(one.at)}" ${one.direction} NULLS ${one.nulls}`).join(', ');
      const where = kind === undefined ? '' : this.vertexWhere(kind, question.where, sql, 'n2', lang);
      const pageColumns = ['edge_id', 'node_id', 'uid', 'key', 'entity', ...order.keys.map((one) => `order_${String(one.at)}`), 'rn'];
      const selectedPage = pageColumns.map((column) => `page."${column}"`).join(', ');

      const byParent = new Map<string, { links: RelatedLink[]; total: number }>();
      for (const uid of uids) byParent.set(uid, { links: [], total: 0 });

      let foundCte: string;
      if (question.depth === 1) {
        const originParam = sql.param([...uids], '::uuid[]');
        const adjacent = this.adjacentEdgesSql(sql, 'SELECT id FROM origin', 'ARRAY(SELECT id FROM origin)', nearSide, [question.edgeName]);
        foundCte = `WITH origin AS (
            SELECT requested.uid::text AS parent, n.id FROM node requested JOIN node n ON n.id=${this.canonicalNode('requested.id')}
            WHERE requested.uid = ANY(${originParam}) AND ${this.active('vertex', 'n')}
          ),
          adjacent AS (${adjacent}),
          chosen AS (
            SELECT o.parent AS parent, e.id AS edge_id, n2.id::text AS other_id, n2.id::text AS node_id, n2.uid::text AS uid, n2.key, en2.name AS entity${selectOrder === '' ? '' : `, ${selectOrder}`}
            FROM origin o
            JOIN adjacent e ON ${nearColumn} = o.id AND ${this.active('edge', 'e', new Set([question.edgeName]))}
            JOIN node n2 ON n2.id = ${otherColumn} AND ${this.active('vertex', 'n2')}
            JOIN entity en2 ON en2.id = n2.entity_id
            WHERE (n2.id <> o.id OR e.from_node = e.to_node)
              ${kinds.length === 0 ? '' : `AND en2.name = ANY(${sql.param(kinds, '::text[]')})`}
              ${where === '' ? '' : `AND (${where})`}
          )`;
      } else {
        if (edge === undefined || !this.visibleRelations.includes(question.edgeName)) {
          this.relatedCache.set(key, byParent);
          continue;
        }
        const walked = await this.traverseNeighbors({
          originUids: [...uids],
          steps: [{ edge: question.edgeName, direction: question.inverse ? 'IN' : 'OUT', viaOrder: 0, edgeDecl: edge }],
          maxDepth: question.depth,
          groupKinds: new Set(),
          includeSelfLoops: true,
        });
        const candidateRows: { parent: string; edge_id: string; node_id: string }[] = [];
        for (const [originUid, batch] of walked) {
          for (const node of batch.nodes) {
            candidateRows.push({ parent: originUid, edge_id: node.edgeId, node_id: node.nodeId });
          }
        }
        if (candidateRows.length === 0) {
          this.relatedCache.set(key, byParent);
          continue;
        }
        const candidateParam = sql.param(JSON.stringify(candidateRows), '::jsonb');
        foundCte = `WITH chosen AS (
            SELECT c.parent, c.edge_id, n2.id::text AS other_id, n2.id::text AS node_id, n2.uid::text AS uid, n2.key, en2.name AS entity${selectOrder === '' ? '' : `, ${selectOrder}`}
            FROM jsonb_to_recordset(${candidateParam}) AS c(parent text, edge_id bigint, node_id bigint)
            JOIN node n2 ON n2.id = c.node_id AND ${this.active('vertex', 'n2')}
            JOIN entity en2 ON en2.id = n2.entity_id
            WHERE TRUE
              ${kinds.length === 0 ? '' : `AND en2.name = ANY(${sql.param(kinds, '::text[]')})`}
              ${where === '' ? '' : `AND (${where})`}
          )`;
      }

      const answer = await withSpan('graph.related.batch', {}, async (span) => {
        const statementSql = `${foundCte}, totals AS (
           -- What the connection holds, counted before the page is cut, so a page past the last link still states it.
           SELECT parent, count(*) AS total FROM chosen GROUP BY parent
         ), rows AS (SELECT * FROM chosen${after === '' ? '' : ` WHERE ${after}`}), ranked AS (
           SELECT rows.*, row_number() OVER (PARTITION BY parent ORDER BY ${rankOrder}, rows.other_id::bigint, rows.edge_id) AS rn FROM rows
         ), page AS (
           SELECT * FROM ranked WHERE rn <= ${sql.param(question.first + 1, '::int')}
         )
         SELECT totals.parent, totals.total, ${selectedPage} FROM totals LEFT JOIN page ON page.parent = totals.parent ORDER BY totals.parent, page.rn`;
        span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
        const answer = await this.tx.query<Record<string, unknown>>(statementSql, sql.params);
        span.setAttribute('db.rows', answer.rows.length);
        return answer;
      });
      for (const row of answer.rows) {
        const batch = byParent.get(String(row['parent']));
        if (batch === undefined) continue;
        batch.total = Number(row['total']);
        if (row['node_id'] === null || row['node_id'] === undefined) continue;
        const node = this.entityFromRow(row, lang);
        if (node === undefined) continue;
        const values = order.keys.map((one) => row[`order_${String(one.at)}`] ?? null);
        batch.links.push({ edgeId: String(row['edge_id']), node, cursor: encodeCursor({ o: values, id: node.nodeId, e: String(row['edge_id']) }) });
      }
      this.relatedCache.set(key, byParent);
    }
  }

  private async contributors(args: Record<string, unknown>, lang: string | undefined): Promise<unknown> {
    return await withSpan('graph.contributors.read', {}, async () => {
      const uid = typeof args['id'] === 'string' ? args['id'] : '';
      const through = typeof args['through'] === 'string' ? args['through'] : '';
      const edge = typeof args['edge'] === 'string' ? args['edge'] : '';
      const first = boundedInteger(args['first'], COCHANGE_ROWS.default, 1, COCHANGE_ROWS.max, '/first');
      if (uid === '' || through === '' || edge === '') return [];
      const rows = await this.tx.query<Record<string, unknown>>(
        `WITH me AS (SELECT n.id FROM node requested JOIN node n ON n.id=${this.canonicalNode('requested.id')} WHERE requested.uid = $1::uuid AND ${this.active('vertex', 'n')}),
         near AS (
           SELECT e.from_node AS mid FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $2
             WHERE e.to_node = (SELECT id FROM me) AND ${this.active('edge', 'e')}
         ),
         far AS (
           SELECT e.from_node AS node FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $3
             WHERE e.to_node IN (SELECT mid FROM near) AND ${this.active('edge', 'e')}
         ),
         counted AS (SELECT node, count(*)::int AS n FROM far GROUP BY node)
         SELECT node, n FROM counted ORDER BY n DESC, node::bigint ASC LIMIT ${String(first)}`,
        [uid, through, edge],
      );
      const ids = rows.rows.map((row) => String(row['node']));
      if (ids.length === 0) return [];
      const nodes = (await this.tx.query<Record<string, unknown>>(
        `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity FROM node n JOIN entity en ON en.id = n.entity_id WHERE n.id = ANY($1::bigint[]) AND ${this.active('vertex', 'n')}`,
        [ids],
      )).rows;
      const byId = new Map(nodes.map((row) => [String(row['node_id']), this.entityFromRow(row, lang)]));
      return rows.rows.map((row) => ({ node: byId.get(String(row['node'])), count: Number(row['n']) })).filter((one) => one.node !== undefined);
    });
  }

  /**
   * The entities that changed together with one entity through an edge kind (decision 0036, section 4 over the
   * history): the other ends of the edges that share a near end with it, counted, the most shared first.
   */
  private async cochange(args: Record<string, unknown>, lang: string | undefined): Promise<unknown> {
    return await withSpan('graph.cochange.read', {}, async () => {
      const uid = typeof args['id'] === 'string' ? args['id'] : '';
      const edgeName = typeof args['edge'] === 'string' ? args['edge'] : '';
      const first = boundedInteger(args['first'], COCHANGE_ROWS.default, 0, COCHANGE_ROWS.max, '/first');
      if (uid === '' || edgeName === '') return [];
      const rows = await this.tx.query<Record<string, unknown>>(
        `WITH me AS (SELECT n.id FROM node requested JOIN node n ON n.id=${this.canonicalNode('requested.id')} WHERE requested.uid = $1::uuid AND ${this.active('vertex', 'n')}),
         mine AS (
           SELECT e.to_node AS node, e.from_node AS other FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $2
             WHERE e.to_node = (SELECT id FROM me) AND ${this.active('edge', 'e')}
           UNION ALL
           SELECT e.from_node AS node, e.to_node AS other FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $2
             WHERE e.from_node = (SELECT id FROM me) AND ${this.active('edge', 'e')}
         ),
         sibling AS (
           SELECT e.to_node AS node, e.from_node AS other FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $2
             WHERE e.from_node IN (SELECT other FROM mine) AND e.to_node <> (SELECT id FROM me) AND ${this.active('edge', 'e')}
           UNION ALL
           SELECT e.from_node AS node, e.to_node AS other FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = $2
             WHERE e.to_node IN (SELECT other FROM mine) AND e.from_node <> (SELECT id FROM me) AND ${this.active('edge', 'e')}
         ),
         shared AS (SELECT node, count(DISTINCT other)::int AS n FROM sibling GROUP BY node)
         SELECT node, n, (SELECT count(DISTINCT other)::int FROM mine) AS total
         FROM shared WHERE n >= 2 ORDER BY n DESC, node::bigint ASC LIMIT ${String(first)}`,
        [uid, edgeName],
      );
      const ids = rows.rows.map((row) => String(row['node']));
      if (ids.length === 0) return [];
      const nodes = (await this.tx.query<Record<string, unknown>>(
        `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity FROM node n JOIN entity en ON en.id = n.entity_id WHERE n.id = ANY($1::bigint[]) AND ${this.active('vertex', 'n')}`,
        [ids],
      )).rows;
      const byId = new Map(nodes.map((row) => [String(row['node_id']), this.entityFromRow(row, lang)]));
      return rows.rows
        .map((row) => ({
          node: byId.get(String(row['node'])),
          count: Number(row['n']),
          total: Number(row['total']),
          share: 100 * Number(row['n']) / Number(row['total']),
        }))
        .filter((one) => one.node !== undefined);
    });
  }

  // ---- catalogue ---------------------------------------------------------------------------------------------


  private async allCatalogue(args: ConnectionArgs, lang: string | undefined): Promise<unknown> {
    const data = await this.catalogueData();
    return this.catalogueConnection([...data.byName.values()], args, lang);
  }

  /** The kinds and what each needs filled first, as one compact answer for the catalogue's graph (madarch-64o5.124). */
  private async catalogueDependencies(lang: string | undefined): Promise<unknown> {
    const data = await this.catalogueData();
    const kinds = [...data.byName.values()].map((value) => ({
      name: value.name,
      label: this.catalogueTitle(value, lang),
      id: value.uid,
      area: String(value.entry['area'] ?? ''),
      derivesFrom: value.derivesFrom.map((dependency) => {
        const held = data.byName.get(dependency);
        return { name: dependency, label: held === undefined ? dependency : this.catalogueTitle(held, lang), id: held?.uid ?? dependency };
      }),
    })).sort((left, right) => byCodePoint(left.name, right.name));
    return { kinds };
  }

  private async catalogueData(): Promise<{ byName: Map<string, CatalogueValue>; byId: Map<string, CatalogueValue> }> {
    if (this.catalogueRead !== undefined) return this.catalogueRead;
    this.cataloguePending ??= this.readCatalogue();
    return await this.cataloguePending;
  }

  private async catalogueIdentities(kind: 'manifest.kind' | 'manifest.field'): Promise<readonly CatalogueIdentity[]> {
    const { rows } = await withSpan('db.query', { 'db.system': 'postgres' }, () => this.tx.query<CatalogueIdentity>(
      `WITH active AS (${this.activeSet('vertex', new Set([kind]))})
       SELECT n.id::text AS "nodeId", n.uid::text AS uid, n.key->>'name' AS name
       FROM node n JOIN entity e ON e.id=n.entity_id JOIN active ON active.subject_id=n.id WHERE e.name=$1${this.canonicalAlias('n')}`, [kind]));
    return rows;
  }

  private catalogueKinds(): Promise<readonly CatalogueIdentity[]> {
    this.catalogueKindsPending ??= this.catalogueIdentities('manifest.kind');
    return this.catalogueKindsPending;
  }

  private async catalogueDeclarations(kind: 'manifest.kind' | 'manifest.field', identities: readonly CatalogueIdentity[]) {
    const assertions = await loadAssertions(this.tx, 'vertex', kind, ['declaration'], identities.map(row => Number(row.nodeId)), { validAt: this.validAt, recordedAt: this.recordedAt, contexts: this.contexts, contextRecordedThrough: this.contextRecordedThrough, projectMergedSubjects: this.hasMerges, resolvedAssertionIds: this.resolutionAssertionIds, currentValues: true }, 'values');
    const bySubject = new Map<number, StoredAssertion[]>();
    for (const assertion of assertions) {
      const held = bySubject.get(assertion.subjectId);
      if (held === undefined) bySubject.set(assertion.subjectId, [assertion]);
      else held.push(assertion);
    }
    return identities.map(row => {
      const value = this.selection(bySubject.get(Number(row.nodeId)) ?? []).selected?.value;
      return { ...row, declaration: value === undefined ? undefined : JSON.parse(String(value)) };
    });
  }

  private catalogueFieldsByKind(rows: readonly { declaration?: Record<string, unknown> }[]) {
    const fieldsByKind = new Map<string, CatalogueFieldValue[]>();
    for (const row of rows) {
      const declaration = row['declaration'] as Record<string, unknown> | undefined;
      if (declaration === undefined || typeof declaration['kind'] !== 'string') continue;
      const list = fieldsByKind.get(declaration['kind']) ?? [];
      list.push({
        name: String(declaration['name'] ?? ''),
        type: String(declaration['type'] ?? ''),
        nullable: declaration['nullable'] === true,
        producers: Array.isArray(declaration['producers']) ? (declaration['producers'] as unknown[]).filter((one): one is string => typeof one === 'string') : [],
      });
      fieldsByKind.set(declaration['kind'], list);
    }
    return fieldsByKind;
  }

  private catalogueValue(
    row: CatalogueIdentity & { declaration?: Record<string, unknown> },
    fields: readonly CatalogueFieldValue[],
    derivesFrom: readonly string[] = [],
    derivedBy: readonly string[] = [],
  ): CatalogueValue {
    const declaration = row.declaration ?? {};
    return {
      nodeId: row.nodeId, uid: row.uid, name: row.name,
      entry: (declaration['catalog'] ?? declaration) as Record<string, unknown>,
      taken: declaration['taken'] === true,
      plugins: Array.isArray(declaration['plugins']) ? (declaration['plugins'] as unknown[]).filter((one): one is string => typeof one === 'string') : [],
      fields: [...fields].sort((left, right) => byCodePoint(left.name, right.name)), derivesFrom, derivedBy,
    };
  }

  private readonly catalogueEntries = new Map<string, Promise<CatalogueValue>>();

  /** A kind's records page needs its own declaration and fields within this snapshot. */
  private catalogueEntry(identity: CatalogueIdentity): Promise<CatalogueValue> {
    const full = this.catalogueRead?.byId.get(identity.nodeId);
    if (full !== undefined) return Promise.resolve(full);
    let pending = this.catalogueEntries.get(identity.nodeId);
    if (pending === undefined) {
      pending = this.readCatalogueEntry(identity);
      this.catalogueEntries.set(identity.nodeId, pending);
    }
    return pending;
  }

  private async readCatalogueEntry(identity: CatalogueIdentity): Promise<CatalogueValue> {
    const [kind] = await this.catalogueDeclarations('manifest.kind', [identity]);
    // Publication keys each field with a JSON tuple of its owning kind and field name.
    const prefix = JSON.stringify([identity.name]).slice(0, -1) + ',';
    const { rows } = await withSpan('db.query', { 'db.system': 'postgres' }, () => this.tx.query<CatalogueIdentity>(
      `SELECT n.id::text AS "nodeId", n.uid::text AS uid, n.key->>'name' AS name
       FROM node n WHERE n.entity_id=(SELECT id FROM entity WHERE name='manifest.field')
         AND starts_with(n.key->>'name',$1)${this.canonicalAlias('n')}
         AND ${this.active('vertex', 'n', new Set(['manifest.field']))}`, [prefix]));
    const fields = await this.catalogueDeclarations('manifest.field', rows);
    return this.catalogueValue(kind!, this.catalogueFieldsByKind(fields).get(identity.name) ?? []);
  }

  private async readCatalogue(): Promise<{ byName: Map<string, CatalogueValue>; byId: Map<string, CatalogueValue> }> {
    return await withSpan('graph.catalogue.read', {}, async () => {
      if (this.catalogueRead !== undefined) return this.catalogueRead;
      const byName = new Map<string, CatalogueValue>();
      const byId = new Map<string, CatalogueValue>();
      const kinds = await this.catalogueDeclarations('manifest.kind', await this.catalogueKinds());
      const fieldRows = await this.catalogueDeclarations('manifest.field', await this.catalogueIdentities('manifest.field'));
      const dependencies = await this.tx.query<Record<string, unknown>>(
        // A dependency edge is one kind whose two ends are the same kind, so the sets stay inside those kinds.
        `WITH vertex_active AS (${this.activeSet('vertex', new Set(['manifest.kind']))}), edge_active AS (${this.activeSet('edge', new Set([MANIFEST_DEPENDS_ON]))})
         SELECT DISTINCT dependent.key->>'name' AS dependent, prerequisite.key->>'name' AS prerequisite
         FROM ${this.effectiveEdges()} e JOIN entity en ON en.id = e.entity_id AND en.name = '${MANIFEST_DEPENDS_ON}'
         JOIN vertex_active da ON da.subject_id = e.from_node
         JOIN node dependent ON dependent.id = e.from_node
         JOIN vertex_active pa ON pa.subject_id = e.to_node
         JOIN node prerequisite ON prerequisite.id = e.to_node
         JOIN edge_active ea ON ea.subject_id = e.id
         ORDER BY dependent, prerequisite`,
      );
      const fieldsByKind = this.catalogueFieldsByKind(fieldRows);
      const derives = new Map<string, string[]>();
      const derivedBy = new Map<string, string[]>();
      const addDependency = (dependent: string, prerequisite: string): void => {
        derives.set(dependent, [...(derives.get(dependent) ?? []), prerequisite]);
        derivedBy.set(prerequisite, [...(derivedBy.get(prerequisite) ?? []), dependent]);
      };
      for (const row of dependencies.rows) addDependency(String(row['dependent']), String(row['prerequisite']));
      // The engine owns problem records. Its protected catalogue entry is implicit when a product relation names it.
      const productRoot = 'system.product';
      if (!derives.has(SYSTEM_PROBLEM) && kinds.some((row) => row.name === productRoot)
        && kinds.some((row) => row.name === SYSTEM_PROBLEM && row.declaration?.protected === true)) {
        addDependency(SYSTEM_PROBLEM, productRoot);
      }
      for (const row of kinds) {
        const name = row.name;
        const value = this.catalogueValue(row, fieldsByKind.get(name) ?? [],
          derives.get(name) ?? [], derivedBy.get(name)?.sort(byCodePoint) ?? []);
        byName.set(name, value);
        byId.set(value.nodeId, value);
      }
      this.catalogueRead = { byName, byId };
      return this.catalogueRead;
    });
  }

  private async catalogueField(value: CatalogueValue, name: string, args: ConnectionArgs, lang: string | undefined): Promise<unknown> {
    if (name === 'id') return value.uid;
    if (name === 'kind') return 'catalogue';
    if (name === 'label' || name === 'title') return this.catalogueTitle(value, lang);
    if (name === 'many') return this.catalogueWord(value, lang, 'many');
    if (name === 'template') return this.productTemplates.catalogue;
    if (name === 'contested') return [];
    if (name === 'related') return this.related({ ...args, id: value.uid }, lang);
    if (name === 'statusWorkflow') return this.statusWorkflowOf(value.name);
    if (name === 'entityProblems') return this.problemsOf(this.catalogueEntityValue(value, lang));
    if (name === 'backlinks') return this.backlinks(this.catalogueEntityValue(value, lang), args);
    if (name === 'outgoing') return this.outgoing(this.catalogueEntityValue(value, lang), args);
    if (name === 'name') return value.name;
    if (name === 'definition') return this.catalogueDefinition(value, lang);
    if (name === 'group') return String(value.entry['area'] ?? '');
    if (name === 'subgroup') return String(value.entry['subgroup'] ?? '');
    if (name === 'purpose') return typeof value.entry['purpose'] === 'string' ? value.entry['purpose'] : null;
    if (name === 'audience') return Array.isArray(value.entry['audience']) ? value.entry['audience'] : [];
    if (name === 'standards') return Array.isArray(value.entry['sources']) ? value.entry['sources'] : [];
    if (name === 'taken') return value.taken;
    if (name === 'plugins') return value.plugins;
    if (name === 'fields') return value.fields.map((field) => ({ ...field, label: this.fieldLabelOf(value.name, field.name, lang) }));
    if (name === 'keyEdgeRoles') return this.manifest.kinds.get(value.name)?.keyEdges?.map(role => role.role) ?? [];
    if (name === 'details') return this.catalogueDetails(value, lang);
    // A kind's entry declares a kind: it is the root of its records, not a record of another kind, so it sits in no
    // container and its breadcrumb is empty.
    if (name === 'trail') return [];
    if (name === 'instances') return this.catalogueInstances(value, args, lang);
    if (name === 'instancesAggregate') {
      const kind = this.published.kinds.find((one) => one.name === value.name);
      if (kind === undefined) return { __aggregate: true, count: 0 };
      return this.aggregateOfKind(kind, args['where'] as Readonly<Record<string, unknown>> | undefined, lang);
    }
    if (name === 'derivesFrom' || name === 'derivedBy') {
      const entry = (await this.catalogueData()).byName.get(value.name);
      return this.catalogueLinks(entry?.[name] ?? [], args, lang);
    }
    const relation = this.relationByType.get('CatalogueEntity')?.get(name);
    if (relation !== undefined) return this.relation({ nodeId: value.nodeId, uid: value.uid, kind: 'catalogue', key: {}, typeName: 'CatalogueEntity', catalogue: value, ...(lang === undefined ? {} : { lang }) }, relation.edge, relation.side, args);
    return null;
  }

  /**
   * The details a catalogue entry states: the fields its declaration names, in code-point order. A declaration holds no
   * value of its own, so the entry states none and contests none; the key mark is the one its published kind gives.
   */
  private catalogueDetails(value: CatalogueValue, lang: string | undefined): unknown[] {
    const key = this.published.kinds.find((one) => one.name === value.name)?.key ?? [];
    return [...value.fields].sort((a, b) => byCodePoint(a.name, b.name)).map((field) => ({
      name: field.name, label: this.fieldLabelOf(value.name, field.name, lang), type: field.type, key: key.includes(field.name), value: null, contested: false, assertions: [],
    }));
  }

  /** The entity a catalogue entry completes as. */
  private catalogueEntityValue(value: CatalogueValue, lang: string | undefined): EntityValue {
    return { nodeId: value.nodeId, uid: value.uid, kind: 'catalogue', key: {}, typeName: 'CatalogueEntity', catalogue: value, ...(lang === undefined ? {} : { lang }) };
  }

  /** The records of the kind this catalogue entry declares: the entities of that kind, one page of them. */
  private async catalogueInstances(value: CatalogueValue, args: ConnectionArgs, lang: string | undefined): Promise<unknown> {
    const kind = this.published.kinds.find((one) => one.name === value.name);
    if (kind === undefined) return { edges: [], pageInfo: { endCursor: null, hasNextPage: false }, totalCount: 0 };
    const { _ownerName: filter, ...where } = args.where ?? {};
    if (filter === undefined) return await this.listOfKind(kind, args, lang);
    const text = filter !== null && typeof filter === 'object' && !Array.isArray(filter) && Object.keys(filter).length === 1
      ? (filter as Record<string, unknown>)['_contains'] : undefined;
    if (typeof text !== 'string') throw new GraphRefusal('/where/_ownerName', 'a contains filter for the key owner name', filter);
    return await this.listOfKind(kind, { ...args, where }, lang, text);
  }

  /** Filter catalogue records by the visible, immediate owner in their natural key. */
  private keyOwnerNameFilter(kind: PublishedKind, sql: Sql, text: string): string {
    const parent = this.manifest.kinds.get(kind.name)?.keyEdges?.[0];
    if (parent === undefined) throw new GraphRefusal('/where/_ownerName', 'a kind with an owner in its key', kind.name);
    const step = this.projectionStep({ edge: parent.edge, direction: parent.direction === 'from' ? 'OUT' : 'IN' }, '/where/_ownerName');
    const owner = this.published.kinds.find(one => one.name === step.ownerKind);
    if (owner === undefined || !owner.key.includes('name') || !owner.fields.some(field => field.name === 'name' && field.type === 'text')) {
      throw new GraphRefusal('/where/_ownerName', 'an owner with a text name in its key', step.ownerKind);
    }
    const { owned } = this.projectionSql(sql);
    return `EXISTS (SELECT 1 FROM (${owned(step, 'n.id', 'owners')}) parent
      JOIN node owner ON owner.id=parent.id WHERE strpos(lower(owner.key->>'name'), lower(${sql.param(text, '::text')})) > 0)`;
  }

  private async catalogueLinks(names: readonly string[], args: ConnectionArgs, lang: string | undefined): Promise<unknown> {
    const data = await this.catalogueData();
    const values = names.map((name) => data.byName.get(name)).filter((one): one is CatalogueValue => one !== undefined);
    return this.catalogueConnection(values, args, lang);
  }

  private catalogueTitle(value: CatalogueValue, lang: string | undefined): string {
    return this.catalogueWord(value, lang, 'one');
  }

  /** A kind's word in the reader's language, else the product's fallback language, else the kind's name. */
  private catalogueWord(value: CatalogueValue, lang: string | undefined, which: 'one' | 'many'): string {
    const labels = value.entry['labels'] as Record<string, { one?: unknown; many?: unknown }> | undefined;
    const inLang = labels?.[lang ?? this.lang]?.[which];
    if (typeof inLang === 'string' && inLang !== '') return inLang;
    const fallback = labels?.[this.fallbackLang]?.[which];
    if (typeof fallback === 'string' && fallback !== '') return fallback;
    return value.name;
  }

  private catalogueDefinition(value: CatalogueValue, lang: string | undefined): string | null {
    const descriptions = (value.entry['descriptions'] ?? value.entry['definitions']) as Record<string, unknown> | undefined;
    const inLang = descriptions?.[lang ?? this.lang];
    if (typeof inLang === 'string' && inLang !== '') return inLang;
    const fallback = descriptions?.[this.fallbackLang];
    if (typeof fallback === 'string' && fallback !== '') return fallback;
    return typeof value.entry['definition'] === 'string' ? value.entry['definition'] : null;
  }

  /** The catalogue's own filter and order, over the entries the graph holds (a bounded set of declarations). */
  private catalogueConnection(values: readonly CatalogueValue[], args: ConnectionArgs, lang: string | undefined): unknown {
    let rows = [...values];
    if (args.where !== undefined && args.where !== null) rows = rows.filter((one) => this.catalogueMatches(one, args.where!));
    const orders = (args.orderBy ?? []).filter((one) => typeof one['field'] === 'string');
    rows.sort((left, right) => {
      for (const order of orders) {
        const field = String(order['field']);
        const compared = compareCatalogue(describeCatalogue(left, field), describeCatalogue(right, field), order['direction'] === 'DESC' ? 'DESC' : 'ASC');
        if (compared !== 0) return compared;
      }
      return Number(left.nodeId) - Number(right.nodeId);
    });
    const first = clampFirst(args.first);
    const cursor = decodeCursor(args.after) as { o?: unknown[]; id?: string } | undefined;
    const after = cursor?.id === undefined ? rows : rows.filter((row) => {
      const values = orders.map((order) => describeCatalogue(row, String(order['field'])));
      const compared = compareCatalogueValues(values, (cursor.o ?? []) as unknown[], orders.map((order) => order['direction'] === 'DESC' ? 'DESC' : 'ASC'));
      // The id is the tie-breaker every list uses: two entries with equal order values still page apart.
      return compared !== 0 ? compared > 0 : Number(row.nodeId) > Number(cursor.id);
    });
    const page = after.slice(0, first);
    const cursorOf = (row: CatalogueValue): string => encodeCursor({ o: orders.map((order) => describeCatalogue(row, String(order['field']))), id: row.nodeId });
    return {
      edges: page.map((one) => ({ cursor: cursorOf(one), node: this.catalogueEntityValue(one, lang) })),
      pageInfo: { endCursor: page.length === 0 ? null : cursorOf(page[page.length - 1]!), hasNextPage: after.length > first },
      totalCount: rows.length,
    };
  }

  private catalogueMatches(value: CatalogueValue, where: Readonly<Record<string, unknown>>): boolean {
    for (const [field, filter] of Object.entries(where)) {
      if (filter === null || typeof filter !== 'object') continue;
      const held = describeCatalogue(value, field);
      for (const [operator, wanted] of Object.entries(filter as Record<string, unknown>)) {
        if (!matchesOperator(held, operator, wanted)) return false;
      }
    }
    return true;
  }

  // ---- SQL over vertices -------------------------------------------------------------------------------------

  /** One field's agreed value as a SQL expression: the vertex's key, or the one value every open opinion states. */
  private fieldExpr(kind: PublishedKind, field: PublishedField, alias: string, sql: Sql, lang: string | undefined): string {
    return this.assertionExpr('vertex', kind.name, field, alias, sql, lang);
  }

  /**
   * The fields a reader's name for a kind's entities comes from — the ones `labelOf` reads: the manifest's `title:`, then
   * the key's text fields, or the one field the manifest's `naming:` states. A kind that names no such field is labelled
   * by something the graph does not hold as a value (its uid, or the identity a person's row carries), and it has no
   * label expression.
   */
  private labelFields(kind: PublishedKind): readonly PublishedField[] {
    return this.developmentNames(kind).labels;
  }

  /**
   * One kind's label as one SQL expression: the first of its label fields that states a value. Every entity has a label,
   * so a template that draws a kind's records can search and sort the column it shows as the record's name without
   * naming a field of that kind — `label` is the name the entity answers to, not a field of one declaration (ALX-3426).
   * The label is read as text whatever the field's type is: the manifest names the page-title field and does not require a
   * text one, and a number a reader sees as the name is compared and ordered as the words it shows (ALX-3426 review).
   */
  private labelExpr(kind: PublishedKind, valueOf: (field: PublishedField) => string): string | undefined {
    const fields = this.labelFields(kind);
    if (fields.length === 0) return undefined;
    const stated = fields.map(field => `NULLIF((${valueOf(field)})::text, '')`);
    return stated.length === 1 ? stated[0]! : `COALESCE(${stated.join(', ')})`;
  }

  /** The `<Type>Where` of one kind, as SQL over the agreed values. */
  private vertexWhere(kind: PublishedKind, where: Readonly<Record<string, unknown>> | undefined, sql: Sql, alias: string, lang: string | undefined, valueOf = (field: PublishedField) => this.fieldExpr(kind, field, alias, sql, lang)): string {
    if (where === undefined || where === null) return '';
    const type = kindTypeNameOf(kind.name);
    const clauses: string[] = [];
    for (const [name, filter] of Object.entries(where)) {
      const field = this.fieldsByType.get(type)?.get(name);
      // `label` is the name every entity has, whatever its kind's fields are: a template searches the column it draws as
      // the record's name without naming one kind's field (ALX-3426). A kind that declares a field of that name keeps it.
      const virtualLabel = field === undefined && name === 'label';
      const labelSources = virtualLabel ? this.labelFields(kind) : [];
      if (field === undefined && (!virtualLabel || labelSources.length === 0)) {
        throw new GraphRefusal(`/where/${name}`, `field of ${kind.name}`, name);
      }
      if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) throw new GraphRefusal(`/where/${name}`, 'filter object', filter);
      let cachedExpr: string | undefined;
      const exprOf = (): string => {
        if (cachedExpr === undefined) {
          cachedExpr = field === undefined ? this.labelExpr(kind, valueOf)! : valueOf(field);
        }
        return cachedExpr;
      };
      for (const [operator, value] of Object.entries(filter as Record<string, unknown>)) {
        // When a kind has both a human title and a visible code key (e.g. `title: name` + `key: [identifier]`),
        // searching by `label` matches either the human title or the key so codes like `UC-001` remain searchable.
        if (virtualLabel && labelSources.length > 1 && (operator === '_contains' || operator === '_like' || operator === '_eq' || operator === '_in')) {
          const parts = labelSources
            .map(source => compareClause(`NULLIF((${valueOf(source)})::text, '')`, 'text', operator, value, sql))
            .filter((part): part is string => part !== undefined);
          if (parts.length > 0) clauses.push(`(${parts.join(' OR ')})`);
          continue;
        }
        const clause = compareClause(exprOf(), field?.type ?? 'text', operator, value, sql);
        if (clause !== undefined) clauses.push(clause);
      }
    }
    return clauses.join(' AND ');
  }

  /** The `<Type>Order` of one kind: the agreed value of each named field then the vertex's id. */
  private vertexOrder(kind: PublishedKind, orderBy: readonly Readonly<Record<string, unknown>>[] | undefined, sql: Sql, alias: string, lang: string | undefined): { keys: { at: number; expr: string; direction: 'ASC' | 'DESC'; nulls: 'FIRST' | 'LAST'; type: FieldType }[] } {
    const type = kindTypeNameOf(kind.name);
    const keys: { at: number; expr: string; direction: 'ASC' | 'DESC'; nulls: 'FIRST' | 'LAST'; type: FieldType }[] = [];
    for (const one of orderBy ?? []) {
      const name = String(one['field']);
      const field = this.fieldsByType.get(type)?.get(name);
      // The label orders like it filters: by the name the entity answers to (ALX-3426).
      const expr = field === undefined
        ? (name === 'label' ? this.labelExpr(kind, held => this.fieldExpr(kind, held, alias, sql, lang)) : undefined)
        : this.fieldExpr(kind, field, alias, sql, lang);
      if (expr === undefined) throw new GraphRefusal('/orderBy/field', `field of ${kind.name}`, one['field']);
      keys.push({ at: keys.length, expr, direction: one['direction'] === 'DESC' ? 'DESC' : 'ASC', nulls: one['nulls'] === 'FIRST' ? 'FIRST' : 'LAST', type: field?.type ?? 'text' });
    }
    return { keys };
  }

  /**
   * The keyset condition of an `after` cursor: for every order key its own comparison under the key's nulls rule,
   * each earlier key equal, and the id as the last tie-breaker. A null cursor in `NULLS LAST` order has only null
   * rows after it; in `NULLS FIRST` order every non-null row follows it.
   *
   * A connection whose rows may share an id states the row's own identity in `identExpr`, and its cursor names it: the
   * page then begins strictly after the row the reader last saw, not after every row that shares its id. A cursor
   * written before that identity was named holds the id alone and pages on by it, as it did.
   */
  private afterClause(keys: readonly { expr: string; direction: 'ASC' | 'DESC'; nulls?: 'FIRST' | 'LAST'; type: FieldType }[], after: string | null | undefined, sql: Sql, idExpr: string, identExpr?: string): string {
    const cursor = decodeCursor(after, identExpr === undefined ? undefined : 'edge') as { o?: unknown[]; id?: string; e?: string } | undefined;
    if (cursor === undefined) return '';
    if (!Array.isArray(cursor.o) || cursor.o.length !== keys.length) throw new GraphRefusal('/after', 'cursor matching the connection order', after);
    for (const [at, key] of keys.entries()) if (cursor.o[at] !== null && !fits({ name: String(at), type: key.type }, cursor.o[at])) throw new GraphRefusal(`/after/o/${at}`, key.type, cursor.o[at]);
    const equals: string[] = [];
    const conditions: string[] = [];
    for (const [at, key] of keys.entries()) {
      if (at >= cursor.o.length) break;
      const placeholder = sql.param(cursor.o[at], castOf(key.type));
      const value = key.expr;
      const nulls = key.nulls ?? 'LAST';
      const greater = key.direction === 'ASC' ? `${value} > ${placeholder}` : `${value} < ${placeholder}`;
      let condition: string;
      if (cursor.o[at] === null || cursor.o[at] === undefined) {
        // After a null: in NULLS FIRST order every non-null row follows, and the null rows are the id tie-break's.
        condition = nulls === 'FIRST' ? `(${value} IS NOT NULL)` : 'FALSE';
      } else {
        condition = nulls === 'LAST'
          ? `((${value} IS NOT NULL AND ${greater}) OR ${value} IS NULL)`
          : `(${value} IS NOT NULL AND ${greater})`;
      }
      conditions.push(conditions.length === 0 ? `(${condition})` : `(${equals.join(' AND ')} AND ${condition})`);
      equals.push(`${value} IS NOT DISTINCT FROM ${placeholder}`);
    }
    const id = sql.param(cursor.id, '::bigint');
    const rowAfter = identExpr === undefined || cursor.e === undefined
      ? `${idExpr} > ${id}`
      : `(${idExpr}, ${identExpr}) > (${id}, ${sql.param(cursor.e, '::bigint')})`;
    const tail = equals.length === 0 ? rowAfter : `${equals.join(' AND ')} AND ${rowAfter}`;
    return `(${[...conditions, tail].join(' OR ')})`;
  }

  /** One entity from a node row, the catalogue's own entries included. */
  private entityFromRow(row: Record<string, unknown>, lang?: string, catalogueEntry?: CatalogueValue): EntityValue | undefined {
    const nodeId = String(row['node_id']);
    const uid = String(row['uid']);
    const key = row['key'] as Record<string, unknown>;
    const entityName = String(row['entity']);
    // The catalogue's own entries are graph vertices of `manifest.kind`: they answer as catalogue entities, from the
    // entry the product's start published, and are not records of a declared kind.
    if (entityName === 'manifest.kind') {
      const catalogue = catalogueEntry ?? this.catalogueRead?.byId.get(nodeId);
      return catalogue === undefined ? undefined : { nodeId, uid, kind: 'catalogue', key, typeName: 'CatalogueEntity', catalogue, ...(lang === undefined ? {} : { lang }) };
    }
    const typeName = kindTypeNameOf(entityName);
    if (!this.kindByType.has(typeName)) return undefined;
    return { nodeId, uid, kind: entityName, key, typeName, ...(lang === undefined ? {} : { lang }) };
  }
}

/** The `<field>Where` operators, as a SQL clause over one expression. */
function compareClause(expr: string, type: FieldType, operator: string, value: unknown, sql: Sql): string | undefined {
  const cast = castOf(type);
  if (operator === '_eq') return `${expr} IS NOT DISTINCT FROM ${sql.param(value, cast)}`;
  if (operator === '_neq') return `${expr} IS DISTINCT FROM ${sql.param(value, cast)}`;
  if (operator === '_in') return Array.isArray(value) ? `${expr} = ANY(${sql.param(value, `${cast}[]`)})` : undefined;
  if (operator === '_nin') return Array.isArray(value) ? `NOT (${expr} = ANY(${sql.param(value, `${cast}[]`)}))` : undefined;
  if (operator === '_contains' && type === 'text') return `(${expr} ILIKE '%' || ${sql.param(value, '::text')} || '%')`;
  if (operator === '_like' && type === 'text') return `(${expr} LIKE ${sql.param(value, '::text')})`;
  if (operator === '_lt') return `${expr} < ${sql.param(value, cast)}`;
  if (operator === '_lte') return `${expr} <= ${sql.param(value, cast)}`;
  if (operator === '_gt') return `${expr} > ${sql.param(value, cast)}`;
  if (operator === '_gte') return `${expr} >= ${sql.param(value, cast)}`;
  if (operator === '_is_null') return value === true ? `${expr} IS NULL` : value === false ? `${expr} IS NOT NULL` : undefined;
  return undefined;
}

/** The value one catalogue field shows to a filter or an order. */
function describeCatalogue(value: CatalogueValue, field: string): unknown {
  switch (field) {
    case 'name': return value.name;
    case 'title': return value.entry['labels'] === undefined ? null : catalogueTitleOf(value);
    case 'definition': return typeof value.entry['definition'] === 'string' ? value.entry['definition'] : null;
    case 'group': return typeof value.entry['area'] === 'string' ? value.entry['area'] : null;
    case 'subgroup': return typeof value.entry['subgroup'] === 'string' ? value.entry['subgroup'] : null;
    case 'purpose': return typeof value.entry['purpose'] === 'string' ? value.entry['purpose'] : null;
    case 'taken': return value.taken;
    default: return null;
  }
}

/** A catalogue entry's title in English, for a comparison: the reader's language has no meaning in a filter. */
function catalogueTitleOf(value: CatalogueValue): string | null {
  const labels = value.entry['labels'] as Record<string, { one?: unknown }> | undefined;
  const one = labels?.['en']?.one ?? labels?.['ru']?.one;
  return typeof one === 'string' ? one : null;
}

/** The operators a catalogue field takes, in memory. */
function matchesOperator(held: unknown, operator: string, wanted: unknown): boolean {
  if (operator === '_eq') return JSON.stringify(held) === JSON.stringify(wanted ?? null);
  if (operator === '_neq') return JSON.stringify(held) !== JSON.stringify(wanted ?? null);
  if (operator === '_in') return Array.isArray(wanted) && wanted.some((one) => JSON.stringify(one) === JSON.stringify(held));
  if (operator === '_nin') return Array.isArray(wanted) && !wanted.some((one) => JSON.stringify(one) === JSON.stringify(held));
  if (operator === '_contains') return typeof held === 'string' && typeof wanted === 'string' && held.toLowerCase().includes(wanted.toLowerCase());
  if (operator === '_like') {
    if (typeof held !== 'string' || typeof wanted !== 'string') return false;
    const pattern = wanted.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/%/gu, '.*').replace(/_/gu, '.');
    return new RegExp(`^${pattern}$`, 'u').test(held);
  }
  if (operator === '_is_null') return wanted === true ? held === null || held === undefined : held !== null && held !== undefined;
  if (operator === '_lt' || operator === '_lte' || operator === '_gt' || operator === '_gte') {
    if (held === null || wanted === null || held === undefined || wanted === undefined) return false;
    const comparison = typeof held === 'number' && typeof wanted === 'number' ? held - wanted : String(held).localeCompare(String(wanted));
    return operator === '_lt' ? comparison < 0 : operator === '_lte' ? comparison <= 0 : operator === '_gt' ? comparison > 0 : comparison >= 0;
  }
  return false;
}

/** One catalogue order comparison: nulls last, then the direction. */
function compareCatalogue(left: unknown, right: unknown, direction: 'ASC' | 'DESC'): number {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;
  const comparison = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
  return direction === 'ASC' ? comparison : -comparison;
}

/** A lexicographic cursor comparison over catalogue order values: at most -1, 0 or 1. */
function compareCatalogueValues(left: readonly unknown[], right: readonly unknown[], directions: readonly ('ASC' | 'DESC')[]): number {
  for (const [at, direction] of directions.entries()) {
    const compared = compareCatalogue(left[at], right[at], direction);
    if (compared !== 0) return compared;
  }
  return 0;
}

/** The empty connection a relation that cannot apply answers. */

/**
 * The place a value was read as a reader reads it (ALX-3016): the file path the locator names and the line it opens at,
 * with the revision's short commit when the locator carries one. A locator that names no file answers null, and the
 * caller falls back to what the evidence target itself is called. The digest the store holds for the text is never a
 * reader's name for the place: it stays in the locator for the fragment read.
 */
function readablePlace(locator: Readonly<Record<string, unknown>> | null | undefined): string | null {
  if (locator === null || locator === undefined) return null;
  const path = locator['path'];
  if (typeof path !== 'string' || path === '') return null;
  const line = typeof locator['lineStart'] === 'number' ? `:${String(locator['lineStart'])}` : '';
  const commit = locator['commit'];
  const revision = typeof commit === 'string' && commit !== '' ? ` · ${commit.slice(0, 7)}` : '';
  return `${path}${line}${revision}`;
}
