import type { OperationDescriptor } from "@madarch/contract-operations";
import type {
  BlockRef,
  FieldRule,
  JsonValue,
  ObjectBodyField,
  ObjectLayout,
  ObjectRef,
  ObjectPresentation,
} from "@madarch/contract-object";

export type UiLayout = ObjectLayout;

export interface UiObjectSchema {
  readonly entityType: string;
  readonly kind: string;
  readonly titleField: string;
  readonly keyFields?: readonly string[];
  readonly fieldRules: Readonly<Record<string, FieldRule>>;
  readonly bodyFields: readonly ObjectBodyField[];
  readonly acceptsBlocks: boolean;
  readonly relationSections?: ObjectPresentation["relationSections"];
  readonly selfEmbed?: true;
  readonly navigationSourceField?: string;
  readonly layout?: UiLayout;
  readonly grounding?: {
    readonly blocks: readonly {
      readonly field: string;
      readonly kind: "field" | "step-list" | "text-list";
      readonly required?: true;
    }[];
  };
}

export interface UiRelation {
  readonly direction: "in" | "out";
  readonly key: string;
  readonly target: ObjectRef;
  readonly label: string;
  readonly note?: string;
}

export type UiBodyItem =
  | {
      readonly kind: "value";
      readonly id: string;
      readonly format: string;
      readonly value: JsonValue;
      readonly language?: string;
      readonly sequenceParticipants?: JsonValue;
    }
  | { readonly kind: "embed"; readonly id: string; readonly ref: BlockRef; readonly navigationOperation?: string };

export interface UiObjectModel {
  readonly ref: ObjectRef;
  readonly owner: string;
  readonly revision: number;
  readonly schema: UiObjectSchema;
  readonly title: string;
  readonly properties: Readonly<Record<string, JsonValue>>;
  readonly body: readonly UiBodyItem[];
  readonly relations: readonly UiRelation[];
  readonly fragmentStatements?: readonly unknown[];
  readonly evidence?: JsonValue;
}

export interface UiObjectBinding {
  readonly owner: string;
  readonly entityKind: string;
  readonly entityType?: string | undefined;
  readonly listOperation: string;
  readonly schemaOperation: string;
  readonly detail: NonNullable<NonNullable<OperationDescriptor["collection"]>["detail"]>;
  readonly collection: NonNullable<OperationDescriptor["collection"]>;
  readonly canUpdate: boolean;
}

const schemaOpName = (op: OperationDescriptor): string =>
  op.collection?.schemaOperation ?? `${op.name.replace(/\.list$/, "")}.schema`;

function detailSignature(detail: NonNullable<NonNullable<OperationDescriptor["collection"]>["detail"]>): string {
  return JSON.stringify([
    detail.operation,
    detail.inputField,
    detail.idField,
    detail.entityField ?? "",
    detail.titleField ?? "",
    detail.outgoingField ?? "",
    detail.incomingField ?? "",
  ]);
}

function consistentCandidates(candidates: readonly OperationDescriptor[]): boolean {
  const first = candidates[0];
  if (!first?.collection?.detail) return false;
  const [owner, schemaOp, sig] = [first.owner, schemaOpName(first), detailSignature(first.collection.detail)];
  return candidates.every(
    (c) =>
      c.owner === owner &&
      c.collection?.detail !== undefined &&
      schemaOpName(c) === schemaOp &&
      detailSignature(c.collection.detail) === sig,
  );
}

function hasOwnedOp(operations: readonly OperationDescriptor[], name: string, owner: string): boolean {
  return operations.some((op) => op.name === name && op.owner === owner);
}

function hasSchemaAndDetail(
  operations: readonly OperationDescriptor[],
  schemaOp: string,
  detailOp: string,
  owner: string,
): boolean {
  return hasOwnedOp(operations, schemaOp, owner) && hasOwnedOp(operations, detailOp, owner);
}

function registeredType(
  operations: readonly OperationDescriptor[],
  collection: OperationDescriptor,
  schemaOperation: string,
): string | undefined {
  return (
    collection.entityType ??
    operations.find(({ name, owner }) => name === schemaOperation && owner === collection.owner)?.entityType
  );
}

function canReadBinding(
  operations: readonly OperationDescriptor[],
  entityType: string | undefined,
  schema: string,
  detail: string,
  owner: string,
): boolean {
  return entityType !== undefined || hasSchemaAndDetail(operations, schema, detail, owner);
}

export function supportsCollectionAction(
  operations: readonly OperationDescriptor[],
  listOperation: string,
  owner: string,
  actions: NonNullable<OperationDescriptor["collection"]>["actions"],
  action: NonNullable<NonNullable<OperationDescriptor["collection"]>["actions"]>[number],
): boolean {
  if (actions) return actions.includes(action) && operations.some((op) => op.name === "graph.write");
  return hasOwnedOp(operations, `${listOperation.replace(/\.list$/, "")}.${action}`, owner);
}

export function resolveObjectBinding(
  operations: readonly OperationDescriptor[],
  entityKind: string,
): UiObjectBinding | undefined {
  const candidates = operations.filter((op) => op.entityKind === entityKind && op.collection?.detail !== undefined);
  const primary = candidates[0];
  const detail = primary?.collection?.detail;
  if (!primary?.collection || !detail || !consistentCandidates(candidates)) return undefined;
  const schemaOperation = schemaOpName(primary);
  const entityType = registeredType(operations, primary, schemaOperation);
  if (!canReadBinding(operations, entityType, schemaOperation, detail.operation, primary.owner)) return undefined;
  const canUpdate = supportsCollectionAction(
    operations,
    primary.name,
    primary.owner,
    primary.collection.actions,
    "update",
  );
  return {
    owner: primary.owner,
    entityKind,
    entityType,
    listOperation: primary.name,
    schemaOperation,
    detail,
    collection: primary.collection,
    canUpdate,
  };
}
