import { PublicOperationError } from "@madarch/contract-operations";
import type { Edge, Snapshot } from "./graph.ts";
import type { KeyEdge } from "./schema.ts";
type LegacyKey = { readonly key: readonly string[]; readonly values: readonly string[]; readonly owner: string | null };
type EntityKey = readonly (string | null | LegacyKey)[];
async function digest(value: EntityKey | readonly [string, string, number]): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const entityId = async (prefix: string, key: EntityKey) => `${prefix}-${await digest(key)}`;
export const keyId = (
  s: {
    readonly prefix: string;
    readonly key: readonly string[];
    readonly legacyKey?: readonly string[];
    readonly unscopedKey?: true;
  },
  vals: readonly string[],
  owner?: string,
) =>
  entityId(
    s.prefix,
    s.legacyKey
      ? [{ key: s.key, values: vals, owner: owner ?? null }]
      : [...vals, s.unscopedKey ? null : (owner ?? null)],
  );
export const edgeId = async (rel: string, fromId: string, toId: string) => `rel-${await digest([rel, fromId, toId])}`;
export const requiredEdgeId = async (rel: string, fromId: string, slot: number) =>
  `rel-${await digest([rel, fromId, slot])}`;
export function keyOwner(snapshot: Snapshot, rule: KeyEdge, input: string | undefined): string | undefined {
  if (input === undefined && rule.optional) return undefined;
  if (input === undefined || snapshot.nodes.get(input)?.entityType !== rule.target)
    throw new PublicOperationError("validation", undefined, [
      {
        code: "invalid_owner",
        path: "/ownerId",
        message: `Expected a visible ${rule.target} owner for ${rule.relationType}.`,
        fix: `Select an existing ${rule.target} accessible to this caller.`,
        expected: rule.target,
      },
    ]);
  return input;
}
type Meta = { readonly updatedBy: string; readonly updatedAt: string };
const keyEndpoints = (rule: KeyEdge, id: string, owner: string) =>
  rule.side === "from" ? ([id, owner] as const) : ([owner, id] as const);
export function keyRelationAtId(rule: KeyEdge, id: string, owner: string, edge: string, meta: Meta): Edge {
  const [fromId, toId] = keyEndpoints(rule, id, owner);
  return {
    ...meta,
    id: edge,
    relationType: rule.relationType,
    fromId,
    toId,
    active: true,
    version: 1,
    createdAt: meta.updatedAt,
  };
}
export async function keyRelation(rule: KeyEdge, id: string, owner: string, meta: Meta): Promise<Edge> {
  return keyRelationAtId(rule, id, owner, await edgeId(rule.relationType, ...keyEndpoints(rule, id, owner)), meta);
}
