/** The shape a connection answers, the plain lists a root answers, and the address of an entity a row names. */
import { entityAddress } from '../address.js';

/**
 * The rows of one answer: a connection's `edges[].node`, or the plain list a root answered (an aggregate's groups, a
 * co-change's rows). A plain row is the row itself, so a section names its paths the same way either way.
 */
export function edgesOf(connection: unknown): Record<string, unknown>[] {
  if (Array.isArray(connection)) return connection.map((one) => (typeof one === 'object' && one !== null ? (one as Record<string, unknown>) : {}));
  if (typeof connection !== 'object' || connection === null) return [];
  const edges = (connection as Record<string, unknown>)['edges'];
  if (!Array.isArray(edges)) return [];
  return edges.map((edge) => (typeof edge === 'object' && edge !== null ? (edge as Record<string, unknown>) : {}));
}

/** The whole count a connection states beside its page, or the length of a plain list. */
export function totalOf(connection: unknown): number {
  if (Array.isArray(connection)) return connection.length;
  if (typeof connection !== 'object' || connection === null) return 0;
  const total = (connection as Record<string, unknown>)['totalCount'];
  return typeof total === 'number' ? total : 0;
}

/** Whether a connection has a page after this one, and the cursor that asks for it. */
export function nextOf(connection: unknown): { hasNext: boolean; cursor?: string } {
  if (typeof connection !== 'object' || connection === null || Array.isArray(connection)) return { hasNext: false };
  const page = (connection as Record<string, unknown>)['pageInfo'];
  if (typeof page !== 'object' || page === null) return { hasNext: false };
  const info = page as Record<string, unknown>;
  const cursor = typeof info['endCursor'] === 'string' ? info['endCursor'] : undefined;
  return { hasNext: info['hasNextPage'] === true, ...(cursor === undefined ? {} : { cursor }) };
}

/** Qualify a name with its nearest declared container when the graph states one. */
export function qualifiedLabel(entity: Record<string, unknown>): string {
  const label = typeof entity['label'] === 'string' ? entity['label'] : '';
  const trail = entity['trail'];
  const parent = Array.isArray(trail) ? trail.at(-1) : undefined;
  const prefix = typeof parent === 'object' && parent !== null ? (parent as Record<string, unknown>)['label'] : undefined;
  return typeof prefix === 'string' && prefix !== '' && label !== '' ? `${prefix}.${label}` : label;
}

/** The address of one entity: its kind and its id, as the graph answered them. */
export function entityHref(entity: Record<string, unknown>): string | undefined {
  const kind = entity['kind'];
  const id = entity['id'];
  if (typeof kind !== 'string' || typeof id !== 'string') return undefined;
  return entityAddress(kind, id);
}

/** A projected row can be an entity, an edge wrapper, or a value with its own key. */
export function rowKey(row: Record<string, unknown>): string {
  const node = (row['node'] ?? row) as Record<string, unknown>;
  const id = node['uid'] ?? node['id'] ?? node['key'];
  return id == null ? JSON.stringify(row) : JSON.stringify([node['kind'], id]);
}

/** Repeated projections of one identity need distinct keys within their own sibling list. */
export function rowKeys<T>(rows: readonly T[], keyOf: (row: T) => string): string[] {
  const counts = new Map<string, number>();
  return rows.map(row => {
    const key = keyOf(row);
    const count = counts.get(key) ?? 0;
    counts.set(key, count + 1);
    return JSON.stringify([key, count]);
  });
}
