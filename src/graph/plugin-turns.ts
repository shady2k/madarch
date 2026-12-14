/**
 * The graph reads a plugin's turn plans by (decision 0035, item 15: plugins work
 * from the graph): the file vertices a kind's documents are, and the entities a
 * producer already holds — its claims and where each was read. The reads stand in
 * this module because only the storage layer runs a query; the turn that drives a
 * plugin asks for them by name and never builds a statement itself.
 */
import type { SqlExecutor } from '../sql-driver.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { activeExistenceSql, loadAssertions, type StoredAssertion } from './assertion-read.js';
import type { DatabaseOwner } from '../adapters/database-owner.js';
import { endpointKindNames, type GraphContract, type VertexContract } from './contract.js';
import { readKindAssertions, readKindsAssertions, type AssertionRecord } from './records.js';
import { edgeRowsIn, readRunNodeIn } from './fill-state.js';
import { producerSucceeded, type ProducerEnd, type ProducerOutcome } from '../fill/producer-outcomes.js';
import { withSpan } from '../obs/trace.js';
import { vertexKindPresentSql } from './system-contract.js';

/** The SDK reference envelope carries natural keys and parent roles, not host uids. */
export function sdkReference(reference: import('./contract.js').EntityRefDraft): import('../plugin/protocol.js').PluginEntityRef {
  return { kind: reference.kind, key: reference.key, ...(reference.keyEdges === undefined ? {} : {
    keyEdges: Object.fromEntries(Object.entries(reference.keyEdges).map(([role, parent]) => [role, sdkReference(parent)])),
  }) };
}

/** Reconstruct parent-key references from active graph edges, never scalar names. */
export async function referenceOf(tx: SqlExecutor, contract: GraphContract, kind: string, id: number, seen: ReadonlySet<number> = new Set(), selector: { readonly validAt?: string; readonly recordedAt?: string } = {}): Promise<import('./contract.js').EntityRefDraft> {
  if (seen.has(id)) throw new Error(`${import.meta.path}:21: key-edge instance cycle at node ${id}`);
  const found = await withSpan('graph.plugin-turns.referenceOf', { 'db.system': 'postgres' }, async () => await tx.query<{ uid: string; key: Record<string, import('./contract.js').KeyValueDraft> }>('SELECT uid::text,key FROM node WHERE id=$1', [id]));
  const row = found.rows[0];
  if (row === undefined) throw new Error(`${import.meta.path}:24: missing reference endpoint ${id}`);
  const vertex = contract.vertex.find(v => v.name === kind);
  if (vertex === undefined) throw new Error(`${import.meta.path}:26: undeclared endpoint kind ${kind}`);
  const keyEdges: Record<string, import('./contract.js').EntityRefDraft> = {};
  for (const role of vertex.keyEdges ?? []) {
    const edges = (await readKindAssertions(tx, 'edge', role.edge, [], { ...selector, contract })).filter(e => (role.direction === 'from' ? e.from : e.to) === id);
    if (edges.length !== 1) throw new Error(`${import.meta.path}:30: ${kind} ${row.uid} requires exactly one key edge ${role.role}, found ${edges.length}`);
    const parentId = (role.direction === 'from' ? edges[0]!.to : edges[0]!.from)!;
    const parent = await withSpan('graph.plugin-turns.referenceOf', { 'db.system': 'postgres' }, async () => await tx.query<{ kind: string }>('SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=$1', [parentId]));
    if (parent.rows[0] === undefined) throw new Error(`${import.meta.path}:33: missing key endpoint ${parentId}`);
    keyEdges[role.role] = await referenceOf(tx, contract, parent.rows[0].kind, parentId, new Set([...seen, id]), selector);
  }
  return { kind, key: row.key, uid: row.uid, ...(Object.keys(keyEdges).length === 0 ? {} : { keyEdges }) };
}

/**
 * One edge row a key-edge read returns: the ends the graph holds, whether the read takes active assertions or stored rows.
 */
type KeyEdgeRow = { readonly from?: number; readonly to?: number };
type KeyEdgeCandidate = KeyEdgeRow & { readonly kind: string; readonly id: number };

type ReferenceSelector = { readonly validAt?: string; readonly recordedAt?: string };

export async function referencesOf(tx: SqlExecutor, contract: GraphContract, kind: string, ids: readonly number[], selector: ReferenceSelector = {}, options: { readonly scoped?: boolean } = {}): Promise<Map<number, import('./contract.js').EntityRefDraft>> {
  return (await referencesByKind(tx, contract, new Map([[kind, ids]]), selector, options)).get(kind) ?? new Map();
}

/** Resolve a whole batch of reference roots, sharing key-edge and endpoint reads across kinds. */
export async function referencesByKind(tx: SqlExecutor, contract: GraphContract, roots: ReadonlyMap<string, Iterable<number>>, selector: ReferenceSelector, options: { readonly stored?: boolean; readonly scoped?: boolean }): Promise<Map<string, Map<number, import('./contract.js').EntityRefDraft>>> {
  return await withSpan('graph.plugin-turns.referencesOf', {}, async () => {
    const ids = [...new Set([...roots.values()].flatMap(group => [...group]))];
    if (ids.length === 0) return new Map();
    const kinds = new Set<string>();
    const edgeKinds = new Set<string>();
    const visit = (name: string): void => {
      if (kinds.has(name)) return;
      kinds.add(name);
      for (const role of contract.vertex.find(vertex => vertex.name === name)?.keyEdges ?? []) {
        edgeKinds.add(role.edge);
        const edge = contract.edge.find(edge => edge.name === role.edge)!;
        for (const parent of endpointKindNames(role.direction === 'from' ? edge.to : edge.from, contract.vertex)) visit(parent);
      }
    };
    for (const kind of roots.keys()) visit(kind);
    const names = [...edgeKinds];
    // Follow only roles reachable from these candidates. A parent with many children must not pull siblings into a lookup.
    // Effective edges preserve the physical ends of key edges. Their assertions still decide which ones stand.
    // Stored identity also follows a retracted child's key edge so its revision can name the original parent.
    const narrow = (options.scoped === true || options.stored === true) && names.length > 0;
    const scoped = !narrow ? undefined : (await tx.query<KeyEdgeCandidate>(`
      WITH RECURSIVE roles AS MATERIALIZED (
        SELECT declaration.child, declaration.edge, declaration.direction
        FROM jsonb_to_recordset($2::jsonb) declaration(child text, edge text, direction text)
      ), parents(id) AS (
        SELECT unnest($1::bigint[])
        UNION
        SELECT CASE role.direction WHEN 'from' THEN e.to_node ELSE e.from_node END
        FROM parents p JOIN node n ON n.id=p.id JOIN entity child ON child.id=n.entity_id
        JOIN roles role ON role.child=child.name JOIN entity ek ON ek.name=role.edge
        JOIN edge e ON e.entity_id=ek.id AND (
          (role.direction='from' AND e.from_node=p.id) OR (role.direction='to' AND e.to_node=p.id)
        )
      )
      SELECT DISTINCT ek.name AS kind,e.id,e.from_node AS "from",e.to_node AS "to"
        FROM parents p JOIN node n ON n.id=p.id JOIN entity child ON child.id=n.entity_id
        JOIN roles role ON role.child=child.name JOIN entity ek ON ek.name=role.edge
        JOIN edge e ON e.entity_id=ek.id AND (
          (role.direction='from' AND e.from_node=p.id) OR (role.direction='to' AND e.to_node=p.id)
        )`,
    [ids, JSON.stringify(contract.vertex.filter(vertex => kinds.has(vertex.name)).flatMap(vertex =>
      (vertex.keyEdges ?? []).map(role => ({ child: vertex.name, edge: role.edge, direction: role.direction }))))])).rows;
    const candidates = new Map<string, KeyEdgeCandidate[]>(names.map(name => [name, []]));
    for (const row of scoped ?? []) candidates.get(row.kind)!.push(row);
    const batches = names.length === 0 ? [] : options.stored === true ? names.map(name => candidates.get(name)!) : await readKindsAssertions(tx, names.map(name => ({
      sort: 'edge', kind: name, fields: [], ...(scoped === undefined ? {} : { subjectIds: candidates.get(name)!.map(row => Number(row.id)) }),
    })), { ...selector, contract });
    const edges = new Map(names.map((name, index) => [name, batches[index]!]));
    const nodeIds = [...new Set([...ids, ...batches.flatMap(rows => rows.flatMap(row => [row.from!, row.to!]))])];
    const nodes = (await tx.query<{ id: number; uid: string; kind: string; key: Record<string, import('./contract.js').KeyValueDraft> }>(`SELECT n.id,n.uid::text,n.key,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])`, [nodeIds])).rows;
    const byId = new Map(nodes.map(node => [Number(node.id), node]));
    const byEndpoint = new Map<string, KeyEdgeRow[]>();
    for (const [name, rows] of edges) for (const row of rows) for (const side of ['from', 'to'] as const) {
      const key = `${name}:${side}:${row[side]}`;
      const held = byEndpoint.get(key);
      if (held === undefined) byEndpoint.set(key, [row]); else held.push(row);
    }
    const build = (name: string, id: number, seen: ReadonlySet<number>): import('./contract.js').EntityRefDraft => {
      if (seen.has(id)) throw new Error(`${import.meta.path}:65: key-edge instance cycle at node ${id}`);
      const node = byId.get(id);
      if (node === undefined) throw new Error(`${import.meta.path}:67: missing reference endpoint ${id}`);
      const vertex = contract.vertex.find(vertex => vertex.name === name);
      if (vertex === undefined) throw new Error(`${import.meta.path}:69: undeclared endpoint kind ${name}`);
      const keyEdges: Record<string, import('./contract.js').EntityRefDraft> = {};
      for (const role of vertex.keyEdges ?? []) {
        const links = byEndpoint.get(`${role.edge}:${role.direction}:${id}`) ?? [];
        if (links.length !== 1) throw new Error(`${import.meta.path}:73: ${name} ${node.uid} requires exactly one key edge ${role.role}, found ${links.length}`);
        const parentId = (role.direction === 'from' ? links[0]!.to : links[0]!.from)!;
        const parent = byId.get(parentId);
        if (parent === undefined) throw new Error(`${import.meta.path}:76: missing key endpoint ${parentId}`);
        keyEdges[role.role] = build(parent.kind, parentId, new Set([...seen, id]));
      }
      return { kind: name, key: node.key, uid: node.uid, ...(Object.keys(keyEdges).length === 0 ? {} : { keyEdges }) };
    };
    return new Map([...roots].map(([kind, group]) => [kind, new Map([...group].map(id => [id, build(kind, id, new Set())]))]));
  });
}

/** One file vertex of the graph: the repository it stands in and its path from that repository's root. */
export interface GraphFileRow {
  readonly repository: string;
  readonly path: string;
  readonly reference: import('../plugin/protocol.js').PluginEntityRef;
}

/**
 * Every file vertex of the graph, in code point order of its repository and path: a file that is in a repository's
 * current tree (its `contains` edge stands) and not removed. A product that declares no code kind holds no file
 * table, and the answer is empty — never an error.
 *
 * `repositories` is the current run's pinned revision set (ALX-2108): a repository the run does not pin — a renamed or
 * unlinked one — is no input of this run's turns, so its files are not listed for `git`, `imports`, `db-schema` or
 * `glossary` to read. The producer's own facts (`graph.ownFacts`) keep the old repository in its source's scope, which is
 * how a `git`/`imports` turn reconciles and retires what it stated there: a listing answers what this run may fill, never
 * what an older run left behind. A read that names no set lists every active file, as a conformance probe asks it.
 */
interface GraphFileSelection {
  readonly manifest?: KindsManifest;
  readonly repositories?: readonly string[];
  readonly matchesPath?: (path: string) => boolean;
}

async function fileListingManifest(tx: SqlExecutor): Promise<KindsManifest> {
  const { readPublishedManifest } = await import('./manifest-publication.js');
  const manifest = await readPublishedManifest(tx);
  if (manifest === undefined) throw new Error(`${import.meta.path}:53: file listing requires the published contract`);
  return manifest;
}

export async function graphFiles(owner: DatabaseOwner, contract: GraphContract, options: GraphFileSelection = {}): Promise<GraphFileRow[]> {
  return await withSpan('graph.pluginFiles', {}, async () => await owner.transaction('snapshot', async tx => {
    const manifest = options.manifest ?? await fileListingManifest(tx);
    const listed = await listedGraphFiles(tx, contract, manifest, options);
    const references = await referencesOf(tx, contract, resolveFileText(manifest).kind, listed.map(entry => entry.id), {}, { scoped: options.matchesPath !== undefined });
    const pinned = options.repositories === undefined ? undefined : new Set(options.repositories);
    const rows = listed.filter(entry => pinned === undefined || pinned.has(entry.name))
      .map(entry => ({ repository: entry.name, path: entry.path, reference: sdkReference(references.get(entry.id)!) }));
    return rows.sort((a,b)=>a.repository<b.repository?-1:a.repository>b.repository?1:a.path<b.path?-1:a.path>b.path?1:0);
  }));
}

async function listedGraphFiles(tx: SqlExecutor, contract: GraphContract, manifest: KindsManifest, options: GraphFileSelection, subjectIds?: readonly number[]) {
  const fileRole = resolveFileText(manifest);
  const { kind, path: pathField, membership: parent, repositories: repositoryRoles } = fileRole;
  const fileDecl = contract.vertex.find(declaration => declaration.name === kind);
  if (fileDecl === undefined || parent === undefined || repositoryRoles.size === 0) return [];
  const fieldsOf = (vertex: VertexContract, field: string) => {
    if (!vertex.fields.some(declaration => declaration.name === field)) throw new Error(`${manifest.file}:1: file listing names undeclared field ${vertex.name}.${field}`);
    return vertex.key.includes(field) ? [] : [field];
  };
  const fields = fieldsOf(fileDecl, pathField);
  const selection = { contract, currentValues: true, includeEvidence: false } as const;
  const scalar = (row: import('./records.js').AssertionRecord, field: string): unknown => Object.hasOwn(row.key, field) ? row.key[field] : row.values[field];
  const matchesPath = (path: unknown): boolean => typeof path !== 'string'
    || (visibleSourcePath(path, fileRole.exclusions) && options.matchesPath?.(path) !== false);
  // When path is a key, discard nonmatching identities before loading their assertions. A catalogue may also bind
  // path to a value, in which case the value must be read before it can be matched.
  const files = (await readKindAssertions(tx, 'vertex', kind, fields, {
    ...selection, subjectIds,
    ...(fields.length > 0 ? {} : { matchIdentity: row => matchesPath(row.key[pathField]) }),
  })).filter(file => matchesPath(scalar(file, pathField)));
  if (files.length === 0) return [];
  const repositoryRequests = contract.vertex.flatMap(vertex => {
    const field = repositoryRoles.get(vertex.name);
    return field === undefined ? [] : [{ sort: 'vertex' as const, kind: vertex.name, fields: fieldsOf(vertex, field) }];
  });
  const scoped = subjectIds !== undefined || options.matchesPath !== undefined;
  const [links, ...repositories] = await readKindsAssertions(tx, [{
    sort: 'edge', kind: parent.edge, fields: [],
    ...(scoped ? { edgeEndpoints: { direction: parent.direction, ids: files.map(file => file.id) } } : {}),
  }, ...repositoryRequests], selection);
  const linksByFile = new Map<number, import('./records.js').AssertionRecord[]>();
  for (const edge of links!) {
    const fileId = parent.direction === 'from' ? edge.from : edge.to;
    if (fileId === undefined) continue;
    const held = linksByFile.get(fileId);
    if (held === undefined) linksByFile.set(fileId, [edge]); else held.push(edge);
  }
  const repositoriesById = new Map(repositories.flatMap((rows, index) =>
    rows.map(row => [row.id, { row, nameField: repositoryRoles.get(repositoryRequests[index]!.kind)! }] as const)));
  const listed: { id: number; path: string; name: string }[] = [];
  for (const file of files) {
    const linksOfFile = linksByFile.get(file.id) ?? [];
    if (linksOfFile.length === 0) continue;
    if (linksOfFile.length !== 1) throw new Error(`${manifest.file}:${parent.line}: file ${file.uid} has ambiguous repository membership`);
    const repositoryId = (parent.direction === 'from' ? linksOfFile[0]!.to : linksOfFile[0]!.from)!;
    const repository = repositoriesById.get(repositoryId);
    if (repository === undefined) throw new Error(`${manifest.file}:${parent.line}: file ${file.uid} repository endpoint is not an active ${[...repositoryRoles.keys()].join(' or ')}`);
    const path = scalar(file, pathField), name = scalar(repository.row, repository.nameField);
    if (typeof path !== 'string' || typeof name !== 'string') throw new Error(`${manifest.file}:1: file path and repository name bindings require text values`);
    listed.push({ id: file.id, path, name });
  }
  return listed;
}

/** Test file availability in batches, without hydrating references for the entire file listing. */
export async function activeFileParentExistsIn(tx: SqlExecutor, contract: GraphContract, repositories: readonly string[] | undefined, published?: KindsManifest): Promise<boolean> {
  return await withSpan('graph.fill.requiredFileParent', {}, async () => {
    if (repositories?.length === 0) return false;
    const pinned = repositories === undefined ? undefined : new Set(repositories);
    const manifest = published ?? await fileListingManifest(tx);
    const file = resolveFileText(manifest);
    if (file.membership === undefined || file.repositories.size === 0) return false;
    const pageSize = 128;
    let after = 0;
    while (true) {
      const candidates = (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n
        WHERE n.entity_id=(SELECT id FROM entity WHERE name=$1) AND n.id>$2 ORDER BY n.id LIMIT $3`,
      [file.kind, after, pageSize])).rows.map(row => Number(row.id));
      if (candidates.length === 0) return false;
      const listed = await listedGraphFiles(tx, contract, manifest, {}, candidates);
      if (listed.some(entry => pinned === undefined || pinned.has(entry.name))) return true;
      if (candidates.length < pageSize) return false;
      after = candidates.at(-1)!;
    }
  });
}

/** Whether at least one allowed kind has an active parent in the current root graph. */
export async function activeParentExistsIn(tx: SqlExecutor, kinds: readonly string[]): Promise<boolean> {
  if (kinds.length === 0) return false;
  return await withSpan('graph.fill.requiredParent', {}, async () =>
    (await tx.query<{ present: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM node n JOIN entity k ON k.id=n.entity_id
      WHERE k.name=ANY($1::text[]) AND graph_vertex_active(n.id,k.name,1)
    ) AS present`, [kinds])).rows[0]!.present);
}

/** One entity a producer holds: its natural key values, and the file its open opinion was read in. */
export interface ProducerEntity {
  readonly key: import('../plugin/protocol.js').PluginKeyValues;
  readonly path: string | null;
  readonly uid: string;
  readonly keyEdges: Readonly<Record<string, import('./contract.js').EntityRefDraft>>;
}

/**
 * The entities of one kind a producer already holds, with the path of their evidence: what a unit's answer is compared
 * with, so an entity the unit no longer holds is a removal. A kind with no table answers nothing.
 */
export async function producerEntities(owner: DatabaseOwner, contract: GraphContract, kind: string, sourceUid: string): Promise<ProducerEntity[]> {
  const vertex: VertexContract | undefined = contract.vertex.find((held) => held.name === kind);
  if (vertex === undefined) return [];
  return await withSpan('graph.producerEntities', {}, async () => await owner.transaction('snapshot', async tx => {
    const hasMerges = (await tx.query<{ present: boolean }>(`SELECT ${vertexKindPresentSql('system.merge')} AS present`)).rows[0]!.present;
    // Restrict identities, not the final read's opinions or dispute selection.
    const existence = await loadAssertions(tx, 'vertex', kind, ['$exists'], undefined, { sourceUids: [sourceUid], projectMergedSubjects: hasMerges, currentValues: true });
    const subjectIds = [...new Set(existence.filter(assertion => assertion.active && assertion.value === true).map(assertion => assertion.subjectId))];
    const rows = await readKindAssertions(tx, 'vertex', kind, [], { contract, subjectIds });
    const refs = await referencesOf(tx, contract, kind, rows.map(row => row.id));
    const evidence = [...new Set(rows.flatMap(row => row.assertions.filter(assertion => assertion.source === sourceUid).flatMap(assertion => assertion.evidence)))];
    const locations = evidence.length === 0 ? [] : (await tx.query<{ uid: string; path: string }>(`SELECT n.uid::text,n.key->>'path' AS path FROM node n WHERE n.uid=ANY($1::uuid[]) AND n.key ? 'path' ORDER BY n.uid`, [evidence])).rows;
    const paths = new Map(locations.map(location => [location.uid, location.path]));
    return rows.filter(row => row.activeSources.includes(sourceUid)).map(row => {
      const ownEvidence = [...new Set(row.assertions.filter(assertion => assertion.source === sourceUid).flatMap(assertion => assertion.evidence))].sort();
      return { key: row.key as import('../plugin/protocol.js').PluginKeyValues, uid: row.uid, keyEdges: refs.get(row.id)!.keyEdges ?? {}, path: ownEvidence.map(uid => paths.get(uid)).find(path => path !== undefined) ?? null };
    });
  }));
}

/** Immutable evidence keys for the pinned revision of each live repository asserted by this producer. */
export async function producerRepositoryEvidence(owner: DatabaseOwner, contract: GraphContract, sourceUid: string, kind: string, nameField: string, pins: ReadonlyMap<string, string>, supportKinds: readonly string[]): Promise<Record<string, string>> {
  if (pins.size === 0) return {};
  return await withSpan('graph.producer-repository-evidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const repositories = await readKindAssertions(tx, 'vertex', kind, [], {
      contract, currentValues: true, includeEvidence: false,
      matchIdentity: ({ key }) => typeof key[nameField] === 'string' && pins.has(key[nameField]),
    });
    const pinnedAssertions = repositories.flatMap(repository => {
      const name = repository.key[nameField];
      const commit = typeof name === 'string' ? pins.get(name) : undefined;
      return commit === undefined ? [] : repository.assertions.flatMap(assertion =>
        assertion.source === sourceUid && assertion.active && assertion.property === '$exists' && assertion.value === true
          ? [{ id: assertion.id, name, commit }] : []);
    });
    if (pinnedAssertions.length === 0) return {};
    // Reasserting existence can attach evidence for a new pin to the same assertion.
    const { rows } = await tx.query<{ repository: string; digest: string }>(`
      WITH links AS MATERIALIZED (
        SELECT pin.name AS repository, pin.commit, evidence.id, evidence.discriminator, target.key->>'digest' AS digest
        FROM jsonb_to_recordset($1::jsonb) AS pin(id uuid, name text, commit text)
        JOIN node assertion ON assertion.uid=pin.id
        JOIN edge evidence ON evidence.from_node=assertion.id
        JOIN entity relation ON relation.id=evidence.entity_id AND relation.name='system.assertion-evidence' AND relation.sort='edge'
        JOIN node target ON target.id=evidence.to_node
        JOIN entity support ON support.id=target.entity_id AND support.name=ANY($2::text[])
        WHERE target.key ? 'digest'
      )
      SELECT DISTINCT ON (repository) repository, digest FROM links
      WHERE discriminator::jsonb->'locator'->>'commit'=commit
      ORDER BY repository, id DESC
    `, [JSON.stringify(pinnedAssertions), supportKinds]);
    return Object.fromEntries(rows.map(({ repository, digest }) => [repository, digest]));
  }));
}


/** File keys that still carry this source's edges, even if the file vertex was already removed. */
export async function producerEdgeKeys(owner: DatabaseOwner, sourceUid: string, pairs: readonly import('./producer-facts.js').OwnedEdgePair[]): Promise<readonly import('../plugin/protocol.js').PluginKeyValues[]> {
  if (pairs.length === 0) return [];
  return await withSpan('graph.producerEdgeKeys', {}, async () => await owner.transaction('snapshot', async tx => {
    const { rows } = await tx.query<{ key: import('../plugin/protocol.js').PluginKeyValues }>(`
      WITH pairs AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS pair(kind text, "from" text, "to" text, "partitionBy" text)),
      present AS (
        SELECT DISTINCT ON (subject.edge_id) subject.edge_id, a.operation
        FROM node source
        JOIN edge lineage ON lineage.to_node=source.id
        JOIN entity lineage_kind ON lineage_kind.id=lineage.entity_id AND lineage_kind.name='system.assertion-source'
        JOIN assertion a ON a.assertion_id=lineage.from_node
        JOIN assertion_edge_subject subject ON subject.assertion_id=a.assertion_id
        WHERE source.uid=$1::uuid AND a.property='$exists' AND a.context_id=1 AND a.language IS NULL
          AND a.valid_from<=transaction_timestamp() AND (a.valid_to IS NULL OR a.valid_to>transaction_timestamp())
          AND a.recorded_at<=transaction_timestamp()
        ORDER BY subject.edge_id, a.recorded_sequence DESC
      )
      SELECT DISTINCT CASE WHEN pair."partitionBy"='from' THEN f.key ELSE t.key END AS key
      FROM present
      JOIN edge e ON e.id=present.edge_id JOIN entity k ON k.id=e.entity_id
      JOIN node f ON f.id=e.from_node JOIN entity fk ON fk.id=f.entity_id
      JOIN node t ON t.id=e.to_node JOIN entity tk ON tk.id=t.entity_id
      JOIN pairs pair ON pair.kind=k.name AND pair."from"=fk.name AND pair."to"=tk.name
      WHERE present.operation='assert'
      ORDER BY key`, [sourceUid, JSON.stringify(pairs)]);
    return rows.map(row => row.key);
  }));
}

/** A completed graph unit pinned to the recorded boundary captured after completion. */
export interface PluginSnapshot {
  readonly unitUid: string;
  readonly recordedAt: string;
  readonly validAt: string;
  /** The completion the unit published, where it published one: a partition's answer as the joined parent reads it. */
  readonly outcome?: ProducerOutcome;
  readonly end?: ProducerEnd;
  readonly problems?: number;
  /** Read standing opinions at the captured boundary when one publication only records a delta. */
  readonly standing?: true;
}
export interface PartitionReference {
  readonly runId: string;
  readonly unitId: string;
  readonly generation: number;
}

/**
 * One completed unit a caller names: the stage scope a turn reads its predecessor at, or a unit's name and the
 * generation a partition reference holds. Never every unit of the run.
 */
interface CompletedUnitRequest {
  readonly scope?: string;
  readonly unitName?: string;
  readonly generation?: number;
}

/** How one request is named in an answer and in the refusal: its own scope, or the unit name it asks for. */
function completedUnitName(request: CompletedUnitRequest): string {
  if (request.scope !== undefined) return request.scope;
  return request.generation === undefined ? `${request.unitName ?? ''}` : `${request.unitName ?? ''}#${String(request.generation)}`;
}

/**
 * The completed units this run holds for these requests, read in one snapshot (madarch-khdwz).
 *
 * The run, its own and its inherited membership, and then the units the requests name: the value table of the field a
 * request is named by selects the candidates in the store, so the rows are the units that stated a requested scope (or
 * name) and never the run's whole membership with every property, and a read of several scopes is one snapshot instead
 * of one per scope.
 */
async function completedSnapshotsIn(tx: SqlExecutor, runId: string, requests: readonly CompletedUnitRequest[]): Promise<ReadonlyMap<string, PluginSnapshot>> {
  const wanted = new Map(requests.map(request => [completedUnitName(request), request]));
  // From the run: its own name, its own units and the units it inherited (0039.25).
  const run = await readRunNodeIn(tx, runId);
  if (run === undefined) throw new Error(`${import.meta.path}:136: expected one graph run ${runId}, found 0`);
  const relations = await edgeRowsIn(tx, 'system.unit-run', 'to', [run.id]);
  const inherited = await edgeRowsIn(tx, 'system.run-inherited-unit', 'from', [run.id]);
  const members = [...new Set([...relations.map(edge => edge.from), ...inherited.map(edge => edge.to)])];
  // The selection reads the one property a request is named by and the state and generation the caller filters by, and
  // the store narrows it to the values the requests state: the run's membership keeps the candidates to this run, and
  // the value tables keep them to the units that ever stated a requested scope or name (madarch-khdwz review).
  const selection = [...new Set(['state',
    ...(requests.some(request => request.generation !== undefined) ? ['generation'] : []),
    ...(requests.some(request => request.scope !== undefined) ? ['scope'] : []),
    ...(requests.some(request => request.unitName !== undefined) ? ['unit_name'] : [])])];
  const scopes = [...new Set(requests.flatMap(request => request.scope === undefined ? [] : [request.scope]))];
  const names = [...new Set(requests.flatMap(request => request.unitName === undefined ? [] : [request.unitName]))];
  const subjectValues = [
    ...(scopes.length === 0 ? [] : [{ field: 'scope', values: scopes }]),
    ...(names.length === 0 ? [] : [{ field: 'unit_name', values: names }]),
  ];
  const candidates = members.length === 0 ? [] : await readKindAssertions(tx, 'vertex', 'system.unit', selection, { subjectIds: members, subjectValues, currentValues: true });
  // One pass names the candidates by the value each request asks for, so a request is a lookup and never a walk of the
  // whole set: a turn of S scopes reads the run's units once, whatever S is.
  const byScope = new Map<string, AssertionRecord[]>();
  const byName = new Map<string, AssertionRecord[]>();
  const name = (held: Map<string, AssertionRecord[]>, value: unknown, unit: AssertionRecord): void => {
    if (typeof value !== 'string') return;
    const named = held.get(value);
    if (named === undefined) held.set(value, [unit]);
    else named.push(unit);
  };
  for (const unit of candidates) {
    name(byScope, unit.values['scope'], unit);
    name(byName, unit.values['unit_name'], unit);
  }
  const matched = new Map<string, AssertionRecord>();
  for (const [key, request] of wanted) {
    const pool = (request.scope === undefined ? byName.get(request.unitName ?? '') : byScope.get(request.scope)) ?? [];
    const found = request.scope === undefined
      ? pool.filter(unit => (request.generation === undefined || unit.values['generation'] === request.generation) && unit.values['state'] === 'published')
      : pool.filter(unit => unit.values['state'] === 'published');
    if (found.length !== 1) throw new Error(`${import.meta.path}:141: expected one completed graph unit ${runId}/${completedUnitName(request)}, found ${found.length}`);
    matched.set(key, found[0]!);
  }
  // Only the properties a snapshot is made of, and only for the units the requests matched.
  const requestsByUnit = new Map<number, string[]>();
  for (const [key, unit] of matched) {
    const keys = requestsByUnit.get(unit.id) ?? [];
    keys.push(key);
    requestsByUnit.set(unit.id, keys);
  }
  const values = await readKindAssertions(tx, 'vertex', 'system.unit', ['outcome', 'end_state', 'problems'], { subjectIds: [...requestsByUnit.keys()], currentValues: true });
  const clock = await withSpan('graph.plugin-turns.completedSnapshot', { 'db.system': 'postgres' }, async () => await tx.query<{ now: string }>('SELECT transaction_timestamp()::text AS now'));
  const now = clock.rows[0]!.now;
  const snapshots = new Map<string, PluginSnapshot>();
  const answered = new Map<string, PluginSnapshot>();
  for (const record of values) {
    const snapshot: PluginSnapshot = { unitUid: record.uid, recordedAt: now, validAt: now,
      ...(record.values['outcome'] === undefined ? {} : { outcome: String(record.values['outcome']) as ProducerOutcome }),
      ...(record.values['end_state'] === undefined ? {} : { end: String(record.values['end_state']) as ProducerEnd }),
      ...(record.values['problems'] === undefined ? {} : { problems: Number(record.values['problems']) }),
    };
    for (const key of requestsByUnit.get(record.id) ?? []) answered.set(key, snapshot);
  }
  // The answer is in the caller's order, not the store's: a map a caller walks reads in the order it asked.
  for (const key of wanted.keys()) {
    const snapshot = answered.get(key);
    if (snapshot !== undefined) snapshots.set(key, snapshot);
  }
  return snapshots;
}

/**
 * The completed units these predecessor scopes name, in one snapshot: the read a fill turn makes for the predecessors
 * it reads, whatever number of scopes it names (madarch-khdwz).
 */
export async function successfulPluginSnapshots(owner: DatabaseOwner, runId: string, scopes: readonly string[]): Promise<ReadonlyMap<string, PluginSnapshot>> {
  return await withSpan('graph.successfulPluginSnapshot', {}, () => owner.transaction('snapshot', async tx => await completedSnapshotsIn(tx, runId, scopes.map(scope => ({ scope })))));
}

type PluginSnapshotVertex = {
  readonly key: import('../plugin/protocol.js').PluginKeyValues;
  readonly keyEdges?: Readonly<Record<string, import('../plugin/protocol.js').PluginEntityRef>>;
  readonly values: Readonly<Record<string, unknown>>;
};
type PluginSnapshotVertexWithAssertions = PluginSnapshotVertex & {
  readonly assertionUids: Readonly<Record<string, string>>;
};

/** Read the captured unit's publication, or the standing facts at its boundary if requested. */
export function pluginSnapshotVertices(owner: DatabaseOwner, snapshot: PluginSnapshot, kind: string, keysOnly?: boolean): Promise<readonly PluginSnapshotVertex[]>;
export function pluginSnapshotVertices(owner: DatabaseOwner, snapshot: PluginSnapshot, kind: string, keysOnly: boolean, options: { readonly includeAssertionUids: true; readonly contract?: GraphContract }): Promise<readonly PluginSnapshotVertexWithAssertions[]>;
export async function pluginSnapshotVertices(owner: DatabaseOwner, snapshot: PluginSnapshot, kind: string, keysOnly = false, options?: { readonly includeAssertionUids: true; readonly contract?: GraphContract }): Promise<readonly PluginSnapshotVertex[]> {
  return await withSpan('graph.pluginSnapshotVertices', {}, () => owner.transaction('snapshot', async tx => {
    let contract = options?.contract;
    if (contract === undefined) {
      const { readPublishedManifest } = await import('./manifest-publication.js');
      const { graphContractOf } = await import('../fill/stages/plugin-contract.js');
      const manifest = await readPublishedManifest(tx);
      if (manifest === undefined) throw new Error(import.meta.path + ':160: snapshot requires the published contract');
      contract = graphContractOf(manifest);
    }
    const declaration = contract.vertex.find(vertex => vertex.name === kind);
    if (declaration === undefined) throw new Error(`${import.meta.path}:163: snapshot kind ${kind} is undeclared`);
    // One recursive walk of the sealed children from the snapshot's unit, never a read of every unit. An edge
    // counts as the snapshot's own did: standing at `snapshot.validAt`, recorded by `snapshot.recordedAt`, and
    // not retracted as of it. A child sealed after the snapshot is not in it, and a withdrawal after it is ignored.
    const units = snapshot.standing === true ? undefined : await (async () => {
      const standing = activeExistenceSql('edge', 'e', ['system.unit-parent'], { validAt: snapshot.validAt, recordedAt: snapshot.recordedAt, contexts: [1] });
      const root = (await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [snapshot.unitUid])).rows[0];
      return new Set<string>(root === undefined ? [] : (await tx.query<{ uid: string }>(`WITH RECURSIVE tree(id) AS (
        SELECT $1::bigint
        UNION
        SELECT e.from_node FROM tree parent JOIN edge e ON e.to_node=parent.id
          JOIN entity k ON k.id=e.entity_id AND k.name='system.unit-parent'
          JOIN node child ON child.id=e.from_node
          JOIN entity ck ON ck.id=child.entity_id AND ck.name='system.unit'
        WHERE ${standing}
      ) SELECT n.uid::text AS uid FROM tree JOIN node n ON n.id=tree.id`, [root.id])).rows.map(row => row.uid));
    })();
    const fields = keysOnly ? ['$exists'] : ['$exists', ...declaration.fields.filter(field => !declaration.key.includes(field.name)).map(field => field.name)];
    const assertions = await loadAssertions(tx, 'vertex', kind, fields, undefined, { validAt: snapshot.validAt, recordedAt: snapshot.recordedAt, contexts: [1], ...(units === undefined ? {} : { unitUids: [...units] }), currentValues: true });
    const ids = new Set<string>();
    const valuesByNode = new Map<string, StoredAssertion[]>();
    for (const assertion of assertions) {
      if (assertion.selected !== true || assertion.subject.type !== 'vertex') continue;
      const uid = assertion.subject.uid;
      if (assertion.property === '$exists') {
        if (assertion.value === true) ids.add(uid);
        continue;
      }
      const values = valuesByNode.get(uid);
      if (values === undefined) valuesByNode.set(uid, [assertion]);
      else values.push(assertion);
    }
    const nodes = await tx.query<{ id: number; uid: string; key: import('../plugin/protocol.js').PluginKeyValues }>('SELECT id,uid::text,key FROM node WHERE uid=ANY($1::uuid[]) ORDER BY uid', [[...ids]]);
    const references = (declaration.keyEdges?.length ?? 0) === 0 ? undefined
      : await referencesOf(tx, contract, kind, nodes.rows.map(node => Number(node.id)), snapshot);
    return nodes.rows.map(node => {
      const ref = references === undefined ? undefined : sdkReference(references.get(Number(node.id))!);
      const selected = valuesByNode.get(node.uid) ?? [];
      return {
        key: node.key,
        ...(ref?.keyEdges === undefined ? {} : { keyEdges: ref.keyEdges }),
        values: Object.fromEntries(selected.map(row => [row.property, row.value])),
        ...(options?.includeAssertionUids === true ? { assertionUids: Object.fromEntries(selected.map(row => [row.property, row.id])) } : {}),
      };
    });
  }));
}

export async function pluginPartitionOutcome(owner: DatabaseOwner, refs: readonly PartitionReference[]): Promise<{ complete: boolean; produced: number; unchanged: boolean; end: ProducerEnd; problems: number }> {
  return await withSpan('graph.pluginPartitionOutcome', {}, () => owner.transaction('snapshot', async tx => {
    const refsByRun = new Map<string, CompletedUnitRequest[]>();
    for (const ref of refs) {
      const requests = refsByRun.get(ref.runId) ?? [];
      requests.push({ unitName: ref.unitId, generation: ref.generation });
      refsByRun.set(ref.runId, requests);
    }
    // One snapshot of every run the references name, each read once for every unit of it the join asks for.
    const answered = new Map(await Promise.all([...refsByRun].map(async ([runId, requests]) => [runId, await completedSnapshotsIn(tx, runId, requests)] as const)));
    const snapshots = refs.map(ref => answered.get(ref.runId)!.get(completedUnitName({ unitName: ref.unitId, generation: ref.generation }))!);
    const instant = snapshots[0];
    if (instant === undefined) return { complete: true, produced: 0, unchanged: false, end: 'complete', problems: 0 };
    const standing = activeExistenceSql('edge', 'e', ['system.unit-parent'], { validAt: instant.validAt, recordedAt: instant.recordedAt, contexts: [1] });
    const rows = await tx.query<{ produced: string }>(`WITH RECURSIVE generations(id) AS (
      SELECT id FROM node WHERE uid=ANY($1::uuid[])
      UNION
      SELECT e.from_node FROM generations parent JOIN edge e ON e.to_node=parent.id
      JOIN entity kind ON kind.id=e.entity_id AND kind.name='system.unit-parent'
      WHERE ${standing}
    ) SELECT count(*)::text AS produced FROM (
      SELECT 'vertex' AS sort,subject.to_node AS id FROM assertion a JOIN edge lineage ON lineage.from_node=a.assertion_id JOIN entity k ON k.id=lineage.entity_id JOIN generations unit ON unit.id=lineage.to_node JOIN assertion_vertex_subject attachment ON attachment.assertion_id=a.assertion_id JOIN edge subject ON subject.id=attachment.subject_edge_id JOIN node target ON target.id=subject.to_node JOIN entity target_kind ON target_kind.id=target.entity_id WHERE k.name='system.assertion-unit' AND a.property='$exists' AND a.operation='assert' AND target_kind.name NOT LIKE 'system.%'
      UNION SELECT 'edge',attachment.edge_id FROM assertion a JOIN edge lineage ON lineage.from_node=a.assertion_id JOIN entity k ON k.id=lineage.entity_id JOIN generations unit ON unit.id=lineage.to_node JOIN assertion_edge_subject attachment ON attachment.assertion_id=a.assertion_id JOIN edge target ON target.id=attachment.edge_id JOIN entity target_kind ON target_kind.id=target.entity_id WHERE k.name='system.assertion-unit' AND a.property='$exists' AND a.operation='assert' AND target_kind.name NOT LIKE 'system.%'
    ) subjects`, [snapshots.map(snapshot => snapshot.unitUid)]);
    // A join answers for its parts (ALX-2106): a part whose turn ended partially or did not succeed makes the joined
    // completion partial, and the places its parts could not read are counted beside it. The joined parent still
    // published its facts, so the run goes on; a finalizer and a deferred replay read the decorations and refuse it.
    const end: ProducerEnd = snapshots.every(snapshot => snapshot.outcome !== undefined && producerSucceeded(snapshot.outcome) && snapshot.end !== 'partial') ? 'complete' : 'partial';
    const problems = snapshots.reduce((sum, snapshot) => sum + (snapshot.problems ?? 0), 0);
    return { complete: true, produced: Number(rows.rows[0]!.produced), unchanged: snapshots.some(snapshot => snapshot.outcome === 'unchanged'), end, problems };
  }));
}

type GraphValueLookup = {
  readonly key: import('../plugin/protocol.js').PluginKeyValues;
  readonly keyEdges?: Readonly<Record<string, import('./contract.js').EntityRefDraft>>;
};

export type GraphValueAnswer = { readonly ok: true; readonly value: unknown; readonly assertionUid?: string } | { readonly ok: false; readonly message: string };

/** Read the current assertions and key-edge candidates for a batch of lookups of one declared field. */
export async function pluginGraphValues(owner: DatabaseOwner, contract: GraphContract, kind: string, field: string, lookups: readonly GraphValueLookup[], includeAssertion = false): Promise<readonly GraphValueAnswer[]> {
  const vertex = contract.vertex.find(v => v.name === kind);
  if (vertex === undefined || !vertex.fields.some(f => f.name === field)) throw new Error(`${import.meta.path}:366: undeclared catalogue field ${kind}.${field}`);
  const roles = (vertex.keyEdges ?? []).map(role => role.role);
  const allowed = (lookup: GraphValueLookup): boolean => {
    const held = Object.keys(lookup.keyEdges ?? {});
    return held.length === roles.length && held.every(role => roles.includes(role));
  };
  const sameKey = (actual: Readonly<Record<string, unknown>>, wanted: Readonly<Record<string, unknown>>): boolean =>
    Object.keys(wanted).every(k => wanted[k] === actual[k]);
  const sameRef = (actual: import('./contract.js').EntityRefDraft, wanted: import('./contract.js').EntityRefDraft): boolean =>
    actual.kind === wanted.kind && (wanted.uid === undefined || actual.uid === wanted.uid)
    && sameKey(actual.key, wanted.key) && Object.entries(wanted.keyEdges ?? {}).every(([role, parent]) => {
      const actualParent = actual.keyEdges?.[role];
      return actualParent !== undefined && sameRef(actualParent, parent);
    });
  return await withSpan('graph.pluginValue', {}, async () => await owner.transaction('snapshot', async tx => {
    const fromKey = vertex.key.includes(field);
    const [rows] = await readKindsAssertions(tx, [{
      sort: 'vertex', kind, fields: fromKey ? [] : [field], subjectKeys: lookups.filter(allowed).map(lookup => lookup.key),
    }], { contract, currentValues: true });
    const refs = roles.length === 0 ? undefined : await referencesOf(tx, contract, kind, rows!.map(row => row.id), {}, { scoped: true });
    return lookups.map(lookup => {
      if (!allowed(lookup)) return { ok: false, message: `${import.meta.path}:388: lookup of ${kind} requires every declared key edge` };
      const matches = rows!.filter(row => sameKey(row.key, lookup.key) && Object.entries(lookup.keyEdges ?? {}).every(([role, wanted]) => {
        const parent = refs?.get(row.id)?.keyEdges?.[role];
        return parent !== undefined && sameRef(parent, wanted);
      }));
      if (matches.length > 1) return { ok: false, message: `${import.meta.path}:393: ambiguous key lookup for ${kind}` };
      const match = matches[0];
      const value = (fromKey ? match?.key[field] : match?.values[field]) ?? null;
      if (!includeAssertion || value === null || fromKey) return { ok: true, value };
      const assertion = match?.selectedAssertions
        .filter(row => row.property === field && row.value === value)
        .reduce<StoredAssertion | undefined>((first, row) => first === undefined || row.recordedSequence < first.recordedSequence ? row : first, undefined);
      return { ok: true, value, ...(assertion === undefined ? {} : { assertionUid: assertion.id }) };
    });
  }));
}

/** Generic declared field transport. Conflicting opinions remain explicit rather than using arrival order. */
export async function pluginGraphValue(owner: DatabaseOwner, contract: GraphContract, kind: string, key: import('../plugin/protocol.js').PluginKeyValues, field: string, keyEdges?: Readonly<Record<string, import('./contract.js').EntityRefDraft>>): Promise<unknown> {
  const [answer] = await pluginGraphValues(owner, contract, kind, field, [{ key, ...(keyEdges === undefined ? {} : { keyEdges }) }]);
  if (!answer!.ok) throw new Error(answer!.message);
  return answer!.value;
}
