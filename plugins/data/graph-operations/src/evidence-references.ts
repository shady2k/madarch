import { graphValue, type ApplyOutcome, type GraphRow, type GraphValue } from "@madarch/contract-graph";
type LocalEntity = { id: string; entityType: string };
export type LocalEntities = ReadonlyMap<string, LocalEntity>;

export class EvidenceReferenceError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function graphObject(input: GraphValue | undefined): GraphRow | undefined {
  return input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
}

export function writtenEntity(result: ApplyOutcome): LocalEntity | undefined {
  const entity = result.value?.entity;
  if (!entity || typeof entity !== "object" || !("id" in entity) || !("entityType" in entity)) return;
  const { id, entityType } = entity;
  return typeof id === "string" && typeof entityType === "string" ? { id, entityType } : undefined;
}

function parseReference(value: string) {
  const match = /^@local:([a-zA-Z][a-zA-Z0-9_-]{0,63}):([a-z][a-z0-9-]*)$/.exec(value);
  if (!match) throw new EvidenceReferenceError("invalid_local_reference");
  const [, label = "", type] = match;
  return { label, type };
}

function resolve(
  value: GraphValue | undefined,
  entities: LocalEntities,
  requiredType?: string,
): GraphValue | undefined {
  if (typeof value !== "string" || !value.startsWith("@local:")) return value;
  const { label, type } = parseReference(value);
  const entity = entities.get(label);
  if (!entity) throw new EvidenceReferenceError("unresolved_local_reference");
  if (entity.entityType !== type || (requiredType && type !== requiredType))
    throw new EvidenceReferenceError("local_reference_type_mismatch");
  return entity.id;
}

// Validate untrusted diagram JSON but retain its original properties when replacing a target.
function diagramElements(raw: Parameters<typeof graphValue.safeParse>[0]): GraphValue[] | undefined {
  if (!Array.isArray(raw)) return;
  return graphValue.array().safeParse(raw).success ? (raw as GraphValue[]) : undefined;
}

function parseDiagram(value: string) {
  try {
    return diagramElements(JSON.parse(value));
  } catch {
    return undefined; // The typed write reports malformed diagram input.
  }
}

function diagramTargets(value: GraphValue | undefined, entities: LocalEntities): GraphValue | undefined {
  if (typeof value !== "string") return value;
  const parsed = parseDiagram(value);
  if (!parsed) return value;
  const resolved = parsed.map((item) => {
    const row = graphObject(item);
    if (!row) return item;
    const target = row["targetRef"];
    const id = resolve(target, entities);
    return id === target ? item : { ...row, targetRef: id };
  });
  return resolved.some((item, index) => item !== parsed[index]) ? JSON.stringify(resolved) : value;
}

function resolveFields(input: GraphRow, entities: LocalEntities, diagramFields: readonly string[]) {
  const out = { ...input };
  for (const field of ["evidence", "ownerEvidence"]) {
    if (Object.hasOwn(out, field)) out[field] = resolve(out[field], entities, "statement");
  }
  for (const field of diagramFields) {
    if (Object.hasOwn(out, field)) out[field] = diagramTargets(out[field], entities);
  }
  return out;
}

export function resolveEvidenceInput(input: GraphRow, entities: LocalEntities, diagramFields: readonly string[]) {
  const out = resolveFields(input, entities, diagramFields);
  for (const field of ["id", "fromId", "toId", "ownerId"]) {
    if (Object.hasOwn(out, field)) out[field] = resolve(out[field], entities);
  }
  const required = graphObject(out["requiredRelations"]);
  if (required) {
    out["requiredRelations"] = Object.fromEntries(
      Object.entries(required).map(([key, ids]) => [
        key,
        Array.isArray(ids) ? ids.map((id) => resolve(id, entities) ?? id) : ids,
      ]),
    );
  }
  const patch = graphObject(out["patch"]);
  if (patch) out["patch"] = resolveFields(patch, entities, diagramFields);
  return out;
}
