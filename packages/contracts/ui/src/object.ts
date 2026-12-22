import type { OperationDescriptor } from "@madarch/contract-operations";
import type { BlockRef, FieldRule, JsonValue, ObjectLayout, ObjectRef } from "@madarch/contract-object";
export type UiLayout = ObjectLayout;
export type UiTarget = Readonly<{ kind: "page"; pageId: string } | { kind: "object"; ref: ObjectRef }>;
export type UiObjectSchema = Readonly<{
  entityType: string;
  kind: string;
  titleField: string;
  fieldRules: Readonly<Record<string, FieldRule>>;
  bodyFields: readonly Readonly<{ field: string; format: string }>[];
  acceptsBlocks: boolean;
  selfEmbed?: true;
  layout?: UiLayout;
}>;
export type UiRelation = Readonly<{ direction: "in" | "out"; key: string; target: ObjectRef; label: string }>;
export type UiBodyItem = Readonly<
  { kind: "value"; id: string; format: string; value: JsonValue } | { kind: "embed"; id: string; ref: BlockRef }
>;
export type UiObjectModel = Readonly<{
  ref: ObjectRef;
  owner: string;
  revision: number;
  schema: UiObjectSchema;
  title: string;
  properties: Readonly<Record<string, JsonValue>>;
  body: readonly UiBodyItem[];
  relations: readonly UiRelation[];
}>;
export type UiIntent = Readonly<{ kind: "open-object"; ref: ObjectRef }>;
export type UiDataRendererProps<T> = Readonly<{ value: T; onIntent: (intent: UiIntent) => void }>;

type Binding = Readonly<{
  owner: string;
  schema: string;
  detail: NonNullable<NonNullable<OperationDescriptor["collection"]>["detail"]>;
}>;
function objectBinding(op: OperationDescriptor, kind: string): Binding | undefined {
  const { detail, schemaOperation } = op.collection ?? {};
  if (op.entityKind !== kind || !detail || !schemaOperation) return undefined;
  return { owner: op.owner, schema: schemaOperation, detail };
}
export function resolveObjectBinding(operations: readonly OperationDescriptor[], kind: string): Binding | undefined {
  const byName = new Map(operations.map((op) => [op.name, op]));
  if (byName.size !== operations.length) return undefined;
  const lists = operations.filter((op) => op.entityKind === kind && op.collection);
  const first = lists[0] && objectBinding(lists[0], kind);
  if (
    !first ||
    !lists.every((op) => {
      const binding = objectBinding(op, kind);
      return binding && sameBinding(first, binding);
    })
  )
    return undefined;
  const owned = (name: string) => matchesOwnerKind(byName.get(name), first.owner, kind);
  return owned(first.schema) && owned(first.detail.operation) ? first : undefined;
}
function matchesOwnerKind(op: OperationDescriptor | undefined, owner: string, kind: string): boolean {
  return op?.owner === owner && (op.entityKind === undefined || op.entityKind === kind);
}
function sameBinding(a: Binding, b: Binding): boolean {
  return (
    a.owner === b.owner &&
    a.schema === b.schema &&
    Object.keys(a.detail).length === Object.keys(b.detail).length &&
    Object.entries(a.detail).every(
      ([key, value]) => Object.hasOwn(b.detail, key) && Reflect.get(b.detail, key) === value,
    )
  );
}
export function resolveObjectRole(
  operations: readonly OperationDescriptor[],
  role: NonNullable<OperationDescriptor["objectRole"]>,
  kind?: string,
): OperationDescriptor | undefined {
  const matches = operations.filter((op) => op.objectRole === role && (role !== "rows" || op.entityKind === kind));
  return matches.length === 1 ? matches[0] : undefined;
}
