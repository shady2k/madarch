import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";

export type Data = Readonly<Record<string, unknown>>;
export interface OwnerInput {
  readonly entityKind: string;
  readonly id: string;
}

const isRecord = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

export function parseOwnerInput(raw: unknown): OwnerInput {
  if (!isRecord(raw) || Object.keys(raw).some((k) => k !== "owner")) throw new Error("Expected { owner }");
  const owner = raw["owner"];
  if (!isRecord(owner) || Object.keys(owner).some((k) => k !== "entityKind" && k !== "id")) {
    throw new Error("Invalid owner ref");
  }
  const [entityKind, id] = [nonEmpty(owner["entityKind"]), nonEmpty(owner["id"])];
  if (!entityKind || !id) throw new Error("Invalid owner ref");
  return { entityKind, id };
}

export function resolveEntityDescriptors(reads: readonly OperationDescriptor[], entityKind: string) {
  const candidates = reads.filter((d) => d.entityKind === entityKind && d.collection?.detail !== undefined);
  const first = candidates[0];
  if (!first?.collection?.detail || candidates.some((c) => c.owner !== first.owner)) return undefined;
  const schemaOp = first.collection.schemaOperation ?? `${first.name.replace(/\.list$/, "")}.schema`;
  const detailOp = first.collection.detail.operation;
  const hasSchema = reads.some((d) => d.name === schemaOp && d.owner === first.owner);
  const hasDetail = reads.some((d) => d.name === detailOp && d.owner === first.owner);
  return hasSchema && hasDetail ? { schemaOp, detail: first.collection.detail } : undefined;
}

function schemaEntityTypeIfAcceptsBlocks(schemaRes: unknown, entityKind: string): string | undefined {
  if (!isRecord(schemaRes) || schemaRes["kind"] !== entityKind || typeof schemaRes["entityType"] !== "string") {
    return undefined;
  }
  const pres = isRecord(schemaRes["presentation"]) ? schemaRes["presentation"] : undefined;
  return pres?.["acceptsBlocks"] === true ? schemaRes["entityType"] : undefined;
}

type DetailDesc = NonNullable<NonNullable<OperationDescriptor["collection"]>["detail"]>;

export function unwrapDetailEntity(raw: unknown, detail: DetailDesc): Data | undefined {
  if (!isRecord(raw)) return undefined;
  if (!detail.entityField) return raw;
  const nested = raw[detail.entityField];
  return isRecord(nested) ? nested : undefined;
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
  const binding = context.invoke ? resolveEntityDescriptors(reads, owner.entityKind) : undefined;
  if (!binding || !context.invoke) throw new Error("Owner unavailable");
  const entityType = schemaEntityTypeIfAcceptsBlocks(
    await context.invoke(binding.schemaOp, {}, signal),
    owner.entityKind,
  );
  if (!entityType) throw new Error("Owner does not accept blocks");
  const detailRes = await context.invoke(binding.detail.operation, { [binding.detail.inputField]: owner.id }, signal);
  const entity = unwrapDetailEntity(detailRes, binding.detail);
  if (!matchesOwner(entity, owner.id, binding.detail.idField, entityType)) throw new Error("Owner not found");
}
