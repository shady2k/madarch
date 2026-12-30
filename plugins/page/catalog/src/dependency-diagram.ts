import { record } from "@madarch/contract-ui";
import type { CatalogRelation } from "./presentation.ts";

export interface CatalogDependencyEndpoint {
  readonly id: string;
  readonly label: string;
  readonly direction?: "forward" | "inverse";
  readonly from: readonly string[];
  readonly to: readonly string[];
}

const kindName = (raw: string) => raw.split(".").pop() || raw;
const listOf = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map(kindName) : [];

export function parseEndpoints(
  schema: Record<string, unknown>,
  relations: readonly Pick<CatalogRelation, "id" | "label" | "direction">[],
): readonly CatalogDependencyEndpoint[] {
  const raw = record(record(schema.relations)?.endpoints) ?? {};
  const byId = new Map<string, (typeof relations)[number]>();
  for (const rel of relations) {
    const existing = byId.get(rel.id);
    if (!existing || (existing.direction === "inverse" && rel.direction === "forward")) {
      byId.set(rel.id, rel);
    }
  }
  return Object.entries(raw).flatMap(([id, pair]) => {
    if (!Array.isArray(pair)) return [];
    const [from, to] = [listOf(pair[0]), listOf(pair[1])];
    const rel = byId.get(id);
    return from.length && to.length
      ? [{ id, label: rel?.label ?? id, direction: rel?.direction ?? "forward", from, to }]
      : [];
  });
}
