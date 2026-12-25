import { excerptSchema } from "./excerpt.operation-schemas.ts";
import { excerptInput } from "./input.ts";
import { recheckOperation } from "./recheck.ts";
import type { Plugin } from "@madarch/plugin-api";
import { evidenceLines, gitSource, type SourceProvider } from "@madarch/contract-source";
import {
  operationRegistry,
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "@madarch/contract-operations";
type Request = ReturnType<typeof excerptInput>;
type Detail = {
  outgoing?: {
    redacted?: boolean;
    relationType?: string;
    toId?: string;
    note?: string;
    evidence?: { path?: string; commitSha?: string; lineStart?: number; lineEnd?: number };
  }[];
};
const missing = { status: "missing" } as const;
function matches(edge: NonNullable<Detail["outgoing"]>[number], r: Request): boolean {
  if (edge.redacted || edge.relationType !== "grounded-in" || edge.toId !== r.sourceId) return false;
  return edge.evidence?.path === r.path && edge.evidence.commitSha?.toLowerCase().startsWith(r.commitSha) === true;
}
async function authorizedRead(ops: Operations, r: Request, signal: AbortSignal) {
  const [file, statement] = await Promise.all([
    ops.invoke("file.get", { id: r.sourceId }, signal),
    ops.invoke("statement.get", { id: r.statementId }, signal),
  ]);
  if ((file as { entity?: { path?: string } } | null)?.entity?.path !== r.path) throw new Error("Forbidden");
  const detail = statement as Detail | null;
  return authorizedCitation(
    detail?.outgoing?.find((edge) => matches(edge, r)),
    r,
  );
}
const inside = (lines: readonly number[], allowed: readonly number[]) => lines.every((line) => allowed.includes(line));
function authorizedCitation(edge: NonNullable<Detail["outgoing"]>[number] | undefined, r: Request) {
  if (!edge?.evidence) throw new Error("Forbidden");
  const { commitSha: revision, lineStart, lineEnd } = edge.evidence;
  if (!revision || !/^[0-9a-f]{7,40}$/i.test(revision)) throw new Error("Forbidden");
  const allowed = evidenceLines(edge.note, lineStart, lineEnd);
  if (!allowed) throw new Error("Forbidden");
  const lines = r.lines ?? allowed;
  if (!inside(lines, allowed)) throw new Error("Forbidden");
  return { revision, lines };
}
type Citation = ReturnType<typeof authorizedCitation>;
async function read(git: SourceProvider, r: Request, citation: Citation, signal: AbortSignal) {
  const { revision, lines: selected } = citation;
  const snap = await git
    .snapshot({ revision, include: [r.path], exactPath: r.path, consumers: ["excerpt"] }, signal)
    .catch(() => null);
  signal.throwIfAborted();
  if (!snap || !matchingCommit(snap.commitSha, revision, r.commitSha)) return missing;
  const file = snap.files.find(({ path }) => path === r.path);
  if (!file) return missing;
  const { path, digest, binary } = file;
  const coordinates = { status: "found", path, digest, binary, commitSha: snap.commitSha };
  if (binary) return coordinates;
  const text = file.content.split(/\r?\n/);
  const lines = selected.filter((line) => line <= text.length);
  const content = lines.map((line) => text[line - 1]).join("\n");
  return lines.length ? { ...coordinates, lines, lineStart: lines[0], lineEnd: lines.at(-1), content } : missing;
}
function matchingCommit(sha: string | null, revision: string, requested: string): boolean {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) return false;
  const resolved = sha.toLowerCase();
  return resolved.startsWith(revision.toLowerCase()) && resolved.startsWith(requested);
}
const binding = { owner: "source", prefix: "source" };
function excerptProvider(git: SourceProvider, ops: Operations, entityKind?: string): OperationProvider {
  const operation = {
    name: "source.excerpt",
    description: "Read exact Git lines of a visible statement source",
    locales: { en: { title: "Read source excerpt" }, ru: { title: "Чтение фрагмента исходного кода" } },
    permission: "file.read",
    ...(entityKind ? { entityKind } : {}),
    mode: "read" as const,
    inputSchema: excerptSchema,
    validate: (input: unknown) => {
      excerptInput(input);
      return true;
    },
    async handler(input: unknown, context: OperationContext) {
      const names = ["file.get", "statement.get"];
      const readable = context.describeWorkspaceReads?.(names);
      if (!names.every((name) => readable?.some((entry) => entry.name === name))) throw new Error("Forbidden");
      const request = excerptInput(input);
      return read(git, request, await authorizedRead(ops, request, context.signal), context.signal);
    },
  };
  const recheck = recheckOperation(git, ops, entityKind);
  return { ...binding, operations: [operation, ...recheck.operations] };
}
export function createSourceExcerpt(options: { readonly entityKind?: string } = {}): Plugin {
  const requires = [gitSource, operations, operationRegistry];
  return {
    manifest: { version: "0.1.0", id: "source-excerpt", requires, provides: [] },
    setup(ctx) {
      const git = ctx.get(gitSource);
      const ops = ctx.get(operations);
      const registry = ctx.get(operationRegistry);
      if (!git || !ops || !registry) throw new Error("Missing source excerpt services");
      const off = registry.register(excerptProvider(git, ops, options.entityKind), binding);
      ctx.effect(() => off);
    },
  };
}
