import { parseViewSpec, type ObjectRef, type ViewSpec } from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import type { Node } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

type Data = Readonly<Record<string, unknown>>;

const isRec = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const normalizeSource = ({ entityKind, id }: ObjectRef): ObjectRef => ({
  entityKind: entityKind.trim(),
  id: id.trim(),
});

type SaveInput = {
  source: ObjectRef;
  title: string;
  settings: ViewSpec;
  id?: string;
  key?: string;
  requestId?: string;
  expectedVersion?: number;
  isDefault?: boolean;
};

export function normalizeSaveInput(raw: SaveInput) {
  return {
    ...raw,
    source: normalizeSource(raw.source),
    title: raw.title.trim(),
    id: nonEmpty(raw.id),
    key: nonEmpty(raw.key),
    requestId: nonEmpty(raw.requestId) ?? `sv-${crypto.randomUUID()}`,
    isDefault: raw.isDefault ?? false,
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
