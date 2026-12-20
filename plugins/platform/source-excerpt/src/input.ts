import { includesSourcePath } from "@madarch/contract-source";

export function excerptInput(input: unknown) {
  const { path, commitSha, statementId, sourceId, lineStart, lineEnd, lines } = excerptRecord(input);
  if (typeof path !== "string" || !validExcerptPath(path)) throw new Error("Invalid path");
  if (typeof commitSha !== "string" || !/^[0-9a-f]{7,40}$/i.test(commitSha)) throw new Error("Invalid commitSha");
  if (typeof statementId !== "string" || typeof sourceId !== "string") throw new Error("Invalid evidence reference");
  return {
    path,
    commitSha: commitSha.toLowerCase(),
    statementId,
    sourceId,
    lines: excerptLines(lines, lineStart, lineEnd),
  };
}
function excerptRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid input");
  return input as Record<string, unknown>;
}
function validExcerptPath(path: string): boolean {
  return (
    !/[\\\0*?[\]]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..") &&
    includesSourcePath(path, {})
  );
}
const lineNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function excerptLines(lines: unknown, start: unknown, end: unknown): number[] {
  return lines === undefined ? range(start, end) : sparse(lines);
}
function sparse(lines: unknown): number[] {
  if (!Array.isArray(lines) || !lines.length || lines.length > 200 || !lines.every(lineNumber))
    throw new Error("Invalid lines");
  return [...new Set(lines)].sort((a, b) => a - b);
}
function range(start: unknown, end: unknown): number[] {
  const first = start ?? 1;
  const last = end ?? first;
  if (!lineNumber(first) || !lineNumber(last) || last < first || last - first >= 200)
    throw new Error("Invalid line range");
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}
