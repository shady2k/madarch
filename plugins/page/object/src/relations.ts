import { extractRelationMeta } from "@madarch/contract-object";
import {
  resolveObjectBinding,
  type JsonObject,
  type JsonValue,
  type UiComponentContext,
  type UiObjectBinding,
  type UiRelation,
} from "@madarch/contract-ui";

function collectDirection(
  rawList: JsonValue | undefined,
  direction: "in" | "out",
  kindByType: ReadonlyMap<string, string>,
  kindById: (id: string) => string | undefined,
  accessibleKinds: ReadonlySet<string>,
): UiRelation[] {
  if (!Array.isArray(rawList)) return [];
  const out: UiRelation[] = [];
  for (const item of rawList) {
    const meta = extractRelationMeta(item, direction, kindByType, kindById);
    if (!meta || !accessibleKinds.has(meta.entityKind)) continue;
    out.push({
      direction,
      key: meta.key,
      target: { entityKind: meta.entityKind, id: meta.id },
      label: meta.label,
      ...(meta.note ? { note: meta.note } : {}),
    });
  }
  return out;
}

function relationKinds(operations: UiComponentContext["operations"]) {
  const kindByType = new Map<string, string>();
  const byPrefix = new Map<string, Set<string>>();
  for (const op of operations) {
    if (!op.entityKind || !op.collection?.detail) continue;
    kindByType.set(op.owner, op.entityKind);
    for (const prefix of [op.collection.idPrefix, `${op.owner}-`]) {
      if (!prefix) continue;
      const kinds = byPrefix.get(prefix) ?? new Set<string>();
      kinds.add(op.entityKind);
      byPrefix.set(prefix, kinds);
    }
  }
  const prefixes = [...byPrefix].sort(([a], [b]) => b.length - a.length);
  const accessibleKinds = new Set([...kindByType.values()].filter((kind) => resolveObjectBinding(operations, kind)));
  const kindById = (id: string) => {
    const hit = prefixes.find(([prefix]) => id.startsWith(prefix))?.[1];
    return hit?.size === 1 ? [...hit][0] : undefined;
  };
  return { kindByType, kindById, accessibleKinds };
}

export function readableRelationTarget(operations: UiComponentContext["operations"], id: string) {
  const { kindById, accessibleKinds } = relationKinds(operations);
  const entityKind = kindById(id);
  return entityKind && accessibleKinds.has(entityKind) ? { entityKind, id } : undefined;
}

export function parseRelations(
  response: JsonObject,
  detail: UiObjectBinding["detail"],
  operations: UiComponentContext["operations"],
): readonly UiRelation[] {
  const { kindByType, kindById, accessibleKinds } = relationKinds(operations);
  const outgoing = detail.outgoingField
    ? collectDirection(response[detail.outgoingField], "out", kindByType, kindById, accessibleKinds)
    : [];
  const incoming = detail.incomingField
    ? collectDirection(response[detail.incomingField], "in", kindByType, kindById, accessibleKinds)
    : [];
  return [...outgoing, ...incoming];
}
