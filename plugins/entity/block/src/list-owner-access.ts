import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";

export type Data = Readonly<Record<string, unknown>>;
export interface OwnerInput {
  readonly entityKind: string;
  readonly id: string;
}

function parseOwnerRef(owner: object): OwnerInput {
  if (Object.keys(owner).some((k) => k !== "entityKind" && k !== "id")) {
    throw new Error("Invalid owner ref");
  }
  const entityKind = "entityKind" in owner ? owner.entityKind : undefined;
  const id = "id" in owner ? owner.id : undefined;
  if (typeof entityKind !== "string" || !entityKind.trim() || typeof id !== "string" || !id.trim()) {
    throw new Error("Invalid owner ref");
  }
  return { entityKind, id };
}

export function parseOwnerInput(raw: object | undefined): OwnerInput {
  if (!raw || Array.isArray(raw) || Object.keys(raw).some((k) => k !== "owner")) throw new Error("Expected { owner }");
  const owner = "owner" in raw ? raw.owner : undefined;
  if (!owner || typeof owner !== "object" || Array.isArray(owner)) throw new Error("Invalid owner ref");
  return parseOwnerRef(owner);
}

function findSchema(collection: OperationDescriptor, reads: readonly OperationDescriptor[], context: OperationContext) {
  const declared = collection.collection?.schemaOperation;
  if (declared && reads.some((d) => d.name === declared && d.owner === collection.owner)) return declared;
  const schemas = context.describeWorkspaceReads?.(undefined, "entity-schema") ?? [];
  const matches = schemas.filter(
    (d) =>
      d.owner === collection.owner && d.entityKind === collection.entityKind && d.entityType === collection.entityType,
  );
  return matches.length === 1 ? matches[0]?.name : undefined;
}

export function resolveEntityDescriptors(
  reads: readonly OperationDescriptor[],
  entityKind: string,
  context: OperationContext,
) {
  const candidates = reads.filter((d) => d.entityKind === entityKind && d.collection?.detail !== undefined);
  const first = candidates[0];
  if (!first?.collection?.detail || candidates.some((c) => c.owner !== first.owner)) return undefined;
  const detail = first.collection.detail;
  if (!reads.some((d) => d.name === detail.operation && d.owner === first.owner)) return undefined;
  const schemaOp = findSchema(first, reads, context);
  return schemaOp ? { schemaOp, detail } : undefined;
}

function schemaEntityTypeIfAcceptsBlocks(schemaRes: object, entityKind: string): string | undefined {
  if (!isRecord(schemaRes) || schemaRes["kind"] !== entityKind) return undefined;
  const entityType = schemaRes["entityType"];
  const presentation = schemaRes["presentation"];
  if (typeof entityType !== "string" || !presentation || typeof presentation !== "object") return undefined;
  return acceptsBlocks(presentation) ? entityType : undefined;
}

function acceptsBlocks(presentation: object): boolean {
  return !Array.isArray(presentation) && "acceptsBlocks" in presentation && presentation.acceptsBlocks === true;
}

type DetailDesc = NonNullable<NonNullable<OperationDescriptor["collection"]>["detail"]>;

const isRecord = (value: object): value is Data => !Array.isArray(value);

export function unwrapDetailEntity(raw: object | undefined, detail: DetailDesc): Data | undefined {
  if (!raw || !isRecord(raw)) return undefined;
  if (!detail.entityField) return raw;
  const nested = raw[detail.entityField];
  return nested && typeof nested === "object" && isRecord(nested) ? nested : undefined;
}

function matchesOwner(entity: Data | undefined, ownerId: string, idField: string, entityType: string): boolean {
  if (!entity || entity[idField] !== ownerId) return false;
  const rawType = entity["entityType"];
  return typeof rawType !== "string" || rawType === entityType;
}

export async function verifyOwnerAccess(
  owner: OwnerInput,
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
): Promise<void> {
  const binding = context.invoke ? resolveEntityDescriptors(reads, owner.entityKind, context) : undefined;
  if (!binding || !context.invoke) throw new Error("Owner unavailable");
  const entityType = await readBlockOwnerType(context.invoke, binding.schemaOp, owner.entityKind, signal);
  const detailRes = await context.invoke(binding.detail.operation, { [binding.detail.inputField]: owner.id }, signal);
  const entity = unwrapDetailEntity(detailRes && typeof detailRes === "object" ? detailRes : undefined, binding.detail);
  if (!matchesOwner(entity, owner.id, binding.detail.idField, entityType)) throw new Error("Owner not found");
}

async function readBlockOwnerType(
  invoke: NonNullable<OperationContext["invoke"]>,
  schemaOp: string,
  entityKind: string,
  signal: AbortSignal,
): Promise<string> {
  const raw = await invoke(schemaOp, {}, signal);
  const entityType = raw && typeof raw === "object" ? schemaEntityTypeIfAcceptsBlocks(raw, entityKind) : undefined;
  if (!entityType) throw new Error("Owner does not accept blocks");
  return entityType;
}
