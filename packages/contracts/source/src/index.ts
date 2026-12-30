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

function sourceKind(data: Record<string, unknown>, root: string | undefined) {
  const kind = data.kind ?? "git-repo";
  if (kind !== "git-repo" && kind !== "directory") throw new Error("Invalid source.kind");
  if (root && (kind !== "git-repo" || ["path", "commitSha", "repository"].some((key) => key in data)))
    throw new Error("Invalid source: expected Git revision and optional include/exclude filters");
  return kind;
}
export function sourceInput(
  raw: unknown,
  root: string | undefined,
  stringValue: (value: unknown, field: string) => string,
  listValue: (value: unknown, field: string) => string[],
): SourceSelection & { kind: "git-repo" | "directory"; path: string; commitSha?: string; repository?: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Invalid source");
  const data = raw as Record<string, unknown>;
  const kind = sourceKind(data, root);
  const strings = Object.fromEntries(
    ["revision", "commitSha", "repository"].flatMap((field) =>
      data[field] === undefined ? [] : [[field, stringValue(data[field], field)]],
    ),
  );
  const lists = Object.fromEntries(
    ["include", "exclude"].flatMap((field) =>
      data[field] === undefined ? [] : [[field, listValue(data[field], field)]],
    ),
  );
  return { kind, path: root ?? stringValue(data.path, "path"), ...strings, ...lists };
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

export function sourceLineRange(start: unknown, end: unknown): number[] | undefined {
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start >= 200)
    return undefined;
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
export function evidenceLines(note: unknown, start: unknown, end: unknown): number[] | undefined {
  if (typeof note !== "string" || !/^\d+(?:[-–]\d+)?(?:,\s*\d+(?:[-–]\d+)?)*$/.test(note))
    return sourceLineRange(start, end);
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
