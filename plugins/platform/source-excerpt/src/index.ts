import { excerptInput } from "./input.ts";
import type { Plugin } from "@madarch/plugin-api";
import { gitSource, type SourceProvider } from "@madarch/contract-source";
import { operationRegistry, operations, type OperationProvider, type Operations } from "@madarch/contract-operations";

type Request = ReturnType<typeof excerptInput>;
type Detail = {
  outgoing?: {
    redacted?: boolean;
    relationType?: string;
    toId?: string;
    evidence?: { path?: string; commitSha?: string };
  }[];
};
const missing = { status: "missing" } as const;
function matches(edge: NonNullable<Detail["outgoing"]>[number], r: Request): boolean {
  if (edge.redacted || edge.relationType !== "grounded-in" || edge.toId !== r.sourceId) return false;
  return edge.evidence?.path === r.path && edge.evidence.commitSha?.toLowerCase().startsWith(r.commitSha) === true;
}
function matchingRevision(statement: Detail | null, request: Request) {
  return statement?.outgoing?.find((edge) => matches(edge, request))?.evidence?.commitSha;
}
async function authorizedRead(ops: Operations, r: Request, signal: AbortSignal) {
  const [file, statement] = await Promise.all([
    ops.invoke("file.get", { id: r.sourceId }, signal),
    ops.invoke("statement.get", { id: r.statementId }, signal),
  ]);
  if ((file as { entity?: { path?: string } } | null)?.entity?.path !== r.path) throw new Error("Forbidden");
  const revision = matchingRevision(statement as Detail | null, r);
  if (!revision || !/^[0-9a-f]{7,40}$/i.test(revision)) throw new Error("Forbidden");
  return revision;
}
async function read(git: SourceProvider, r: Request, revision: string, signal: AbortSignal) {
  const snap = await git
    .snapshot({ revision, include: [r.path], exactPath: r.path, consumers: ["excerpt"] }, signal)
    .catch(() => null);
  signal.throwIfAborted();
  const file = snap?.files.find(({ path }) => path === r.path);
  if (!file || !snap) return missing;
  const { path, digest, binary } = file;
  const coordinates = { status: "found", path, digest, binary, commitSha: snap.commitSha };
  if (binary) return coordinates;
  const text = file.content.split(/\r?\n/);
  const lines = r.lines.filter((line) => line <= text.length);
  const content = lines.map((line) => text[line - 1]).join("\n");
  return lines.length ? { ...coordinates, lines, lineStart: lines[0], lineEnd: lines.at(-1), content } : missing;
}
function excerptProvider(git: SourceProvider, ops: Operations): OperationProvider {
  return {
    owner: "source",
    prefix: "source",
    operations: [
      {
        name: "source.excerpt",
        description: "Read exact Git lines of a visible statement source",
        permission: "file.read",
        mode: "read",
        inputSchema: { parse: excerptInput },
        async handler(input, context) {
          const names = ["file.get", "statement.get"];
          const readable = context.describeWorkspaceReads?.(names);
          if (!names.every((name) => readable?.some((entry) => entry.name === name))) throw new Error("Forbidden");
          const request = input as Request;
          const revision = await authorizedRead(ops, request, context.signal);
          return read(git, request, revision, context.signal);
        },
      },
    ],
  };
}

export function createSourceExcerpt(): Plugin {
  return {
    manifest: {
      id: "source-excerpt",
      requires: [gitSource.name, operations.name, operationRegistry.name],
      provides: [],
    },
    setup(ctx) {
      const git = ctx.get(gitSource);
      const ops = ctx.get(operations);
      const registry = ctx.get(operationRegistry);
      if (!git || !ops || !registry) throw new Error("Missing source excerpt services");
      const off = registry.register(excerptProvider(git, ops), { owner: "source", prefix: "source" });
      ctx.effect(() => off);
    },
  };
}
