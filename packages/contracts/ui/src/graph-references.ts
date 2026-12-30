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

export async function resolveSourceReferences(
  context: Pick<UiComponentContext, "operations" | "invoke">,
  source: string,
  commit: string,
  signal: AbortSignal,
) {
  const [repository, revision] = await Promise.all([
    source ? resolveGraphReference(context, "repository", { name: source }, signal) : undefined,
    commit ? resolveGraphReference(context, "commit", { hash: commit }, signal) : undefined,
  ]);
  return { repository, revision };
}
