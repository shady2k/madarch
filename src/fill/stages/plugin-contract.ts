/**
 * The table a manifest kind declares for itself (decision 0034, item 14 and
 * decision 0035, items 17 and 18): each field of a kind in `madarch/catalog.yaml`
 * names its producer — a plugin field (`glossary@1.definition`) or the agent with
 * a description — and the kind's fields and key build the kind's table. No code
 * per kind: the engine reads the declarations, the plugin's own contract supplies
 * each bound field's type and the fields it declares beside them, and the key
 * fields name the entity.
 *
 * Every field of the kind is a column of its opinion table (A3 of the 2026-11-10
 * amendment), its key fields among the declarations but not among the columns: the
 * key stands once in the vertex (`node.key`). A kind no declaration fills — a
 * document kind whose entities only the agent writes — is no part of this
 * contract, and no table stands for it.
 */
import { generatedTableName, type EdgeContract, type FieldContract, type GraphContract, type VertexContract } from '../../graph/contract.js';
import type { GeneratedEdgeRead, GeneratedKindRead } from '../../knowledge/graph-read.js';
import { declaredEdgeFields, declaredKindFields, deferredEdgesOf, type FieldDecl, type KindsManifest, type PluginFieldDecl } from '../../product/manifest/kinds.js';
import { productPageTemplate } from '../../knowledge/page-template-kind.js';
import { fillKindsOf, planFillDeclarations } from '../../plugin/fill-declarations.js';
import { inheritProtectedContract } from '../../graph/system-contract.js';
import { evidenceSupportRoles } from '../../graph/evidence-support.js';

/**
 * One field's storage contract: its type, the value contract it rests on and whether a column admits null. A field a
 * declaration names states nullability with `nullable`; a plugin's own field states it with `required`, and a field a
 * plugin declares is optional to it unless it says otherwise (decision 0035, item 18).
 */
function fieldContractOf(field: FieldDecl | PluginFieldDecl): FieldContract {
  const nullable = 'required' in field ? field.required === false : field.nullable === true;
  return { name: field.name, type: field.type, ...('valueType' in field && field.valueType !== undefined ? { valueType: field.valueType as string } : {}), ...(field.schema === undefined ? {} : { schema: field.schema as NonNullable<FieldContract['schema']> }), ...(nullable ? { nullable: true } : {}) };
}

/**
 * The vertex tables a manifest's own declarations make: one for every kind whose
 * fields name a producer, with every bound field as a column of its opinion table,
 * one row per opinion of each.
 */
export function manifestContractOf(manifest: KindsManifest): GraphContract {
  const vertex: VertexContract[] = [];
  const waiver = manifest.semanticBindings?.get('priority-waiver');
  for (const kind of manifest.kinds.values()) {
    const base = kind.systemBase;
    // Every kind the product takes has its table (owner's rule, 2026-11-13): the fill agent is a producer of
    // any kind, so a kind that declares no fields still holds its key and the label its page is named by. A kind with
    // no key is a kind of entities a producer makes with a random identity (the amendment, point 2).
    const keyFields = base?.key ?? kind.key ?? [];
    let capability = '';
    for (const field of kind.fields ?? []) if (field.binding?.kind === 'plugin') capability = capability === '' ? field.binding.plugin : capability;
    // The field set is the one the published schema shows (madarch-q3ak.2): the declaration's fields and the ones the
    // plugin's own contract declares for the kind, so every field a page can read has its value table.
    const fields: FieldContract[] = declaredKindFields(kind, manifest).map(fieldContractOf);
    // A kind that declares no field still has a table, and it holds the label its page is named by.
    if (fields.length === 0 && base === undefined) fields.push({ name: kind.title ?? 'label', type: 'text', nullable: true });
    vertex.push({ ...base, ...(waiver?.kind === kind.name ? { requiresWorkOrderOverride: true } : {}), ...(kind.statusWorkflow === undefined ? {} : { statusWorkflow: kind.statusWorkflow }), ...(kind.duplicateSubjectEdge===undefined?{}:{duplicateSubjectEdge:kind.duplicateSubjectEdge}), ...(kind.semantics==='term'?{duplicateSubjectRequired:true}:{}), ...(kind.evidence === undefined ? {} : { evidence: kind.evidence }), ...(kind.contractUid === undefined ? {} : { contractUid: kind.contractUid }), ...(kind.identity === undefined ? {} : { identity: kind.identity }), name: kind.name, table: generatedTableName(kind.name, 'vertex'), fields, key: keyFields, ...(kind.keyEdges === undefined ? {} : { keyEdges: kind.keyEdges }), capability: kind.systemBase === undefined ? (capability === '' ? 'agent' : capability) : base!.capability });
  }
  const { fallback } = productPageTemplate(manifest);
  if (fallback !== undefined && !vertex.some(kind => kind.name === fallback.name)) vertex.push(fallback);
  const support = evidenceSupportRoles(manifest.semanticBindings);
  return inheritProtectedContract({ vertex, edge: edgeContractsOf(manifest), dictionary: [], ...(support === undefined ? {} : { evidenceSupport: support }), ...(manifest.valueTypes === undefined ? {} : { valueTypes: manifest.valueTypes }) }, {
    vertex: [...manifest.kinds.values()].flatMap(kind => kind.systemBase === undefined ? [] : [kind.systemBase]),
    edge: [], dictionary: [],
  });
}

/**
 * The edge tables a manifest's own edge declarations and their plugin's contract make (decision 0035, items 7 and 18):
 * the edge's attributes are the ones the published schema shows — the declaration's, complete with the ones the filling
 * plugin's contract declares — and the manifest states its ends, whether it repeats and what tells its repeats apart.
 */
function edgeContractsOf(manifest: KindsManifest): EdgeContract[] {
  const edges: EdgeContract[] = [];
  const waiver = manifest.semanticBindings?.get('priority-waiver');
  const waiverEdges = new Set(Object.values(waiver?.edges ?? {}).map(edge => edge.kind));
  const reservationEdges = new Set(Object.values(manifest.semanticBindings?.get('subtree-hold')?.edges ?? {}).map(edge => edge.kind));
  const deferred = new Set(deferredEdgesOf(manifest));
  for (const edge of [...(manifest.edges?.values() ?? [])].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))) {
    if (deferred.has(edge)) continue;
    // Every declared edge kind has its table (owner's rule, 2026-11-13): a plugin's contract supplies the attributes it
    // fills, and an edge no plugin fills keeps the attributes its own declaration names.
    const fields: FieldContract[] = declaredEdgeFields(edge, manifest).map(fieldContractOf);
    edges.push({
      // Every declared edge keeps an opinion table, even with no fields of its own: the table holds the statement that
      // the edge exists and who made it, which is what a complete answer is compared with and removed by.
      ...edge.systemBase, ...(waiverEdges.has(edge.name) ? { requiresWorkOrderOverride: true } : {}), ...(reservationEdges.has(edge.name) ? { queueOwned: true } : {}), ...(edge.contractUid === undefined ? {} : { contractUid: edge.contractUid }), name: edge.name,
      ...(edge.systemBase === undefined ? { table: generatedTableName(edge.name, 'edge') } : edge.systemBase.table === undefined ? {} : { table: edge.systemBase.table }),
      cardinality: edge.cardinality,
      ...(edge.behaviour === undefined ? {} : { behaviour: edge.behaviour }),
      labels: edge.labels,
      from: edge.from,
      to: edge.to,
      repeats: edge.repeats,
      ...(edge.discriminator === undefined ? {} : { discriminator: edge.discriminator }),
      fields,
      capability: edge.capability ?? 'manifest',
    });
  }
  return [...inheritProtectedContract({ vertex: [], edge: edges, dictionary: [] }, { vertex: [], edge: [...(manifest.edges?.values() ?? [])].flatMap(edge => edge.systemBase === undefined ? [] : [edge.systemBase]), dictionary: [] }).edge];
}

/**
 * The manifest-declared kinds a reader reads, with the table each declaration made: the columns its opinions state,
 * the types they are stored as and the natural key. This is the whole of what a reader needs to answer one of these
 * kinds' vertices, and no kind's name stands in it.
 */
export function declaredKindReads(manifest: KindsManifest): Map<string, GeneratedKindRead> {
  const reads = new Map<string, GeneratedKindRead>();
  const plan = planFillDeclarations({
    kinds: fillKindsOf(manifest),
    plugins: [...(manifest.plugins?.values() ?? [])].flatMap((plugin) => plugin.declaration === undefined ? [] : [{ manifest: plugin.declaration, file: plugin.declarationFile ?? manifest.file, text: plugin.declarationText }]),
    selectedKinds: [],
  });
  for (const vertex of graphContractOf(manifest).vertex) {
    const columns = vertex.fields.filter((field) => !vertex.key.includes(field.name)).map((field) => field.name);
    const types = Object.fromEntries(vertex.fields.map((field) => [field.name, field.type]));
    reads.set(vertex.name, { kind: vertex.name, table: vertex.table, columns, types, key: vertex.key, ...(vertex.keyEdges === undefined ? {} : { keyEdges: vertex.keyEdges }),
      producers: Object.fromEntries(columns.map((field) => [field, plan.declaredProducers(vertex.name, field)])),
    });
  }
  return reads;
}

/**
 * The edge kinds a reader reads, with the table each declaration made: the columns, their types and the ends the
 * manifest states. A kind with no fields has no table of its own and answers from the `edge` row alone.
 */
export function declaredEdgeReads(manifest: KindsManifest): Map<string, GeneratedEdgeRead> {
  const reads = new Map<string, GeneratedEdgeRead>();
  for (const edge of edgeContractsOf(manifest)) {
    reads.set(edge.name, {
      kind: edge.name,
      ...(edge.table === undefined ? {} : { table: edge.table }),
      columns: edge.fields.map((field) => field.name),
      types: Object.fromEntries(edge.fields.map((field) => [field.name, field.type])) as GeneratedEdgeRead['types'],
      from: edge.from,
      to: edge.to,
    });
  }
  return reads;
}

/** The graph contract is exactly the product's ordinary declarations. */
export function graphContractOf(manifest: KindsManifest): GraphContract {
  return manifestContractOf(manifest);
}
