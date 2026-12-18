/** Acyclic batch identity reference resolution over stored or active key edges. */
import type { SqlExecutor } from '../sql-driver.js';
import { withSpan } from '../obs/trace.js';
import { endpointKindNames, type EntityRefDraft, type GraphContract, type KeyValueDraft } from './contract.js';

export type KeyEdgeRow = { readonly from?: number; readonly to?: number };
export type KeyEdgeCandidate = KeyEdgeRow & { readonly kind: string; readonly id: number };

/** Collect key-edge closure kinds and physical candidate rows when scoped or stored resolution is requested. */
export async function collectKeyEdgeCandidates(
  tx: SqlExecutor,
  contract: GraphContract,
  roots: ReadonlyMap<string, Iterable<number>>,
  options: { readonly stored?: boolean; readonly scoped?: boolean },
): Promise<{
  readonly ids: number[];
  readonly names: string[];
  readonly candidates: Map<string, KeyEdgeCandidate[]>;
  readonly narrowed: boolean;
}> {
  const ids = [...new Set([...roots.values()].flatMap(group => [...group]))];
  const kinds = new Set<string>();
  const edgeKinds = new Set<string>();
  const visit = (name: string): void => {
    if (kinds.has(name)) return;
    kinds.add(name);
    for (const role of contract.vertex.find(vertex => vertex.name === name)?.keyEdges ?? []) {
      edgeKinds.add(role.edge);
      const edge = contract.edge.find(item => item.name === role.edge)!;
      for (const parent of endpointKindNames(role.direction === 'from' ? edge.to : edge.from, contract.vertex)) visit(parent);
    }
  };
  for (const kind of roots.keys()) visit(kind);
  const names = [...edgeKinds];
  const candidates = new Map<string, KeyEdgeCandidate[]>(names.map(name => [name, []]));
  const narrowed = (options.scoped === true || options.stored === true) && names.length > 0 && ids.length > 0;
  if (!narrowed) return { ids, names, candidates, narrowed };
  const scoped = await withSpan('graph.entityReferences.candidates', {}, async () => (await tx.query<KeyEdgeCandidate>(`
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
    (vertex.keyEdges ?? []).map(role => ({ child: vertex.name, edge: role.edge, direction: role.direction }))))])).rows);
  for (const row of scoped) candidates.get(row.kind)!.push(row);
  return { ids, names, candidates, narrowed };
}

/** Materialize typed references for roots from preselected key-edge maps. */
export async function buildReferenceMap(
  tx: SqlExecutor,
  contract: GraphContract,
  roots: ReadonlyMap<string, Iterable<number>>,
  ids: readonly number[],
  edges: ReadonlyMap<string, readonly KeyEdgeRow[]>,
): Promise<Map<string, Map<number, EntityRefDraft>>> {
  const nodeIds = [...new Set([...ids, ...[...edges.values()].flatMap(rows => rows.flatMap(row => [row.from!, row.to!]))])];
  if (nodeIds.length === 0) return new Map();
  const nodes = await withSpan('graph.entityReferences.nodes', {}, async () => (await tx.query<{
    id: number; uid: string; kind: string; key: Record<string, KeyValueDraft>;
  }>(`SELECT n.id,n.uid::text,n.key,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])`, [nodeIds])).rows);
  const byId = new Map(nodes.map(node => [Number(node.id), node]));
  const byEndpoint = new Map<string, KeyEdgeRow[]>();
  for (const [name, rows] of edges) for (const row of rows) for (const side of ['from', 'to'] as const) {
    const key = `${name}:${side}:${row[side]}`;
    const held = byEndpoint.get(key);
    if (held === undefined) byEndpoint.set(key, [row]); else held.push(row);
  }
  const build = (name: string, id: number, seen: ReadonlySet<number>): EntityRefDraft => {
    if (seen.has(id)) throw new Error(`${import.meta.path}:65: key-edge instance cycle at node ${id}`);
    const node = byId.get(id);
    if (node === undefined) throw new Error(`${import.meta.path}:67: missing reference endpoint ${id}`);
    const vertex = contract.vertex.find(item => item.name === name);
    if (vertex === undefined) throw new Error(`${import.meta.path}:69: undeclared endpoint kind ${name}`);
    const keyEdges: Record<string, EntityRefDraft> = {};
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
}

/** Resolve stored entity references (including retracted nodes and their stored key edges) without selection cycle imports. */
export async function storedReferencesByKind(
  tx: SqlExecutor,
  contract: GraphContract,
  roots: ReadonlyMap<string, Iterable<number>>,
): Promise<Map<string, Map<number, EntityRefDraft>>> {
  return await withSpan('graph.entityReferences.stored', {}, async () => {
    const { ids, names, candidates } = await collectKeyEdgeCandidates(tx, contract, roots, { stored: true });
    if (ids.length === 0) return new Map();
    const edges = new Map<string, readonly KeyEdgeRow[]>(names.map(name => [name, candidates.get(name)!]));
    return await buildReferenceMap(tx, contract, roots, ids, edges);
  });
}
