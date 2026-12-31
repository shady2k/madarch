import type { GraphStorage, Justification, NodeListPage, NodeListQuery } from "@madarch/contract-graph";
import type { StorageTransaction } from "@madarch/contract-storage";
import { buildNodePageSql, type GraphSqlParameter } from "./statements.ts";
export { buildNodePageSql };

type QueryRow = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];

export async function runNodePageQuery(
  queryFn: (sig: AbortSignal, sql: string, params: readonly GraphSqlParameter[]) => Promise<readonly QueryRow[]>,
  toJustification: (row: QueryRow) => Justification,
  graphId: string,
  q: NodeListQuery,
  at: number,
  sqlDateRegex: string,
  signal: AbortSignal,
): Promise<NodeListPage> {
  const { sql, params } = buildNodePageSql(graphId, q, new Date(at).toISOString(), sqlDateRegex);
  const rows = await queryFn(signal, sql, params);
  const first = rows[0];
  if (!first) return { items: [], total: 0 };
  const total = Number(first["total"] ?? 0);
  if (first["id"] === null || first["id"] === undefined) return { items: [], total };
  return { items: rows.map(toJustification), total };
}

export type { GraphStorage };
