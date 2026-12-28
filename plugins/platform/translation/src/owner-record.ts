import type { RunPrincipal } from "@madarch/contract-ai";
import { isInt, isObj, isStr, storedField, type Stored } from "./owner-codec.ts";
import type { WriteInput } from "./owner-parse.ts";
type Scope = { readonly graphId: string; readonly subject: string; readonly revision: string };
type Query = { readonly ids: readonly string[] };
type Cond = {
  readonly id: string;
  readonly entityType: string;
  readonly overlay: { readonly l: string; readonly s: number; readonly r: number; readonly f: Stored };
};
export type Invoke = (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
export type Ctx = {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
  readonly signal: AbortSignal;
  readonly runPrincipal?: RunPrincipal;
  readonly invoke?: Invoke;
  readonly scopedInvoke?: Invoke;
};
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
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<{ readonly items: readonly unknown[] }>;
  apply(
    scope: Scope,
    requestId: string,
    justifications: readonly unknown[],
    signal: AbortSignal,
    condition: Cond,
  ): Promise<unknown>;
};
export type OwnerOpSpec = {
  readonly name: string;
  readonly description: string;
  readonly locales?: Readonly<Record<string, Readonly<{ readonly title: string }>>>;
  readonly permission: string;
  readonly entityKind: string;
  readonly mode: "read" | "write";
  readonly inputSchema:
    | {
        readonly type: "object";
        readonly additionalProperties: false;
        readonly [keyword: string]: unknown;
      }
    | {
        readonly anyOf: readonly [
          {
            readonly type: "object";
            readonly additionalProperties: false;
            readonly [keyword: string]: unknown;
          },
          ...{
            readonly type: "object";
            readonly additionalProperties: false;
            readonly [keyword: string]: unknown;
          }[],
        ];
        readonly [keyword: string]: unknown;
      };
  readonly validate?: (raw: unknown) => boolean;
  readonly inputDescription: string;
  readonly inputExample: unknown;
  readonly handler: (raw: unknown, context: Ctx) => Promise<unknown>;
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
  const fields = isObj(result) ? (result["translatableFields"] ?? []) : undefined;
  if (!Array.isArray(fields) || !fields.every(isStr)) throw new Error("Invalid entity schema");
  return fields;
}
export async function readValues(backend: OwnerBackend, context: Ctx, ids: readonly string[]) {
  const page = await backend.read(scopeOf(context), { ids }, context.signal);
  return page.items.map((item) => {
    const row = isObj(item) && isObj(item["fact"]) ? item["fact"] : item;
    return isObj(row) && "kind" in row && isObj(row["value"]) ? row["value"] : row;
  });
}
export function sourceRecord(prefix: string, id: string, node: unknown, translatableFields: readonly string[]) {
  if (!isObj(node)) return undefined;
  if (node["entityType"] !== prefix || node["id"] !== id || !isInt(node["version"]) || node["version"] < 1)
    return undefined;
  return { entityId: id, sourceVersion: node["version"], fields: { ...node }, translatableFields };
}
export function overlayRecord(id: string, locale: string, raw: unknown) {
  if (!isObj(raw) || raw["entityId"] !== id || raw["locale"] !== locale || !isInt(raw["revision"])) return undefined;
  if (!isObj(raw["fields"])) return undefined;
  const fields = Object.fromEntries(Object.entries(raw["fields"]).map(([f, e]) => [f, storedField(f, e)]));
  return { entityId: id, lang: locale, locale, revision: raw["revision"], fields };
}
export function checkedFields(schema: readonly string[], input: WriteInput): void {
  for (const field of Object.keys(input.fields))
    if (!schema.includes(field)) throw new Error(`Field is not translatable: ${field}`);
}
export const findSource = (values: readonly unknown[], prefix: string, id: string) =>
  values.find((v) => isObj(v) && v["entityType"] === prefix && v["id"] === id);
export const findOverlay = (values: readonly unknown[], id: string, locale: string) =>
  values.find((v) => isObj(v) && v["entityId"] === id && v["locale"] === locale);
