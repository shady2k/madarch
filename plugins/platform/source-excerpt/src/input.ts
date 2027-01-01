import type { OperationSpec } from "@madarch/contract-operations";
import { includesSourcePath, sourceLineRange } from "@madarch/contract-source";
export function excerptInput(input: Parameters<OperationSpec["handler"]>[0]) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid input");
  return { ...excerptLocation(input), ...excerptReference(input), lines: selectedLines(input) };
}
function excerptLocation(input: object) {
  const path = "path" in input ? input.path : undefined;
  if (typeof path !== "string" || !validExcerptPath(path)) throw new Error("Invalid path");
  const commitSha = "commitSha" in input ? input.commitSha : undefined;
  if (typeof commitSha !== "string" || !/^[0-9a-f]{7,40}$/i.test(commitSha)) throw new Error("Invalid commitSha");
  return { path, commitSha: commitSha.toLowerCase() };
}
function excerptReference(input: object) {
  if (!("statementId" in input) || typeof input.statementId !== "string") throw new Error("Invalid evidence reference");
  if (!("sourceId" in input) || typeof input.sourceId !== "string") throw new Error("Invalid evidence reference");
  return { statementId: input.statementId, sourceId: input.sourceId };
}
function selectedLines(input: object) {
  const lines = "lines" in input ? input.lines : undefined;
  if (lines !== undefined) {
    if (!Array.isArray(lines) || !lines.length || lines.length > 200 || !lines.every(lineNumber))
      throw new Error("Invalid lines");
    return [...new Set(lines)].sort((a, b) => a - b);
  }
  return excerptRange(input);
}
function excerptRange(input: object) {
  const start = "lineStart" in input ? input.lineStart : undefined;
  const end = "lineEnd" in input ? input.lineEnd : undefined;
  if ([start, end].every((value) => value === undefined)) return undefined;
  const first = start ?? 1;
  const last = end ?? start;
  if (typeof first !== "number" || typeof last !== "number") throw new Error("Invalid line range");
  return requiredRange(first, last);
}
export function validExcerptPath(path: string): boolean {
  return (
    !/[\\\0*?[\]]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..") &&
    includesSourcePath(path, {})
  );
}
const lineNumber = (value: Parameters<OperationSpec["handler"]>[0]): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function requiredRange(first: number, last: number) {
  const range = sourceLineRange(first, last);
  if (!range) throw new Error("Invalid line range");
  return range;
}
