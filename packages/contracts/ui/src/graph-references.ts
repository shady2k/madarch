import { record } from "./helpers.ts";
import { resolveObjectBinding } from "./object.ts";
import type { UiComponentContext } from "./runtime.ts";
import { targetHref } from "./target.ts";

function resolvedId(result: unknown): string | undefined {
  const entity = record(record(result)?.entity);
  return typeof entity?.id === "string" && entity.id.trim() ? entity.id : undefined;
}

/** Resolve an exact key via the advertised read operation, never by guessing an ID. */
export async function resolveGraphReference(
  context: Pick<UiComponentContext, "operations" | "invoke">,
  entityType: string,
  key: Readonly<Record<string, string>>,
  signal: AbortSignal,
) {
  const operation = context.operations.find((op) => op.name === `${entityType}.resolve`);
  const kind = operation?.entityKind;
  if (!kind || !resolveObjectBinding(context.operations, kind)) return undefined;
  try {
    const id = resolvedId(await context.invoke(`${entityType}.resolve`, key, signal));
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
