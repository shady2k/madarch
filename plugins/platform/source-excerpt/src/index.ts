import { excerptSchema } from "./excerpt.operation-schemas.ts";
import { excerptInput } from "./input.ts";
import { recheckOperation } from "./recheck.ts";
import type { Plugin } from "@madarch/plugin-api";
import { evidenceLines, gitSource, sourceExcerptOperation, type SourceProvider } from "@madarch/contract-source";
import {
  defineOperation,
  operationRegistry,
  operations,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
  type Operations,
} from "@madarch/contract-operations";
import { edgeNote, evidenceOf, getFilePath, object, sourceIdOf } from "./recheck-compare.ts";

type Request = ReturnType<typeof excerptInput>;

type RawResult = Awaited<ReturnType<Operations["invoke"]>>;
const missing = { status: "missing" } as const;

function decodeCitation(raw: RawResult) {
  if (!object(raw)) return [];
  const sourceId = sourceIdOf(raw);
  const evidence = "evidence" in raw ? raw.evidence : undefined;
  if (sourceId === undefined || !object(evidence)) return [];
  const { path, commitSha: revision, lineStart, lineEnd } = evidenceOf(evidence);
  if (path === undefined || revision === undefined) return [];
  return [{ path, revision, lineStart, lineEnd, sourceId, note: edgeNote(raw) }];
}
type Candidate = ReturnType<typeof decodeCitation>[number];
function readOutgoing(raw: RawResult): readonly Candidate[] {
  if (!object(raw) || !("outgoing" in raw) || !Array.isArray(raw.outgoing)) return [];
  return raw.outgoing.flatMap(decodeCitation);
}
const getStatement = defineOperation<{ id: string }, readonly Candidate[]>("statement.get", readOutgoing);
async function authorizedRead(ops: Operations, r: Request, signal: AbortSignal) {
  const [path, outgoing] = await Promise.all([
    getFilePath.call(ops, { id: r.sourceId }, signal),
    getStatement.call(ops, { id: r.statementId }, signal),
  ]);
  if (path !== r.path) throw new Error("Forbidden");
  const candidate = outgoing.find(
    (edge) =>
      edge.sourceId === r.sourceId && edge.path === r.path && edge.revision.toLowerCase().startsWith(r.commitSha),
  );
  if (!candidate) throw new Error("Forbidden");
  return authorizedCitation(candidate, r);
}
const inside = (lines: readonly number[], allowed: readonly number[]) => lines.every((line) => allowed.includes(line));
function authorizedCitation({ revision, note, lineStart, lineEnd }: Candidate, r: Request) {
  if (!/^[0-9a-f]{7,40}$/i.test(revision)) throw new Error("Forbidden");
  const allowed = evidenceLines(note, lineStart, lineEnd);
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
  const operation: OperationSpec = {
    name: sourceExcerptOperation.name,
    description: "Read exact Git lines of a visible statement source",
    locales: { en: { title: "Read source excerpt" }, ru: { title: "Чтение фрагмента исходного кода" } },
    permission: "file.read",
    ...(entityKind ? { entityKind } : {}),
    mode: "read" as const,
    inputSchema: excerptSchema,
    validate: (input) => {
      excerptInput(input);
      return true;
    },
    async handler(input, context: OperationContext) {
      const names = [getFilePath.name, getStatement.name];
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
