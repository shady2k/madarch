import type { FillEntityIntent, FillIntent, FillProducerInput, FillRelationIntent } from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";

type Row = Readonly<Record<string, unknown>>;
const record = (value: unknown): Row =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
export const readNames = ["graph.schema", "graph.search", "graph.show", "graph.text"] as const;

export type Proposal = {
  readonly fact: Omit<FillEntityIntent, "evidence" | "validFrom"> | Omit<FillRelationIntent, "evidence" | "validFrom">;
  readonly citation: { readonly id: string; readonly lineStart: number; readonly lineEnd: number };
};

const toArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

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

type Citation = Proposal["citation"];
const validCitation = ({ id, lineStart, lineEnd }: Citation) =>
  typeof id === "string" &&
  Number.isSafeInteger(lineStart) &&
  Number.isSafeInteger(lineEnd) &&
  lineStart >= 1 &&
  lineEnd >= lineStart &&
  lineEnd - lineStart < 100;
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const sourceName = (input: FillProducerInput) =>
  input.source.repository ?? input.source.path.split(/[\\/]/).filter(Boolean).at(-1);
const matchesRevision = (commit: string, expected?: string) => expected === undefined || commit === expected;
const positiveLine = (line: unknown): line is number =>
  typeof line === "number" && Number.isSafeInteger(line) && line > 0;
const quoted = (row: Row, lineEnd: number): row is Row & { text: string } =>
  row.status === "found" && row.lineEnd === lineEnd && nonempty(row.text);

function sourceLocation(node: Row) {
  const evidence = record(node.evidence);
  const fields = record(node.fields);
  const path = evidence.path ?? fields.path;
  const sourceLineStart = fields.sourceLineStart ?? evidence.lineStart;
  return { path, sourceLineStart, source: evidence.source, commitSha: evidence.commitSha };
}

function reference(node: Row, input: FillProducerInput) {
  const { path, sourceLineStart, source, commitSha } = sourceLocation(node);
  if (!nonempty(path) || !nonempty(commitSha) || !nonempty(source) || source !== sourceName(input)) return undefined;
  if (!matchesRevision(commitSha, input.source.commitSha) || !positiveLine(sourceLineStart)) return undefined;
  return { source, path, commitSha, offset: sourceLineStart - 1 };
}

function supported(fact: Proposal["fact"], inventory: Awaited<ReturnType<typeof discover>>): boolean {
  const accepts = (kind: string) => inventory.kinds.some((item) => item.kind === kind);
  return fact.intent === "entity" ? accepts(fact.entityKind) : accepts(fact.fromKind) && accepts(fact.toKind);
}

export async function verify(
  ops: Operations,
  inventory: Awaited<ReturnType<typeof discover>>,
  proposal: Proposal,
  input: FillProducerInput,
  now: () => string,
  signal: AbortSignal,
): Promise<FillIntent | undefined> {
  const { fact, citation } = proposal;
  if (!supported(fact, inventory) || !validCitation(citation)) return undefined;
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
