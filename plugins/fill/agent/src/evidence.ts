import type { FillAgentProposal, FillIntent, FillProducerInput } from "@madarch/contract-fill";
import { nonempty, positiveInt, record, type Row } from "./validate.ts";

const SOURCE_TEXT_FIELDS = new Set(["content", "code"]);

const digestOf = async (text: string): Promise<string> => {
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
  return {
    path: evidence.path ?? fields.path,
    sourceLineStart: fields.sourceLineStart ?? evidence.lineStart,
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

export async function verifyEvidence(
  proposal: FillAgentProposal,
  node: Row,
  excerpt: Row,
  input: FillProducerInput,
  verifiedAt: string,
): Promise<FillIntent | undefined> {
  const ref = reference(node, input);
  if (!ref) return undefined;
  if (!quoted(excerpt, proposal.citation.lineEnd)) return undefined;
  return {
    ...proposal.fact,
    validFrom: input.validFrom ?? verifiedAt,
    evidence: {
      sourceId: typeof excerpt.id === "string" ? excerpt.id : proposal.citation.id,
      source: ref.source,
      path: ref.path,
      commitSha: ref.commitSha,
      verifiedAt,
      lineStart: proposal.citation.lineStart + ref.offset,
      lineEnd: proposal.citation.lineEnd + ref.offset,
      digest: await digestOf(excerpt.text),
    },
  };
}
