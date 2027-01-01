import {
  defineOperation,
  type OperationContext,
  type OperationProvider,
  type Operations,
  type OperationSpec,
} from "@madarch/contract-operations";
import type { SourceProvider } from "@madarch/contract-source";
import { recheckSchema } from "./excerpt.operation-schemas.ts";
import { recheckInput } from "./recheck-input.ts";
import { authorized, buildChecks, object, resolvedCommit } from "./recheck-compare.ts";

const recheckSource = defineOperation<
  { sourceId: string; requestId: string; commitSha: string; checks: Awaited<ReturnType<typeof buildChecks>> },
  object
>("statement.recheck-source", (raw) => (object(raw) ? raw : {}));

export function recheckOperation(git: SourceProvider, ops: Operations, entityKind?: string): OperationProvider {
  const operation: OperationSpec = {
    name: "source.recheck",
    description: "Recheck cited statement fragments against a source revision",
    locales: { en: { title: "Recheck source evidence" }, ru: { title: "Перепроверка подтверждений источника" } },
    permission: "statement.write",
    ...(entityKind ? { entityKind } : {}),
    mode: "write",
    inputSchema: recheckSchema,
    async handler(input, context: OperationContext) {
      const r = recheckInput(input);
      const { path, edges } = await authorized(ops, r, context);
      if (!edges.length)
        return {
          outcome: "committed",
          commitSha: r.commitSha ?? null,
          checked: 0,
          refreshedEdgeIds: [],
          invalidatedIds: [],
        };
      const snap = await git.snapshot(
        { ...(r.commitSha ? { revision: r.commitSha } : {}), include: [path], exactPath: path, consumers: ["recheck"] },
        context.signal,
      );
      context.signal.throwIfAborted();
      const commitSha = resolvedCommit(snap, r.commitSha);
      const file = snap.files.find((item) => item.path === path);
      const checks = await buildChecks(git, path, r, edges, file, commitSha, context.signal);
      const result = await recheckSource.call(
        ops,
        { sourceId: r.sourceId, requestId: r.requestId, commitSha, checks },
        context.signal,
      );
      return { ...result, commitSha, checked: checks.length };
    },
  };
  return { owner: "source", prefix: "source", operations: [operation] };
}
