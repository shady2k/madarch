import type { Edge, Snapshot } from "./graph.ts";
import type { KeyEdge } from "./schema.ts";
async function digest(value: readonly unknown[]): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const entityId = async (prefix: string, key: readonly unknown[]) => `${prefix}-${await digest(key)}`;
export const keyId = (
  s: { readonly prefix: string; readonly key: readonly string[]; readonly legacyKey?: readonly string[] },
  vals: readonly unknown[],
  owner?: string,
) => entityId(s.prefix, s.legacyKey ? [{ key: s.key, values: vals, owner: owner ?? null }] : [...vals, owner ?? null]);
export const edgeId = async (rel: string, fromId: string, toId: string) => `rel-${await digest([rel, fromId, toId])}`;
export const requiredEdgeId = async (rel: string, fromId: string, slot: number) =>
  `rel-${await digest([rel, fromId, slot])}`;
export function keyOwner(snapshot: Snapshot, rule: KeyEdge, input: string | undefined): string | undefined {
  if (input === undefined && rule.optional) return undefined;
  if (input === undefined || snapshot.nodes.get(input)?.entityType !== rule.target)
    throw new Error(`Expected a ${rule.target} owner for ${rule.relationType}`);
  return input;
}
export async function keyRelation(
  rule: KeyEdge,
  id: string,
  owner: string,
  meta: { readonly updatedBy: string; readonly updatedAt: string },
): Promise<Edge> {
  const [fromId, toId] = rule.side === "from" ? [id, owner] : [owner, id];
  return {
    ...meta,
    id: await edgeId(rule.relationType, fromId, toId),
    relationType: rule.relationType,
    fromId,
    toId,
    active: true,
    version: 1,
    createdAt: meta.updatedAt,
  };
}
