/** Stored membership bounds candidates. The temporal merge selectors still decide the effective identity. */
export function mergePeersSql(seeds: string): string {
  return `WITH RECURSIVE peers(id) AS (
    ${seeds}
    UNION
    SELECT peer.to_node FROM peers near
    CROSS JOIN LATERAL (
      SELECT from_node,entity_id FROM edge
      WHERE to_node=near.id AND entity_id=(SELECT id FROM entity WHERE name='system.merge-member') OFFSET 0
    ) membership
    CROSS JOIN LATERAL (
      SELECT to_node FROM edge WHERE from_node=membership.from_node AND entity_id=membership.entity_id OFFSET 0
    ) peer
  ) SELECT id FROM peers`;
}

/** A split can allocate an assertion to a peer even if its stored subject is elsewhere. */
export function mergeAllocationAssertionsSql(seeds: string): string {
  return `SELECT allocation.to_node AS assertion_id FROM ${seeds} near
    CROSS JOIN LATERAL (
      SELECT from_node FROM edge
      WHERE to_node=near.id AND entity_id=(SELECT id FROM entity WHERE name='system.merge-allocation-member') OFFSET 0
    ) member
    CROSS JOIN LATERAL (
      SELECT to_node FROM edge
      WHERE from_node=member.from_node AND entity_id=(SELECT id FROM entity WHERE name='system.merge-allocation-assertion') OFFSET 0
    ) allocation`;
}

/** Probe the stored endpoint and its merge candidates via the same endpoint indexes for any edge kind predicate. */
export function mergedEdgeCandidatesForKindsSql(seeds: string, column: 'from_node' | 'to_node', kindPredicate: string, range = 'TRUE'): string {
  return `WITH endpoint_ids AS (${mergePeersSql(seeds)})
    SELECT e.* FROM endpoint_ids near CROSS JOIN LATERAL (
      SELECT * FROM edge e WHERE e.${column}=near.id AND ${kindPredicate} AND ${range} OFFSET 0
    ) e
    UNION
    SELECT e.* FROM (${mergeAllocationAssertionsSql('endpoint_ids')}) allocation
    CROSS JOIN LATERAL (SELECT edge_id FROM assertion_edge_subject WHERE assertion_id=allocation.assertion_id OFFSET 0) subject
    CROSS JOIN LATERAL (SELECT * FROM edge e WHERE e.id=subject.edge_id AND ${kindPredicate} AND ${range} OFFSET 0) e`;
}

/** Probe the stored endpoint and its merge candidates via the same endpoint indexes. */
export function mergedEdgeCandidatesSql(seeds: string, column: 'from_node' | 'to_node', kind: string, range = 'TRUE'): string {
  return mergedEdgeCandidatesForKindsSql(seeds, column, `e.entity_id=${kind}`, range);
}
