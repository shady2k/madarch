import { record } from "./helpers.ts";
import { resolveObjectBinding } from "./object.ts";
import type { UiComponentContext } from "./runtime.ts";
import { targetHref } from "./target.ts";

type RefValue = string | number | boolean | null | undefined | readonly RefValue[] | { readonly [key: string]: RefValue };

function resolvedId(result: RefValue): string | undefined {
  const entity = record(record(result)?.entity);
  return typeof entity?.id === "string" && entity.id.trim() ? entity.id : undefined;
}

function exactSearchId(result: RefValue): string | undefined {
  const items = record(result)?.items;
  if (!Array.isArray(items) || items.length !== 1) return undefined;
  const id = record(items[0])?.id;
  return typeof id === "string" && id.trim() ? id : undefined;
}

function referenceOperation(operations: UiComponentContext["operations"], type: string) {
  return (
    operations.find((op) => op.entityType === type && op.collection?.detail) ??
    operations.find((op) => op.name === `${type}.resolve`)
  );
}

function ownerDirection(side: RefValue) {
  switch (side) {
    case "from":
      return "in";
    case "to":
      return "out";
    default:
      return undefined;
  }
}

async function searchRegisteredReference(
  invoke: UiComponentContext["invoke"],
  type: string,
  key: Readonly<Record<string, string>>,
  signal: AbortSignal,
) {
  const { ownerId, ...fields } = key;
  const input = { type, fields, limit: 2 };
  if (ownerId === undefined) return exactSearchId((await invoke("graph.search", input, signal)) as RefValue);
  const schema = record(record(await invoke("graph.types", { type }, signal))?.schema);
  const edge = record(schema?.keyEdge);
  const direction = ownerDirection(edge?.side as RefValue);
  if (!direction || typeof edge?.relationType !== "string") return undefined;
  const relations = [{ originId: ownerId, key: edge.relationType, direction }];
  return exactSearchId((await invoke("graph.search", { ...input, relations }, signal)) as RefValue);
}

/** Resolve an exact key via the advertised read operation, never by guessing an ID. */
export async function resolveGraphReference(
  context: Pick<UiComponentContext, "operations" | "invoke">,
  entityType: string,
  key: Readonly<Record<string, string>>,
  signal: AbortSignal,
) {
  const operation = referenceOperation(context.operations, entityType);
  if (!operation?.entityKind || !resolveObjectBinding(context.operations, operation.entityKind)) return undefined;
  const kind = operation.entityKind;
  try {
    const id = operation.collection
      ? await searchRegisteredReference(context.invoke, entityType, key, signal)
      : resolvedId((await context.invoke(`${entityType}.resolve`, key, signal)) as RefValue);
    if (!signal.aborted && id) {
      return { id, href: targetHref({ kind: "object", ref: { entityKind: kind, id } }) };
    }
  } catch {
    // Unreadable or unindexed targets retain their original text.
  }
  return undefined;
}

type GraphRequest = ReturnType<typeof resolveGraphReference>;
const routeRequests = new WeakMap<AbortSignal, Map<string, GraphRequest>>();

export function resolveCardReference(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  entityType: string,
  key: Readonly<Record<string, string>>,
): GraphRequest {
  const { signal } = context;
  if (signal.aborted) return Promise.resolve(undefined);
  const requests = routeRequests.get(signal) ?? new Map<string, GraphRequest>();
  routeRequests.set(signal, requests);
  const identity = JSON.stringify([entityType, Object.entries(key).sort(([a], [b]) => a.localeCompare(b))]);
  const existing = requests.get(identity);
  if (existing) return existing;
  const request = resolveGraphReference(context, entityType, key, signal);
  requests.set(identity, request);
  return request;
}

export async function resolveSourceReferences(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  source: string,
  commit: string,
  signal: AbortSignal,
) {
  if (signal.aborted) return { repository: undefined, revision: undefined };
  const [repository, revision] = await Promise.all([
    source ? resolveCardReference(context, "repository", { name: source }) : undefined,
    commit ? resolveCardReference(context, "commit", { hash: commit }) : undefined,
  ]);
  return { repository, revision };
}
