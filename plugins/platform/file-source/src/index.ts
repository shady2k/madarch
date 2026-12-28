import type { Plugin } from "@madarch/plugin-api";
import { gitSource, type SourceSelection, type SourceSnapshot } from "@madarch/contract-source";
import {
  operationRegistry,
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "@madarch/contract-operations";
import { fileSourceReadSchema } from "./file-source.operation-schemas.ts";
import { MAX_BLOB_BYTES, paginateText, type FileSourcePageInput } from "./paginate.ts";

export interface FileSourceRequest extends FileSourcePageInput {
  readonly id: string;
}

export interface FileSourceRepositoryRef {
  readonly name: string | null;
  readonly url: string | null;
}

export type FileSourceRepositoryResolver = (
  workspaceId: string,
  repository: FileSourceRepositoryRef,
  selection: SourceSelection,
  signal: AbortSignal,
) => Promise<SourceSnapshot | null>;

export interface FileSourceOptions {
  readonly entityKind?: string;
  readonly resolveRepository?: FileSourceRepositoryResolver;
}

type Edge = { readonly redacted?: boolean; readonly relationType?: string; readonly toId?: string };
type FileEntity = {
  readonly path?: unknown;
  readonly form?: unknown;
  readonly bytes?: unknown;
  readonly language?: unknown;
};
type FileDetail = { readonly entity?: FileEntity; readonly outgoing?: readonly Edge[] };
type RepoDetail = {
  readonly entity?: { readonly name?: unknown; readonly url?: unknown; readonly tree_snapshot?: unknown };
};
type ResolvedCard = {
  readonly status: "ok";
  readonly path: string;
  readonly revision: string;
  readonly form: string | null;
  readonly bytes: number | null;
  readonly language: string | null;
  readonly repository: FileSourceRepositoryRef;
};

const ALLOWED_KEYS = new Set(["id", "lineStart", "lineEnd", "columnStart"]);
const REVISION_RE = /^[0-9a-f]{7,40}$/i;
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${field}`);
  return value;
}

function optionalPositiveInt(value: unknown, field: string): number | undefined {
  return value === undefined ? undefined : positiveInt(value, field);
}

function assertRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Invalid input");
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`Unexpected input field: ${key}`);
  }
  return record;
}

function parseInput(raw: unknown): FileSourceRequest {
  const record = assertRecord(raw);
  if (typeof record.id !== "string" || !record.id.trim()) throw new Error("Invalid id");
  const lineStart = optionalPositiveInt(record.lineStart, "lineStart") ?? 1;
  const lineEnd = optionalPositiveInt(record.lineEnd, "lineEnd");
  const columnStart = optionalPositiveInt(record.columnStart, "columnStart");
  if (lineEnd !== undefined && lineEnd < lineStart) throw new Error("Invalid line range");
  return { id: record.id.trim(), lineStart, lineEnd, columnStart };
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || !value.length || value.includes("\0") || value.startsWith("/")) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function matchingCommit(sha: string | null, revision: string): boolean {
  return typeof sha === "string" && FULL_SHA_RE.test(sha) && sha.toLowerCase().startsWith(revision.toLowerCase());
}

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
function safeNonNegative(value: number): number | null {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number") return safeNonNegative(value);
  if (typeof value === "bigint") return value >= 0n ? safeNonNegative(Number(value)) : null;
  if (typeof value === "string" && /^[0-9]+$/.test(value.trim())) return safeNonNegative(Number(value.trim()));
  return null;
}

async function readRepoRevision(ops: Operations, repositoryId: string, signal: AbortSignal) {
  const repository = (await ops.invoke("repository.get", { id: repositoryId }, signal)) as RepoDetail | null;
  if (!repository?.entity) throw new Error("Forbidden");
  const revision = stringOrNull(repository.entity.tree_snapshot);
  if (!revision || !REVISION_RE.test(revision)) return null;
  return {
    revision,
    repository: { name: stringOrNull(repository.entity.name), url: stringOrNull(repository.entity.url) },
  };
}

async function resolveCard(ops: Operations, id: string, signal: AbortSignal) {
  const file = (await ops.invoke("file.get", { id }, signal)) as FileDetail | null;
  if (!file?.entity || !isSafeRelativePath(file.entity.path)) {
    return { status: "missing" as const, id, reason: "file_not_found" as const };
  }
  const path = file.entity.path;
  const repoEdge = file.outgoing?.find((edge) => !edge.redacted && edge.relationType === "code.file-repository");
  if (!repoEdge?.toId) return { status: "missing" as const, id, path, reason: "repository_missing" as const };
  const repository = await readRepoRevision(ops, repoEdge.toId, signal);
  if (!repository) return { status: "missing" as const, id, path, reason: "revision_missing" as const };
  return {
    status: "ok" as const,
    path,
    revision: repository.revision,
    form: stringOrNull(file.entity.form),
    bytes: numberOrNull(file.entity.bytes),
    language: stringOrNull(file.entity.language),
    repository: repository.repository,
  };
}

async function readSnapshot(
  resolver: FileSourceRepositoryResolver | undefined,
  context: OperationContext,
  card: ResolvedCard,
): Promise<SourceSnapshot | null> {
  if (!resolver) return null;
  const selection: SourceSelection = {
    revision: card.revision,
    include: [card.path],
    exactPath: card.path,
    consumers: ["file-source"],
    cachedOnly: true,
    includeTooLarge: true,
  };
  const resolved = await resolver(context.workspaceId, card.repository, selection, context.signal);
  context.signal.throwIfAborted();
  return resolved;
}

function precheckCard(id: string, card: ResolvedCard) {
  if (card.form === "binary") return { status: "binary" as const, id, path: card.path, commitSha: card.revision };
  if (card.bytes !== null && card.bytes > MAX_BLOB_BYTES) {
    return {
      status: "too_large" as const,
      id,
      path: card.path,
      commitSha: card.revision,
      bytes: card.bytes,
      limitBytes: MAX_BLOB_BYTES,
    };
  }
  return null;
}

const missingSource = (
  id: string,
  path: string,
  commitSha: string | null,
  reason: "source_missing" | "revision_missing",
) => ({
  status: "missing" as const,
  id,
  path,
  ...(commitSha ? { commitSha } : {}),
  reason,
});

function formatSnapshotResult(request: FileSourceRequest, card: ResolvedCard, snapshot: SourceSnapshot | null) {
  if (!snapshot) return missingSource(request.id, card.path, card.revision, "source_missing");
  if (!matchingCommit(snapshot.commitSha, card.revision))
    return missingSource(request.id, card.path, card.revision, "revision_missing");
  const file = snapshot.files.find((item) => item.path === card.path);
  if (!file) return missingSource(request.id, card.path, snapshot.commitSha, "source_missing");
  if (file.tooLarge || file.bytes > MAX_BLOB_BYTES)
    return {
      status: "too_large" as const,
      id: request.id,
      path: file.path,
      commitSha: snapshot.commitSha,
      bytes: file.bytes,
      limitBytes: MAX_BLOB_BYTES,
    };
  if (file.binary)
    return {
      status: "binary" as const,
      id: request.id,
      path: file.path,
      commitSha: snapshot.commitSha,
      bytes: file.bytes,
    };
  return {
    status: "found" as const,
    id: request.id,
    path: file.path,
    language: card.language,
    bytes: file.bytes,
    commitSha: snapshot.commitSha,
    digest: file.digest,
    ...paginateText(file.content, request),
  };
}

async function handleRead(
  ops: Operations,
  resolver: FileSourceRepositoryResolver | undefined,
  input: unknown,
  context: OperationContext,
) {
  const names = ["file.get", "repository.get"];
  const readable = context.describeWorkspaceReads?.(names);
  if (!names.every((name) => readable?.some((entry) => entry.name === name))) throw new Error("Forbidden");
  const request = parseInput(input);
  const card = await resolveCard(ops, request.id, context.signal);
  if (card.status !== "ok") return card;
  const blocked = precheckCard(request.id, card);
  if (blocked) return blocked;
  const snapshot = await readSnapshot(resolver, context, card);
  return formatSnapshotResult(request, card, snapshot);
}

const binding = { owner: "file-source", prefix: "file-source" };

function fileSourceProvider(ops: Operations, options: FileSourceOptions): OperationProvider {
  return {
    ...binding,
    operations: [
      {
        name: "file-source.read",
        description: "Read bounded pages of a code.file from its connected Git repository revision",
        locales: { en: { title: "Read file source" }, ru: { title: "Чтение исходного кода файла" } },
        permission: "file.read",
        ...(options.entityKind ? { entityKind: options.entityKind } : {}),
        mode: "read",
        inputSchema: fileSourceReadSchema,
        validate: (input: unknown) => {
          parseInput(input);
          return true;
        },
        handler: (input: unknown, context: OperationContext) =>
          handleRead(ops, options.resolveRepository, input, context),
      },
    ],
  };
}

export function createFileSource(options: FileSourceOptions = {}): Plugin {
  const requires = [gitSource, operations, operationRegistry];
  return {
    manifest: { version: "0.1.0", id: "file-source", requires, provides: [] },
    setup(ctx) {
      const git = ctx.get(gitSource);
      const ops = ctx.get(operations);
      const registry = ctx.get(operationRegistry);
      if (!git || !ops || !registry) throw new Error("Missing file source services");
      const off = registry.register(fileSourceProvider(ops, options), binding);
      ctx.effect(() => off);
    },
  };
}
