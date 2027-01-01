import { graphRow, type GraphRow, type Page } from "@madarch/contract-graph";
import type { Operations, OperationSpec } from "@madarch/contract-operations";
import type { RunPrincipal } from "@madarch/contract-ai";
import { isInt, isObj, isStr, storedFields } from "./owner-codec.ts";
import type { FieldTranslation } from "./record-types.ts";
import type { operationSchemas } from "./translation.operation-schemas.ts";
import type { WriteInput } from "./owner-parse.ts";
type Scope = { readonly graphId: string; readonly subject: string; readonly revision: string };
type Query = { readonly ids: readonly string[] };
type Cond = {
  readonly id: string;
  readonly entityType: string;
  readonly overlay: {
    readonly l: string;
    readonly s: number;
    readonly r: number;
    readonly f: Readonly<Record<string, FieldTranslation>>;
  };
};
export type Invoke = Operations["invoke"];
export type Ctx = {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
  readonly signal: AbortSignal;
  readonly runPrincipal?: RunPrincipal;
  readonly invoke?: Invoke;
  readonly scopedInvoke?: Invoke;
};
type OverlayOutcome = { readonly outcome: "committed" | "rolled_back" | "unknown" };
export type OwnerBackend = {
  batchTranslationOffset?: (scope: Scope, requestId: string, signal: AbortSignal) => Promise<number>;
  checkpointBatchTranslation?: (scope: Scope, requestId: string, offset: number, signal: AbortSignal) => Promise<void>;
  listBatchTranslationTargets?(
    scope: Scope,
    requestId: string,
    offset: number,
    limit: number,
    signal: AbortSignal,
  ): Promise<{
    readonly items: readonly { id: string; entityType: string; version: number }[];
    readonly nextOffset?: number;
  }>;
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<Pick<Page, "items">>;
  apply(
    scope: Scope,
    requestId: string,
    justifications: readonly [],
    signal: AbortSignal,
    condition: Cond,
  ): Promise<OverlayOutcome>;
};
export type OwnerOpSpec = {
  readonly name: string;
  readonly description: string;
  readonly locales?: Readonly<Record<string, Readonly<{ readonly title: string }>>>;
  readonly permission: string;
  readonly entityKind: string;
  readonly mode: "read" | "write";
  readonly inputSchema: (typeof operationSchemas)[number];
  readonly validate?: NonNullable<OperationSpec["validate"]>;
  readonly inputDescription: string;
  readonly inputExample: object;
  readonly handler: (
    raw: Parameters<OperationSpec["handler"]>[0],
    context: Ctx,
  ) => ReturnType<OperationSpec["handler"]>;
};
export const scopeOf = (context: Ctx): Scope => {
  const scope = { graphId: context.workspaceId, subject: context.principal.id, revision: context.revision };
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return scope;
};
export async function schemaFields(prefix: string, context: Ctx): Promise<readonly string[]> {
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!invoke) throw new Error("Operation not found");
  const result = await invoke(`${prefix}.schema`, {}, context.signal);
  const parsed = graphRow.safeParse(result);
  const fields = parsed.success ? (parsed.data["translatableFields"] ?? []) : undefined;
  if (!Array.isArray(fields) || !fields.every(isStr)) throw new Error("Invalid entity schema");
  return fields;
}
export async function readValues(backend: OwnerBackend, context: Ctx, ids: readonly string[]) {
  const page = await backend.read(scopeOf(context), { ids }, context.signal);
  return page.items.flatMap((raw) => {
    const parsed = graphRow.safeParse(raw);
    if (!parsed.success) return [];
    const item = parsed.data;
    const row = isObj(item["fact"]) ? item["fact"] : item;
    return ["kind" in row && isObj(row["value"]) ? row["value"] : row];
  });
}
export function sourceRecord(
  prefix: string,
  id: string,
  node: GraphRow | undefined,
  translatableFields: readonly string[],
) {
  if (!isObj(node)) return undefined;
  if (node["entityType"] !== prefix || node["id"] !== id || !isInt(node["version"]) || node["version"] < 1)
    return undefined;
  return { entityId: id, sourceVersion: node["version"], fields: { ...node }, translatableFields };
}
export function overlayRecord(id: string, locale: string, raw: GraphRow | undefined) {
  if (!isObj(raw) || raw["entityId"] !== id || raw["locale"] !== locale || !isInt(raw["revision"])) return undefined;
  if (!isObj(raw["fields"])) return undefined;
  const fields = storedFields(raw["fields"]);
  return { entityId: id, lang: locale, locale, revision: raw["revision"], fields };
}
export function checkedFields(schema: readonly string[], input: WriteInput): void {
  for (const field of Object.keys(input.fields))
    if (!schema.includes(field)) throw new Error(`Field is not translatable: ${field}`);
}
export const findSource = (values: readonly GraphRow[], prefix: string, id: string) =>
  values.find((v) => isObj(v) && v["entityType"] === prefix && v["id"] === id);
export const findOverlay = (values: readonly GraphRow[], id: string, locale: string) =>
  values.find((v) => isObj(v) && v["entityId"] === id && v["locale"] === locale);
