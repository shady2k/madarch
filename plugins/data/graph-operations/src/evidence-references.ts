type RecordInput = Record<string, unknown>;
type LocalEntity = { id: string; entityType: string };
export type LocalEntities = ReadonlyMap<string, LocalEntity>;

export class EvidenceReferenceError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function record(input: unknown): RecordInput | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? (input as RecordInput) : undefined;
}

export function writtenEntity(result: unknown): LocalEntity | undefined {
  const entity = record(record(record(result)?.["value"])?.["entity"]);
  const { id, entityType } = entity ?? {};
  return typeof id === "string" && typeof entityType === "string" ? { id, entityType } : undefined;
}

function parseReference(value: string) {
  const match = /^@local:([a-zA-Z][a-zA-Z0-9_-]{0,63}):([a-z][a-z0-9-]*)$/.exec(value);
  if (!match) throw new EvidenceReferenceError("invalid_local_reference");
  const [, label = "", type] = match;
  return { label, type };
}

function resolve(value: unknown, entities: LocalEntities, requiredType?: string): unknown {
  if (typeof value !== "string" || !value.startsWith("@local:")) return value;
  const { label, type } = parseReference(value);
  const entity = entities.get(label);
  if (!entity) throw new EvidenceReferenceError("unresolved_local_reference");
  if (entity.entityType !== type || (requiredType && type !== requiredType))
    throw new EvidenceReferenceError("local_reference_type_mismatch");
  return entity.id;
}

function diagramTargets(value: unknown, entities: LocalEntities): unknown {
  if (typeof value !== "string" || !value.includes("@local:")) return value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value; // The typed write reports malformed diagram input.
  }
  if (!Array.isArray(parsed)) return value;
  const resolved = parsed.map((item: unknown) => {
    const row = record(item);
    const target = row?.["targetRef"];
    const id = resolve(target, entities);
    if (id === target) return item;
    return { ...row, targetRef: id };
  });
  return resolved.some((item, index) => item !== parsed[index]) ? JSON.stringify(resolved) : value;
}

function resolveFields(input: RecordInput, entities: LocalEntities, diagramFields: readonly string[]) {
  const out = { ...input };
  for (const field of ["evidence", "ownerEvidence"]) {
    if (Object.hasOwn(out, field)) out[field] = resolve(out[field], entities, "statement");
  }
  for (const field of diagramFields) {
    if (Object.hasOwn(out, field)) out[field] = diagramTargets(out[field], entities);
  }
  return out;
}

export function resolveEvidenceInput(input: unknown, entities: LocalEntities, diagramFields: readonly string[]) {
  const raw = record(input);
  if (!raw) return input;
  const out = resolveFields(raw, entities, diagramFields);
  for (const field of ["id", "fromId", "toId", "ownerId"]) {
    if (Object.hasOwn(out, field)) out[field] = resolve(out[field], entities);
  }
  const required = record(out["requiredRelations"]);
  if (required) {
    out["requiredRelations"] = Object.fromEntries(
      Object.entries(required).map(([key, ids]) => [
        key,
        Array.isArray(ids) ? ids.map((id: unknown) => resolve(id, entities)) : ids,
      ]),
    );
  }
  const patch = record(out["patch"]);
  if (patch) out["patch"] = resolveFields(patch, entities, diagramFields);
  return out;
}
