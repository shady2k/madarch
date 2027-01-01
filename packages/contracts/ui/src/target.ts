import { record } from "./helpers.ts";
import { resolveObjectBinding } from "./object.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { ViewSpec } from "@madarch/contract-object";
import type { ObjectRef, RelationScope } from "@madarch/contract-object";

export type UiTarget =
  | { readonly kind: "page"; readonly pageId: string; readonly view?: string }
  | {
      readonly kind: "object";
      readonly ref: ObjectRef;
      readonly view?: string;
      readonly relationScope?: RelationScope;
    };

export interface UiActiveTab {
  readonly key: string;
  readonly target: UiTarget;
  readonly href: string;
  readonly title: string;
}

export interface UiTabState {
  readonly view?: string;
  readonly search?: string;
  readonly scrollTop?: number;
  readonly collection?: {
    readonly scrollTop?: number;
    readonly search: string;
    readonly offset: number;
    readonly viewKey?: string;
    readonly settings?: ViewSpec;
    readonly active?: ObjectRef;
  };
  readonly filters?: Readonly<Record<string, string>>;
}

function decodeSegment(raw: string): string | undefined {
  if (!raw) return undefined;
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.trim() ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function parseSingleViewParam(part: string): string | null | undefined {
  const [rawKey = "", rawVal] = part.split("=", 2);
  if (rawKey !== "view") return undefined;
  if (rawVal === undefined) return null;
  return decodeSegment(rawVal) ?? null;
}

function parseViewQuery(query: string | undefined): { readonly ok: boolean; readonly view?: string } {
  if (!query) return { ok: true };
  let view: string | undefined;
  for (const part of query.split("&")) {
    const parsed = parseSingleViewParam(part);
    if (parsed === null) return { ok: false };
    if (parsed !== undefined) view = parsed;
  }
  return view ? { ok: true, view } : { ok: true };
}

export function targetHref(target: UiTarget): string {
  const base =
    target.kind === "page"
      ? `#page/${encodeURIComponent(target.pageId)}`
      : `#object/${encodeURIComponent(target.ref.entityKind)}/${encodeURIComponent(target.ref.id)}`;
  const params = target.view ? [`view=${encodeURIComponent(target.view)}`] : [];
  if (target.kind === "object" && target.relationScope) {
    const { origin, key, direction } = target.relationScope;
    params.push(
      ...new URLSearchParams({ "related-kind": origin.entityKind, "related-id": origin.id, relation: key, direction })
        .toString()
        .split("&"),
    );
  }
  return params.length ? `${base}?${params.join("&")}` : base;
}

export function objectHrefForOperation(
  operations: readonly OperationDescriptor[],
  operation: string,
  id: string,
): string | undefined {
  const entityKind = operations.find((op) => op.name === operation)?.entityKind;
  return entityKind ? targetHref({ kind: "object", ref: { entityKind, id } }) : undefined;
}

type TargetValue = string | number | boolean | null | undefined | readonly TargetValue[] | { readonly [key: string]: TargetValue };
type TargetRecord = Record<string, TargetValue>;

function extractQueryItems(raw: TargetValue): readonly TargetValue[] {
  if (!raw || typeof raw !== "object") return [];
  const items = (raw as { items?: TargetValue }).items;
  return Array.isArray(items) ? (items as TargetValue[]) : [];
}

function queryDestination(item: TargetValue): { id: string; operation: string } | undefined {
  if (!item || typeof item !== "object") return undefined;
  const { id, sourceOperation, requiredParentRelation } = item as TargetRecord;
  return typeof id === "string" && id.trim() && typeof sourceOperation === "string" && !requiredParentRelation
    ? { id, operation: sourceOperation }
    : undefined;
}

function collectQueryHrefs(out: Map<string, string>, items: readonly TargetValue[], entityKind: string): void {
  for (const item of items) {
    const candidate = queryDestination(item);
    if (candidate && !out.has(candidate.operation)) {
      out.set(candidate.operation, targetHref({ kind: "object", ref: { entityKind, id: candidate.id } }));
    }
  }
}

const QUERY_FIELD_NAMES = ["sourceOperation", "requiredParentRelation"] as const;

function extractItemIds(items: readonly TargetValue[]): string[] {
  return items.flatMap((item) => {
    const id = record(item)?.id;
    return typeof id === "string" && id.trim() ? [id] : [];
  });
}

function unwrapBatchRow(row: TargetValue): TargetRecord | undefined {
  const entry = record(row);
  const node = entry?.status === "found" ? record(entry.node) : undefined;
  return node ? ({ ...record(node.fields), id: node.id } as TargetRecord) : undefined;
}

function appendBatchRows(target: TargetRecord[], batch: TargetRecord | undefined) {
  const rows = Array.isArray(batch?.items) ? (batch.items as TargetValue[]) : [];
  for (const row of rows) {
    const unwrapped = unwrapBatchRow(row);
    if (unwrapped) target.push(unwrapped);
  }
}

type QueryInvoke = (name: string, input: TargetValue, signal: AbortSignal) => Promise<TargetValue>;

async function hydrateQueryItems(
  invoke: QueryInvoke,
  signal: AbortSignal,
  items: readonly TargetValue[],
  hasBatchGet: boolean,
): Promise<readonly TargetValue[]> {
  if (!hasBatchGet || items.some((it) => queryDestination(it) !== undefined)) return items;
  const ids = extractItemIds(items);
  const hydrated: TargetRecord[] = [];
  for (let start = 0; start < ids.length; ) {
    const chunk = ids.slice(start, start + 100);
    const batch = record(await invoke("graph.batch_get", { ids: chunk, fields: QUERY_FIELD_NAMES }, signal)) as
      | TargetRecord
      | undefined;
    appendBatchRows(hydrated, batch);
    const step = batch?.processed;
    start += typeof step === "number" && step > 0 ? step : chunk.length;
  }
  return hydrated;
}

async function readQueryItems(
  invoke: QueryInvoke,
  signal: AbortSignal,
  name: string,
  hasBatchGet: boolean,
  type?: string,
): Promise<readonly TargetValue[]> {
  if (!type) return extractQueryItems(await invoke(name, { limit: 200 }, signal));
  const limit = 100;
  const all: TargetValue[] = [];
  for (let offset = 0; ; offset += limit) {
    const raw = await invoke("graph.search", { type, limit, offset }, signal);
    const page = extractQueryItems(raw);
    all.push(...page);
    const total = raw && typeof raw === "object" ? (raw as { total?: TargetValue }).total : undefined;
    if (page.length < limit || (typeof total === "number" && all.length >= total)) break;
  }
  return hydrateQueryItems(invoke, signal, all, hasBatchGet);
}

export async function loadQueryHrefs(
  operations: readonly OperationDescriptor[],
  invoke: (name: string, input: unknown, signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal,
  requireObjectBinding = false,
): Promise<ReadonlyMap<string, string>> {
  const rowsKinds = new Set(operations.filter((o) => o.objectRole === "rows" && o.entityKind).map((o) => o.entityKind));
  const hasBatchGet = operations.some(({ name }) => name === "graph.batch_get");
  const lists = operations.flatMap(({ collection, entityKind, entityType, name }) =>
    collection &&
    entityKind &&
    rowsKinds.has(entityKind) &&
    (!requireObjectBinding || resolveObjectBinding(operations, entityKind))
      ? [{ name, entityKind, entityType }]
      : [],
  );
  const hrefs = new Map<string, string>();
  const results = await Promise.all(
    lists.map(({ name, entityType }) =>
      readQueryItems(invoke as QueryInvoke, signal, name, hasBatchGet, entityType).catch(() => []),
    ),
  );
  for (const [index, list] of lists.entries()) collectQueryHrefs(hrefs, results[index] ?? [], list.entityKind);
  return hrefs;
}

export function targetKey(target: UiTarget, space = ""): string {
  const id =
    target.kind === "page"
      ? `page:${encodeURIComponent(target.pageId)}`
      : `object:${encodeURIComponent(target.ref.entityKind)}:${encodeURIComponent(target.ref.id)}`;
  const scope =
    target.kind === "object" && target.relationScope
      ? `|${targetHref({ kind: "object", ref: target.ref, relationScope: target.relationScope })}`
      : "";
  return `${encodeURIComponent(space)}|${id}${scope}`;
}

function parsePageTarget(rawParts: readonly string[], extra: { readonly view?: string }): UiTarget | undefined {
  if (rawParts.length !== 2) return undefined;
  const pageId = decodeSegment(rawParts[1] ?? "");
  return pageId ? { kind: "page", pageId, ...extra } : undefined;
}

function parseObjectTarget(rawParts: readonly string[], extra: { readonly view?: string }): UiTarget | undefined {
  if (rawParts.length !== 3) return undefined;
  const [entityKind, id] = [decodeSegment(rawParts[1] ?? ""), decodeSegment(rawParts[2] ?? "")];
  return entityKind && id ? { kind: "object", ref: { entityKind, id }, ...extra } : undefined;
}

function parseTargetPath(rawParts: readonly string[], view: string | undefined): UiTarget | undefined {
  const prefix = decodeSegment(rawParts[0] ?? "");
  const extra = view ? { view } : {};
  if (prefix === "page") return parsePageTarget(rawParts, extra);
  return prefix === "object" ? parseObjectTarget(rawParts, extra) : undefined;
}

export function parseTarget(hash: string): UiTarget | undefined {
  const clean = hash.startsWith("#") ? hash.slice(1) : hash;
  const qIndex = clean.indexOf("?");
  const pathPart = qIndex >= 0 ? clean.slice(0, qIndex) : clean;
  if (!pathPart) return undefined;
  const parsedQuery = parseViewQuery(qIndex >= 0 ? clean.slice(qIndex + 1) : undefined);
  if (!parsedQuery.ok) return undefined;
  const target = parseTargetPath(pathPart.split("/"), parsedQuery.view);
  return withRelationScope(target, qIndex < 0 ? "" : clean.slice(qIndex + 1));
}

function withRelationScope(target: UiTarget | undefined, query: string): UiTarget | undefined {
  if (target?.kind !== "object") return target;
  const params = new URLSearchParams(query);
  const [entityKind, id, key, direction] = ["related-kind", "related-id", "relation", "direction"].map((name) =>
    params.get(name),
  );
  if ([entityKind, id, key, direction].every((part) => part === null)) return target;
  const origin = parseRelationOrigin(entityKind, id);
  const validKey = nonBlankRelationParam(key);
  if (!origin || !validKey) return undefined;
  if (direction !== "in" && direction !== "out") return undefined;
  return { ...target, relationScope: { origin, key: validKey, direction } };
}

const nonBlankRelationParam = (value: string | null | undefined) => (value?.trim() ? value : undefined);

function parseRelationOrigin(
  entityKind: string | null | undefined,
  id: string | null | undefined,
): ObjectRef | undefined {
  return entityKind?.trim() && id?.trim() ? { entityKind, id } : undefined;
}
