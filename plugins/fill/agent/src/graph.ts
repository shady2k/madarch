import type { FillIntent, FillProducerInput } from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import { nonempty, parseProposal, positiveInt, record, type Row } from "./validate.ts";

const toArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const SOURCE_TEXT_FIELDS = new Set(["content", "code"]);

function visibleOwners(ops: Operations) {
  const names = ops.list();
  const allowed = new Set(names);
  return names
    .filter((name) => name.endsWith(".upsert"))
    .flatMap((name) => {
      const prefix = name.slice(0, -7);
      const kind = ops.describe(name)?.entityKind;
      const operation = `${prefix}.schema`;
      return kind && allowed.has(operation) ? [{ kind, prefix, operation }] : [];
    });
}

export async function discover(ops: Operations, signal: AbortSignal) {
  const observed = record(await ops.invoke("graph.schema", {}, signal));
  const counts = new Map(toArray(observed.types).map((value) => [record(value).type, record(value).count]));
  const kinds = [];
  for (const { kind, prefix, operation } of visibleOwners(ops)) {
    signal.throwIfAborted();
    const schema = record(await ops.invoke(operation, {}, signal));
    if (schema.kind === kind) kinds.push({ kind, schema, observedCount: counts.get(prefix) ?? 0 });
  }
  return { kinds, observed };
}

const digestOf = async (text: string) => {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const isAbs = (value: string) => /^([\\/]|[a-zA-Z]:[\\/])/.test(value);
function canonicalBase(rawPath: string): string | undefined {
  const full = isAbs(rawPath) ? rawPath : `${process.cwd()}/${rawPath}`;
  const segments: string[] = [];
  for (const seg of full.split(/[\\/]/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") segments.pop();
    else segments.push(seg);
  }
  return segments.at(-1);
}

const sourceName = (input: FillProducerInput) => input.source.repository ?? canonicalBase(input.source.path);
const matchesRevision = (commit: string, expected?: string) => expected === undefined || commit === expected;
const quoted = (row: Row, lineEnd: number): row is Row & { text: string } =>
  row.status === "found" &&
  row.lineEnd === lineEnd &&
  typeof row.field === "string" &&
  SOURCE_TEXT_FIELDS.has(row.field) &&
  nonempty(row.text);

function sourceLocation(node: Row) {
  const evidence = record(node.evidence);
  const fields = record(node.fields);
  const path = evidence.path ?? fields.path;
  const sourceLineStart = fields.sourceLineStart ?? evidence.lineStart;
  return {
    path,
    sourceLineStart,
    source: evidence.source,
    commitSha: evidence.commitSha,
    fillMode: fields.fillMode,
  };
}

function reference(node: Row, input: FillProducerInput) {
  const { path, sourceLineStart, source, commitSha, fillMode } = sourceLocation(node);
  if (fillMode !== "deterministic") return undefined;
  if (!nonempty(path) || !nonempty(commitSha) || !nonempty(source) || source !== sourceName(input)) return undefined;
  if (!matchesRevision(commitSha, input.source.commitSha) || !positiveInt(sourceLineStart)) return undefined;
  return { source, path, commitSha, offset: sourceLineStart - 1 };
}

export async function verify(
  ops: Operations,
  inventory: Awaited<ReturnType<typeof discover>>,
  proposal: unknown,
  input: FillProducerInput,
  now: () => string,
  signal: AbortSignal,
): Promise<FillIntent | undefined> {
  const parsed = parseProposal(proposal, (kind) => inventory.kinds.some((item) => item.kind === kind));
  if (!parsed) return undefined;
  const { fact, citation } = parsed;
  const { id, lineStart, lineEnd } = citation;
  const node = record(await ops.invoke("graph.show", { id, include: ["fields", "evidence"] }, signal));
  const ref = reference(node, input);
  if (!ref) return undefined;
  const excerpt = record(await ops.invoke("graph.text", { id, lineStart, lineEnd }, signal));
  if (!quoted(excerpt, lineEnd)) return undefined;
  const verifiedAt = input.verifiedAt ?? now();
  return {
    ...fact,
    validFrom: input.validFrom ?? verifiedAt,
    evidence: {
      source: ref.source,
      path: ref.path,
      commitSha: ref.commitSha,
      verifiedAt,
      lineStart: lineStart + ref.offset,
      lineEnd: lineEnd + ref.offset,
      digest: await digestOf(excerpt.text),
    },
  };
}
