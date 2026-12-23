import { parseViewSpec, type ObjectRef, type ViewSpec } from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import type { Node } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export type Data = Readonly<Record<string, unknown>>;

export const isRec = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
export const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function parseSourceRef(raw: unknown): ObjectRef {
  if (!isRec(raw)) throw new Error("Invalid source ref");
  const [entityKind, id] = [nonEmpty(raw["entityKind"]), nonEmpty(raw["id"])];
  if (!entityKind || !id) throw new Error("Invalid source ref");
  return { entityKind, id };
}

export function parseListInput(raw: unknown): { readonly source: ObjectRef } {
  if (!isRec(raw)) throw new Error("Expected object");
  return { source: parseSourceRef(raw["source"]) };
}

function parseExpectedVersion(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) throw new Error("Invalid expectedVersion");
  return raw;
}

export function parseSaveInput(raw: unknown) {
  if (!isRec(raw)) throw new Error("Expected object");
  const source = parseSourceRef(raw["source"]);
  const title = nonEmpty(raw["title"]);
  const settings = parseViewSpec(raw["settings"]);
  if (!title || !settings) throw new Error("Invalid saved view input");
  return {
    source,
    title,
    settings,
    id: nonEmpty(raw["id"]),
    key: nonEmpty(raw["key"]),
    requestId: nonEmpty(raw["requestId"]) ?? `sv-${crypto.randomUUID()}`,
    expectedVersion: parseExpectedVersion(raw["expectedVersion"]),
    isDefault: raw["isDefault"] === true,
  };
}

function findSourceDetail(reads: readonly OperationDescriptor[], entityKind: string) {
  const listDesc = reads.find((d) => d.entityKind === entityKind && d.collection?.detail !== undefined);
  const detail = listDesc?.collection?.detail;
  return detail && reads.some((d) => d.name === detail.operation) ? detail : undefined;
}

const unwrapEntity = (res: unknown, entityField?: string): Data | undefined => {
  if (!isRec(res)) return undefined;
  const inner = entityField ? res[entityField] : res;
  return isRec(inner) ? inner : undefined;
};

export async function verifySourceRead(
  source: ObjectRef,
  context: OperationContext,
  signal: AbortSignal,
): Promise<void> {
  const detail = findSourceDetail(context.describeWorkspaceReads?.() ?? [], source.entityKind);
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!detail || !invoke) throw new Error("Source unavailable");
  const res = await invoke(detail.operation, { [detail.inputField]: source.id }, signal);
  const entity = unwrapEntity(res, detail.entityField);
  if (!entity || entity[detail.idField] !== source.id) throw new Error("Source not found");
}

function parseSettingsJson(raw: unknown): ViewSpec {
  if (typeof raw !== "string") return {};
  try {
    return parseViewSpec(JSON.parse(raw)) ?? {};
  } catch {
    return {};
  }
}

export function decodeView(node: Node) {
  return {
    ref: { entityKind: schema.kind, id: node.id },
    title: typeof node["title"] === "string" ? node["title"] : node.id,
    version: typeof node["version"] === "number" ? node["version"] : 1,
    isDefault: node["isDefault"] === true,
    settings: parseSettingsJson(node["settingsJson"]),
  };
}
