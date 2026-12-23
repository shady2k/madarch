import { extractRelationMeta } from "@madarch/contract-object";
import {
  resolveObjectBinding,
  type UiComponentContext,
  type UiObjectBinding,
  type UiRelation,
} from "@madarch/contract-ui";

function collectDirection(
  rawList: unknown,
  direction: "in" | "out",
  kindByType: ReadonlyMap<string, string>,
  operations: UiComponentContext["operations"],
): UiRelation[] {
  if (!Array.isArray(rawList)) return [];
  const out: UiRelation[] = [];
  for (const item of rawList) {
    const meta = extractRelationMeta(item, direction, kindByType);
    if (!meta || !resolveObjectBinding(operations, meta.entityKind)) continue;
    out.push({ direction, key: meta.key, target: { entityKind: meta.entityKind, id: meta.id }, label: meta.label });
  }
  return out;
}

export function parseRelations(
  response: Readonly<Record<string, unknown>>,
  detail: UiObjectBinding["detail"],
  operations: UiComponentContext["operations"],
): readonly UiRelation[] {
  const kindByType = new Map<string, string>();
  for (const op of operations) {
    if (op.entityKind && op.owner) kindByType.set(op.owner, op.entityKind);
  }
  const outgoing = detail.outgoingField
    ? collectDirection(response[detail.outgoingField], "out", kindByType, operations)
    : [];
  const incoming = detail.incomingField
    ? collectDirection(response[detail.incomingField], "in", kindByType, operations)
    : [];
  return [...outgoing, ...incoming];
}
