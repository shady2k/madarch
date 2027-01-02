import type { Plugin } from "@madarch/plugin-api";
import {
  fileSourceReadOperation,
  gitSource,
  type SourceSelection,
  type SourceSnapshot,
} from "@madarch/contract-source";
import {
  defineOperation,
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

type RawResult = Awaited<ReturnType<Operations["invoke"]>>;
type RawInput = Parameters<Operations["invoke"]>[1];
const object = (value: RawResult): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const array = (value: RawResult): value is readonly RawResult[] => Array.isArray(value);

function entity(detail: RawResult): object | undefined {
  return object(detail) && "entity" in detail && object(detail.entity) ? detail.entity : undefined;
}
function decodeRepository(detail: RawResult) {
  const row = entity(detail);
  if (!row) return undefined;
  return {
    revision: stringOrNull("tree_snapshot" in row ? row.tree_snapshot : undefined),
    repository: {
      name: stringOrNull("name" in row ? row.name : undefined),
      url: stringOrNull("url" in row ? row.url : undefined),
    },
  };
}
const getRepository = defineOperation<{ id: string }, ReturnType<typeof decodeRepository>>(
  "repository.get",
  decodeRepository,
);

function isRepositoryEdge(edge: RawResult): edge is object {
  return (
    object(edge) &&
    !("redacted" in edge && edge.redacted) &&
    "relationType" in edge &&
    edge.relationType === "code.file-repository"
  );
}
function repositoryIdFrom(detail: RawResult): string | undefined {
  if (!object(detail) || !("outgoing" in detail) || !array(detail.outgoing)) return undefined;
  const edge = detail.outgoing.find(isRepositoryEdge);
  return edge && "toId" in edge && typeof edge.toId === "string" && edge.toId ? edge.toId : undefined;
}
function decodeFile(detail: RawResult) {
  const row = entity(detail);
  if (!row || !("path" in row) || !isSafeRelativePath(row.path)) return undefined;
  return {
    path: row.path,
    repositoryId: repositoryIdFrom(detail),
    form: stringOrNull("form" in row ? row.form : undefined),
    bytes: numberOrNull("bytes" in row ? row.bytes : undefined),
    language: stringOrNull("language" in row ? row.language : undefined),
  };
}
const getFile = defineOperation<{ id: string }, ReturnType<typeof decodeFile>>("file.get", decodeFile);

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

function positiveInt(value: RawInput, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${field}`);
  return value;
}

function optionalPositiveInt(value: RawInput, field: string): number | undefined {
  return value === undefined ? undefined : positiveInt(value, field);
}

function assertRecord(raw: RawInput): object {
  if (!object(raw)) throw new Error("Invalid input");
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`Unexpected input field: ${key}`);
  }
  return raw;
}

function pageInput(record: object): FileSourcePageInput {
  const lineStart = optionalPositiveInt("lineStart" in record ? record.lineStart : undefined, "lineStart") ?? 1;
  const lineEnd = optionalPositiveInt("lineEnd" in record ? record.lineEnd : undefined, "lineEnd");
  const columnStart = optionalPositiveInt("columnStart" in record ? record.columnStart : undefined, "columnStart");
  if (lineEnd !== undefined && lineEnd < lineStart) throw new Error("Invalid line range");
  return { lineStart, lineEnd, columnStart };
}
function parseInput(raw: RawInput): FileSourceRequest {
  const record = assertRecord(raw);
  const id = "id" in record ? record.id : undefined;
  if (typeof id !== "string" || !id.trim()) throw new Error("Invalid id");
  return { id: id.trim(), ...pageInput(record) };
}

function isSafeRelativePath(value: RawResult): value is string {
  if (typeof value !== "string" || !value.length || value.includes("\0") || value.startsWith("/")) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function matchingCommit(sha: string | null, revision: string): boolean {
  return typeof sha === "string" && FULL_SHA_RE.test(sha) && sha.toLowerCase().startsWith(revision.toLowerCase());
}

const stringOrNull = (value: RawResult): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
function safeNonNegative(value: number): number | null {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function numberOrNull(value: RawResult): number | null {
  if (typeof value === "number") return safeNonNegative(value);
  if (typeof value === "bigint") return value >= 0n ? safeNonNegative(Number(value)) : null;
  if (typeof value === "string" && /^[0-9]+$/.test(value.trim())) return safeNonNegative(Number(value.trim()));
  return null;
}

async function readRepoRevision(ops: Operations, repositoryId: string, signal: AbortSignal) {
  const repository = await getRepository.call(ops, { id: repositoryId }, signal);
  if (!repository) throw new Error("Forbidden");
  const { revision } = repository;
  if (!revision || !REVISION_RE.test(revision)) return null;
  return { ...repository, revision };
}

async function resolveCard(ops: Operations, id: string, signal: AbortSignal) {
  const file = await getFile.call(ops, { id }, signal);
  if (!file) return { status: "missing" as const, id, reason: "file_not_found" as const };
  const { repositoryId, path, ...metadata } = file;
  if (!repositoryId) return { status: "missing" as const, id, path, reason: "repository_missing" as const };
  const repository = await readRepoRevision(ops, repositoryId, signal);
  if (!repository) return { status: "missing" as const, id, path, reason: "revision_missing" as const };
  return { status: "ok" as const, path, ...metadata, ...repository };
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
  input: RawInput,
  context: OperationContext,
) {
  const names = [getFile.name, getRepository.name];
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
        name: fileSourceReadOperation.name,
        description: "Read bounded pages of a code.file from its connected Git repository revision",
        locales: { en: { title: "Read file source" }, ru: { title: "Чтение исходного кода файла" } },
        permission: "file.read",
        ...(options.entityKind ? { entityKind: options.entityKind } : {}),
        mode: "read",
        inputSchema: fileSourceReadSchema,
        validate: (input) => {
          parseInput(input);
          return true;
        },
        handler: (input, context) => handleRead(ops, options.resolveRepository, input, context),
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
