import { resolveObjectBinding } from "./object.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { ObjectRef } from "@madarch/contract-object";

export type UiTarget =
  | { readonly kind: "page"; readonly pageId: string; readonly view?: string }
  | { readonly kind: "object"; readonly ref: ObjectRef; readonly view?: string };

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
  return target.view ? `${base}?view=${encodeURIComponent(target.view)}` : base;
}

export function objectHrefForOperation(
  operations: readonly OperationDescriptor[],
  operation: string,
  id: string,
): string | undefined {
  const entityKind = operations.find((op) => op.name === operation)?.entityKind;
  return entityKind ? targetHref({ kind: "object", ref: { entityKind, id } }) : undefined;
}

function extractQueryItems(raw: unknown): readonly unknown[] {
  if (!raw || typeof raw !== "object") return [];
  const items = (raw as { items?: unknown }).items;
  return Array.isArray(items) ? items : [];
}

function queryDestination(item: unknown): { id: string; operation: string } | undefined {
  if (!item || typeof item !== "object") return undefined;
  const { id, sourceOperation, requiredParentRelation } = item as Record<string, unknown>;
  return typeof id === "string" && id.trim() && typeof sourceOperation === "string" && !requiredParentRelation
    ? { id, operation: sourceOperation }
    : undefined;
}

function collectQueryHrefs(out: Map<string, string>, items: readonly unknown[], entityKind: string): void {
  for (const item of items) {
    const candidate = queryDestination(item);
    if (candidate && !out.has(candidate.operation)) {
      out.set(candidate.operation, targetHref({ kind: "object", ref: { entityKind, id: candidate.id } }));
    }
  }
}

export async function loadQueryHrefs(
  operations: readonly OperationDescriptor[],
  invoke: (name: string, input: unknown, signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal,
  requireObjectBinding = false,
): Promise<ReadonlyMap<string, string>> {
  const rowsKinds = new Set(operations.filter((o) => o.objectRole === "rows" && o.entityKind).map((o) => o.entityKind));
  const lists = operations.flatMap(({ collection, entityKind, name }) =>
    collection &&
    entityKind &&
    rowsKinds.has(entityKind) &&
    (!requireObjectBinding || resolveObjectBinding(operations, entityKind))
      ? [{ name, entityKind }]
      : [],
  );
  const results = await Promise.all(lists.map(({ name }) => invoke(name, { limit: 200 }, signal).catch(() => null)));
  const hrefs = new Map<string, string>();
  for (const [index, list] of lists.entries()) {
    collectQueryHrefs(hrefs, extractQueryItems(results[index]), list.entityKind);
  }
  return hrefs;
}

export function targetKey(target: UiTarget, space = ""): string {
  const id =
    target.kind === "page"
      ? `page:${encodeURIComponent(target.pageId)}`
      : `object:${encodeURIComponent(target.ref.entityKind)}:${encodeURIComponent(target.ref.id)}`;
  return `${encodeURIComponent(space)}|${id}`;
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
  return parsedQuery.ok ? parseTargetPath(pathPart.split("/"), parsedQuery.view) : undefined;
}
