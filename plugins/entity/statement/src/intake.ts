import type { Operations } from "@madarch/contract-operations";
import { object } from "./sources.ts";

type Intake = {
  requestId: string;
  language: string;
  author: string;
  text: string;
  sourceId: string;
  evidence: Readonly<Record<string, unknown>>;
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
  const locator = [sourceId, ...["path", "commitSha", "lineStart", "lineEnd", "digest"].map((key) => evidence[key])];
  const anchor = fragmentField ? [fragmentField, fragmentId ?? fragmentField, fragmentDigest ?? null] : undefined;
  const payload = JSON.stringify(anchor ? [text, locator, anchor] : [text, locator]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    name: `fill-${digest}`,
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

function committed(value: unknown) {
  if (!object(value) || value["outcome"] !== "committed") throw new Error("Evidence write rejected");
  return value["value"];
}

export async function groundProposedStatement(invoke: Operations["invoke"], input: Intake, signal: AbortSignal) {
  const {
    writes: [statement, source],
    fragment,
  } = await prepareProposedStatement(input, "statement");
  const anchor = fragment.fragmentField
    ? {
        fragmentField: fragment.fragmentField,
        fragmentId: fragment.fragmentId,
        ...(fragment.fragmentDigest ? { fragmentDigest: fragment.fragmentDigest } : {}),
      }
    : {};
  const value = committed(
    await invoke("statement.upsert", { ...statement.input, ...anchor, requestId: input.requestId }, signal),
  );
  const entity = object(value) && value["entity"];
  const id = object(entity) && entity["id"];
  if (typeof id !== "string") throw new Error("Statement write did not return an ID");
  committed(
    await invoke(
      "statement.relation.link",
      { ...source.input, fromId: id, requestId: `${input.requestId}:source` },
      signal,
    ),
  );
  return id;
}
