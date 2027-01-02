import { z } from "zod";
import { defineOperation } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export interface SourceFile {
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly bytes: number;
  readonly binary: boolean;
  readonly tooLarge?: boolean;
}
export interface SourceCommit {
  readonly sha: string;
  readonly name: string;
  readonly email: string;
  readonly files: readonly string[];
  readonly deletedFiles?: readonly string[];
  readonly subject?: string;
  readonly authorDate?: string;
}
export interface SourceSnapshot {
  readonly kind: "git" | "worktree";
  readonly repository: string;
  readonly commitSha: string | null;
  readonly files: readonly SourceFile[];
  readonly commits?: readonly SourceCommit[];
  readonly defaultBranch?: string | null;
  readonly url?: string | null;
}
export interface SourceSelection {
  readonly exactPath?: string;
  readonly consumers?: readonly string[];
  readonly revision?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly cachedOnly?: boolean;
  readonly includeTooLarge?: boolean;
}
export interface SourceProvider {
  snapshot(selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot>;
}
export interface SourceType {
  readonly title: Readonly<Record<string, string>>;
  readonly field: Readonly<Record<string, string>>;
  readonly help?: Readonly<Record<string, string>>;
}
export interface SourceInspection {
  readonly repositoryName?: string;
  readonly title: string;
  readonly branch?: string | null;
  readonly commit?: string;
  readonly url?: string | null;
  readonly redirectType?: string;
  readonly alternatives?: readonly string[];
}
export interface SourceConnection {
  readonly id: string;
  readonly type: string;
  readonly location: string;
  readonly inspection: SourceInspection;
  readonly branch?: string;
}
const storedConnectionShape = z.object({
  id: z.string(),
  type: z.string(),
  location: z.string(),
  branch: z.string().optional(),
  inspection: z.object({
    repositoryName: z.string().optional(),
    title: z.string(),
    branch: z.string().nullable().optional(),
    commit: z.string().optional(),
    url: z.string().nullable().optional(),
    redirectType: z.string().optional(),
    alternatives: z.array(z.string()).optional(),
  }),
});
/** Validate persisted records without stripping fields owned by the connector. */
export const storedSourceConnection = z.custom<SourceConnection>(
  (value) => storedConnectionShape.safeParse(value).success,
);
export const storedSourceConnectionId = storedConnectionShape.pick({ id: true });
export const storedSourceConnectionKey = storedConnectionShape.pick({ id: true, type: true });
export interface SourceConnector extends SourceProvider {
  readonly type: SourceType;
  readonly supportsRevision?: boolean;
  readonly supportsRemote?: boolean;
  previewLocal?(location: string, signal: AbortSignal): Promise<SourceInspection>;
  inspect(location: string, cache: string, signal: AbortSignal, branch?: string): Promise<SourceInspection>;
  snapshotAt(location: string, cache: string, selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot>;
  remove(cache: string): Promise<void>;
}
export const gitSource: ServiceToken<SourceConnector> = { name: "source.git", version: "1.0.0" };
export const worktreeSource: ServiceToken<SourceConnector> = { name: "source.worktree", version: "1.0.0" };

const ignoredSegments = new Set([".git", "node_modules", ".tmp", "vendor", "dist"]);
function matches(path: string, pattern: string): boolean {
  const exact = pattern.replace(/\/+$/, "");
  if (path === exact || path.startsWith(`${exact}/`)) return true;
  if (!exact.includes("*")) return false;
  const escaped = exact
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`).test(path);
}
export function includesSourcePath(path: string, selection: SourceSelection): boolean {
  if (path.split("/").some((part) => ignoredSegments.has(part))) return false;
  if (selection.exclude?.some((pattern) => matches(path, pattern))) return false;
  return !selection.include?.length || selection.include.some((pattern) => matches(path, pattern));
}

function sourceKind(data: object, root: string | undefined) {
  const kind = ("kind" in data ? data.kind : undefined) ?? "git-repo";
  if (kind !== "git-repo" && kind !== "directory") throw new Error("Invalid source.kind");
  if (root && (kind !== "git-repo" || ["path", "commitSha", "repository"].some((key) => key in data)))
    throw new Error("Invalid source: expected Git revision and optional include/exclude filters");
  return kind;
}
function sourceString(raw: object, field: "revision" | "commitSha" | "repository" | "path") {
  const fields = {
    revision: () => ("revision" in raw ? raw.revision : undefined),
    commitSha: () => ("commitSha" in raw ? raw.commitSha : undefined),
    repository: () => ("repository" in raw ? raw.repository : undefined),
    path: () => ("path" in raw ? raw.path : undefined),
  };
  const value = fields[field]();
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid ${field}`);
  return value.trim();
}
function sourceList(raw: object, field: "include" | "exclude") {
  const value =
    field === "include" ? ("include" in raw ? raw.include : undefined) : "exclude" in raw ? raw.exclude : undefined;
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}`);
  return value.map((item) => {
    if (typeof item !== "string" || !item.trim()) throw new Error(`Invalid ${field}`);
    return item.trim();
  });
}
export function sourceInput(
  raw: unknown,
  root: string | undefined,
): SourceSelection & { kind: "git-repo" | "directory"; path: string; commitSha?: string; repository?: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Invalid source");
  const kind = sourceKind(raw, root);
  return { kind, ...sourceSelection(raw, root) };
}
function sourceSelection(raw: object, root: string | undefined) {
  const revision = sourceString(raw, "revision");
  const commitSha = sourceString(raw, "commitSha");
  const repository = sourceString(raw, "repository");
  const include = sourceList(raw, "include");
  const exclude = sourceList(raw, "exclude");
  const path = root ?? sourceString(raw, "path");
  if (path === undefined) throw new Error("Invalid path");
  return {
    path,
    ...(revision === undefined ? {} : { revision }),
    ...(commitSha === undefined ? {} : { commitSha }),
    ...(repository === undefined ? {} : { repository }),
    ...(include === undefined ? {} : { include }),
    ...(exclude === undefined ? {} : { exclude }),
  };
}

export function sourcePathForConsumer(path: string, consumer: string): boolean {
  if (consumer === "markdown") return /\.(md|mdx)$/i.test(path);
  if (consumer !== "db-schema") return true;
  return (
    /\.(sql|ts|tsx|mts|cts|js|mjs|cjs)$/i.test(path) &&
    !/\.(test|spec|fixtures)\.[cm]?[jt]sx?$/i.test(path) &&
    !path.split("/").some((part) => part === "gates" || part === "tests")
  );
}

export function sourceLineRange(start: number | undefined, end: number | undefined): number[] | undefined {
  if (start === undefined || end === undefined) return undefined;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start >= 200)
    return undefined;
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
export function evidenceLines(
  note: string | undefined,
  start: number | undefined,
  end: number | undefined,
): number[] | undefined {
  if (typeof note !== "string" || !/^\d+(?:[-–]\d+)?(?:,\s*\d+(?:[-–]\d+)?)*$/.test(note))
    return sourceLineRange(typeof start === "number" ? start : undefined, typeof end === "number" ? end : undefined);
  return sparseEvidenceLines(note);
}
function sparseEvidenceLines(note: string): number[] | undefined {
  const lines = new Set<number>();
  for (const part of note.split(",")) {
    const [first, last = first] = part.split(/[-–]/).map(Number);
    const range = sourceLineRange(first, last);
    if (!range) return undefined;
    for (const line of range) lines.add(line);
    if (lines.size > 200) return undefined;
  }
  return [...lines].sort((a, b) => a - b);
}

export interface SourceExcerptInput {
  readonly path: string;
  readonly commitSha: string;
  readonly sourceId: string;
  readonly statementId: string;
  readonly lines?: readonly number[];
}

export const sourceExcerptOperation = defineOperation<SourceExcerptInput, string>("source.excerpt", (raw) =>
  raw !== null && typeof raw === "object" && "content" in raw && typeof raw.content === "string" ? raw.content : "",
);

export interface FileSourceReadInput {
  readonly id: string;
  readonly lineStart: number;
  readonly lineEnd?: number;
  readonly columnStart?: number;
}

const fileSourceReply = z.object({
  status: z.enum(["found", "missing", "binary", "too_large"]),
  id: z.string().optional(),
  path: z.string().optional(),
  language: z.string().nullable().optional(),
  bytes: z.number().optional(),
  limitBytes: z.number().optional(),
  commitSha: z.string().optional(),
  digest: z.string().optional(),
  reason: z.string().optional(),
  lineStart: z.number().optional(),
  lineEnd: z.number().nullable().optional(),
  totalLines: z.number().optional(),
  text: z.string().optional(),
  truncated: z.boolean().optional(),
  continuation: z.object({ lineStart: z.number(), columnStart: z.number().optional() }).optional(),
});
export type FileSourceResponse = z.infer<typeof fileSourceReply>;
export const fileSourceReadOperation = defineOperation<FileSourceReadInput, FileSourceResponse>(
  "file-source.read",
  (raw) => fileSourceReply.safeParse(raw).data ?? { status: "missing" },
);
