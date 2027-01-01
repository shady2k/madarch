import { evidenceLines, type SourceFile, type SourceProvider, type SourceSnapshot } from "@madarch/contract-source";
import { defineOperation, type OperationContext, type Operations } from "@madarch/contract-operations";
import type { RecheckInput } from "./recheck-input.ts";
import { validExcerptPath } from "./input.ts";

type Evidence = {
  path: string | undefined;
  lineStart: number | undefined;
  lineEnd: number | undefined;
  commitSha: string | undefined;
  digest: string | undefined;
};
type Edge = { sourceId: string; id: string; note: string | undefined; evidence: Evidence };
type Check = {
  edgeId: string;
  outcome: "unchanged" | "changed" | "missing" | "unavailable";
  digest?: string;
  reason?: string;
};
type RawResult = Awaited<ReturnType<Operations["invoke"]>>;
export const object = (v: RawResult): v is object => typeof v === "object" && v !== null && !Array.isArray(v);
export function sourceIdOf(raw: object): string | undefined {
  if ("redacted" in raw && raw.redacted) return undefined;
  if (!("relationType" in raw) || raw.relationType !== "grounded-in") return undefined;
  return "toId" in raw && typeof raw.toId === "string" ? raw.toId : undefined;
}
export function edgeNote(raw: object): string | undefined {
  const note = "note" in raw ? raw.note : undefined;
  return typeof note === "string" ? note : undefined;
}
function edgeOf(raw: object): Edge | undefined {
  const sourceId = sourceIdOf(raw);
  const id = "id" in raw ? raw.id : undefined;
  const evidence = "evidence" in raw ? raw.evidence : undefined;
  if (sourceId === undefined || typeof id !== "string" || !object(evidence)) return undefined;
  return { sourceId, id, note: edgeNote(raw), evidence: evidenceOf(evidence) };
}
export function evidenceOf(raw: object): Evidence {
  const path = "path" in raw ? raw.path : undefined;
  const commitSha = "commitSha" in raw ? raw.commitSha : undefined;
  const digest = "digest" in raw ? raw.digest : undefined;
  return {
    path: typeof path === "string" ? path : undefined,
    ...evidenceBounds(raw),
    commitSha: typeof commitSha === "string" ? commitSha : undefined,
    digest: typeof digest === "string" ? digest : undefined,
  };
}
function evidenceBounds(raw: object) {
  const lineStart = "lineStart" in raw ? raw.lineStart : undefined;
  const lineEnd = "lineEnd" in raw ? raw.lineEnd : undefined;
  return {
    lineStart: typeof lineStart === "number" ? lineStart : undefined,
    lineEnd: typeof lineEnd === "number" ? lineEnd : undefined,
  };
}
function collectOutgoing(item: object, out: Edge[]): void {
  if (!("outgoing" in item) || !Array.isArray(item.outgoing)) return;
  for (const raw of item.outgoing) {
    if (!object(raw)) continue;
    const edge = edgeOf(raw);
    if (edge) out.push(edge);
  }
}
function edgesOf(result: RawResult): Edge[] {
  const items = object(result) && "items" in result ? result.items : undefined;
  if (!Array.isArray(items)) return [];
  const out: Edge[] = [];
  for (const item of items) {
    if (object(item)) collectOutgoing(item, out);
  }
  return out;
}
function entityPath(file: RawResult): string | undefined {
  const entity = object(file) && "entity" in file ? file.entity : undefined;
  const path = object(entity) && "path" in entity ? entity.path : undefined;
  return typeof path === "string" ? path : undefined;
}
function sourceRestricted(deps: RawResult): boolean {
  const source = object(deps) && "source" in deps ? deps.source : undefined;
  return object(source) && "restricted" in source && Boolean(source.restricted);
}
export const getFilePath = defineOperation<{ id: string }, string | undefined>("file.get", entityPath);
const dependents = defineOperation<
  { sourceId: string },
  { readonly restricted: boolean; readonly edges: readonly Edge[] }
>("statement.dependents", (raw) => ({ restricted: sourceRestricted(raw), edges: edgesOf(raw) }));

export async function authorized(ops: Operations, r: RecheckInput, context: OperationContext) {
  const names = [getFilePath.name, dependents.name];
  const readable = context.describeWorkspaceReads?.(names);
  if (!names.every((name) => readable?.some((entry) => entry.name === name))) throw new Error("Forbidden");
  const [path, deps] = await Promise.all([
    getFilePath.call(ops, { id: r.sourceId }, context.signal),
    dependents.call(ops, { sourceId: r.sourceId }, context.signal),
  ]);
  if (deps.restricted || path === undefined || !validExcerptPath(path)) throw new Error("Forbidden");
  return { path, edges: deps.edges.filter((edge) => edge.sourceId === r.sourceId) };
}
async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const splitLines = (text: string) => text.split(/\r?\n/);
function fragment(text: string, numbers: readonly number[]): string | undefined {
  const lines = splitLines(text);
  const picked = numbers.filter((n) => n <= lines.length).map((n) => lines[n - 1] ?? "");
  return picked.length ? picked.join("\n") : undefined;
}
async function oldFile(git: SourceProvider, path: string, commit: string, signal: AbortSignal) {
  const snap = await git
    .snapshot({ revision: commit, include: [path], exactPath: path, consumers: ["recheck"] }, signal)
    .catch(() => undefined);
  signal.throwIfAborted();
  if (!snap || !matchingCommit(snap, commit)) return undefined;
  return snap.files.find((file) => file.path === path);
}
function oldLoader(git: SourceProvider, path: string, signal: AbortSignal) {
  const cache = new Map<string, Promise<SourceFile | undefined>>();
  return (commit: string) => {
    let pending = cache.get(commit);
    if (!pending) {
      pending = oldFile(git, path, commit, signal);
      cache.set(commit, pending);
    }
    return pending;
  };
}
function coordinates(edge: Edge, path: string) {
  if (edge.evidence["path"] !== path) return undefined;
  const numbers = evidenceLines(edge.note, edge.evidence["lineStart"], edge.evidence["lineEnd"]);
  return numbers?.length ? numbers : undefined;
}
function matchingCommit(snap: SourceSnapshot, requested?: string): boolean {
  const sha = snap.commitSha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) return false;
  const resolved = sha.toLowerCase();
  return requested === undefined ? true : resolved.startsWith(requested.toLowerCase());
}
export function resolvedCommit(snap: SourceSnapshot, requested?: string): string {
  const sha = snap.commitSha;
  if (typeof sha !== "string" || !matchingCommit(snap, requested)) throw new Error("Invalid source revision");
  return sha;
}
async function digestMatches(anchor: string, text: string, numbers: readonly number[], whole: string) {
  const content = fragment(text, numbers);
  if (content === undefined) return false;
  const target = anchor.toLowerCase();
  for (const candidate of [`${content}\n`, content, whole]) {
    if ((await sha256(candidate)) === target) return true;
  }
  return false;
}
async function fragmentUnchanged(
  edge: Edge,
  numbers: readonly number[],
  file: SourceFile,
  sha: string,
  loadOld: (commit: string) => Promise<SourceFile | undefined>,
): Promise<boolean | undefined> {
  const oldCommit = edge.evidence["commitSha"];
  if (typeof oldCommit !== "string" || !/^[0-9a-f]{7,40}$/i.test(oldCommit)) return undefined;
  if (sha.toLowerCase().startsWith(oldCommit.toLowerCase())) return true;
  const old = await loadOld(oldCommit);
  if (!old || old.binary) return undefined;
  return fragment(old.content, numbers) === fragment(file.content, numbers);
}
async function resolveUnchanged(
  edge: Edge,
  numbers: readonly number[],
  file: SourceFile,
  sha: string,
  loadOld: (commit: string) => Promise<SourceFile | undefined>,
): Promise<boolean> {
  const unchanged = await fragmentUnchanged(edge, numbers, file, sha, loadOld);
  if (unchanged !== undefined) return unchanged;
  const anchor = edge.evidence["digest"];
  return typeof anchor === "string" ? digestMatches(anchor, file.content, numbers, file.content) : false;
}
async function judge(
  edge: Edge,
  path: string,
  r: RecheckInput,
  file: SourceFile,
  sha: string,
  loadOld: (commit: string) => Promise<SourceFile | undefined>,
): Promise<Check> {
  const numbers = coordinates(edge, path);
  if (!numbers)
    return { edgeId: edge.id, outcome: "unavailable", reason: r.reason ?? "Evidence coordinates unavailable" };
  const content = fragment(file.content, numbers);
  if (content === undefined)
    return { edgeId: edge.id, outcome: "changed", reason: r.reason ?? "Cited fragment missing" };
  const digest = await sha256(`${content}\n`);
  const unchanged = await resolveUnchanged(edge, numbers, file, sha, loadOld);
  return unchanged
    ? { edgeId: edge.id, outcome: "unchanged", digest }
    : { edgeId: edge.id, outcome: "changed", reason: r.reason ?? "Source fragment changed" };
}
export async function buildChecks(
  git: SourceProvider,
  path: string,
  r: RecheckInput,
  edges: readonly Edge[],
  file: SourceFile | undefined,
  sha: string,
  signal: AbortSignal,
): Promise<Check[]> {
  if (!file)
    return edges.map((edge) => ({ edgeId: edge.id, outcome: "missing", reason: r.reason ?? "Source file missing" }));
  if (file.binary)
    return edges.map((edge) => ({
      edgeId: edge.id,
      outcome: "unavailable",
      reason: r.reason ?? "Source file is binary",
    }));
  const loadOld = oldLoader(git, path, signal);
  const checks: Check[] = [];
  for (const edge of edges) checks.push(await judge(edge, path, r, file, sha, loadOld));
  return checks;
}
