import { proposedStatementName } from "@madarch/contract-graph";

type IntakeEvidence = Readonly<{
  source?: string;
  path?: string;
  commitSha?: string;
  lineStart?: number;
  lineEnd?: number;
  digest?: string;
  verifiedAt?: string;
}>;

type Intake = {
  requestId: string;
  language: string;
  author: string;
  text: string;
  sourceId: string;
  evidence: IntakeEvidence;
  validFrom: string;
  fragmentField?: string;
  fragmentId?: string;
  fragmentDigest?: string;
};

async function proposal({
  author,
  language,
  text,
  sourceId,
  evidence,
  fragmentField,
  fragmentId,
  fragmentDigest,
}: Intake) {
  const { path, commitSha, lineStart, lineEnd, digest: evidenceDigest } = evidence;
  const locator = [sourceId, path, commitSha, lineStart, lineEnd, evidenceDigest];
  const anchor = fragmentField ? [fragmentField, fragmentId ?? fragmentField, fragmentDigest ?? null] : undefined;
  const payload = JSON.stringify(anchor ? [text, locator, anchor] : [text, locator]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    name: proposedStatementName(text, digest),
    page: "fill",
    section: null,
    order: 0,
    text,
    language,
    author,
    authorKind: "agent",
    availability: "available",
    support: "supported",
    acceptance: "proposed",
    freshness: "fresh",
    staleReason: null,
    ...(fragmentField
      ? {
          fragmentField,
          fragmentId: fragmentId ?? fragmentField,
          ...(fragmentDigest ? { fragmentDigest } : {}),
        }
      : {}),
  };
}

type StatementBinding = { target: string; field: string; id: string };

export async function prepareProposedStatement(input: Intake, label: string, binding?: StatementBinding) {
  const { fragmentField, fragmentId, fragmentDigest, ...fields } = await proposal(input);
  const ref = `@local:${label}:statement`;
  return {
    ref,
    writes: [
      { type: "statement", action: "create", label, input: fields, ...(binding && { binding }) },
      {
        type: "statement",
        action: "relation.link",
        input: {
          relationType: "grounded-in",
          fromId: ref,
          toId: input.sourceId,
          evidence: input.evidence,
          validFrom: input.validFrom,
          fillMode: "agent",
        },
      },
    ] as const,
    fragment: { fragmentField, fragmentId, fragmentDigest },
  };
}
