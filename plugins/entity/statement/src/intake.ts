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
  requestId,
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
    requestId,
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

function committed(value: unknown) {
  if (!object(value) || value["outcome"] !== "committed") throw new Error("Evidence write rejected");
  return value["value"];
}

export async function groundProposedStatement(invoke: Operations["invoke"], input: Intake, signal: AbortSignal) {
  const value = committed(await invoke("statement.upsert", await proposal(input), signal));
  const entity = object(value) && value["entity"];
  const id = object(entity) && entity["id"];
  if (typeof id !== "string") throw new Error("Statement write did not return an ID");
  committed(
    await invoke(
      "statement.relation.link",
      {
        requestId: `${input.requestId}:source`,
        relationType: "grounded-in",
        fromId: id,
        toId: input.sourceId,
        evidence: input.evidence,
        validFrom: input.validFrom,
        fillMode: "agent",
      },
      signal,
    ),
  );
  return id;
}
