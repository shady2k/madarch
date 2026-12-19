import type { Edge, Snapshot } from "./graph.ts";
import type { KeyEdge } from "./schema.ts";

async function digest(value: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function entityId(prefix: string, key: readonly unknown[]): Promise<string> {
  return `${prefix}-${await digest(key)}`;
}

export function keyOwner(snapshot: Snapshot, rule: KeyEdge, input: string | undefined): string | undefined {
  if (input === undefined && rule.optional) return undefined;
  if (input === undefined || snapshot.nodes.get(input)?.entityType !== rule.target) {
    throw new Error(`Expected a ${rule.target} owner for ${rule.relationType}`);
  }
  return input;
}

export async function edgeId(relationType: string, fromId: string, toId: string): Promise<string> {
  return `rel-${await digest([relationType, fromId, toId])}`;
}

export async function keyRelation(
  rule: KeyEdge,
  id: string,
  owner: string,
  metadata: { readonly updatedBy: string; readonly updatedAt: string },
): Promise<Edge> {
  const [fromId, toId] = rule.side === "from" ? [id, owner] : [owner, id];
  return {
    updatedBy: metadata.updatedBy,
    updatedAt: metadata.updatedAt,
    id: await edgeId(rule.relationType, fromId, toId),
    relationType: rule.relationType,
    fromId,
    toId,
    active: true,
    version: 1,
    createdAt: metadata.updatedAt,
  };
}
