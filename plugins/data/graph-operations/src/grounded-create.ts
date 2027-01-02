import { createHash } from "node:crypto";
import { proposedStatementName } from "@madarch/contract-graph";
import type { GraphWriteEnvelope, GroundedWriteInput } from "@madarch/contract-graph/operations";
import type { EntitySchemaMetadata, OperationContext } from "@madarch/contract-operations";

type Entry = Extract<GraphWriteEnvelope, { writes: unknown }>["writes"][number];
type Grounding = GroundedWriteInput["create"]["grounding"];
type Problem = { code: string; path: string; reason: string; nextAction: string };
const statementRef = "@local:statement:statement";
const quoteRef = "@local:quote:quote";

function groundingSource(grounding: Exclude<Grounding, { kind: "structural" }>): {
  toId: string;
  evidence: string | Record<string, string | number>;
  writes: Entry[];
} {
  if (grounding.kind === "quote") {
    const { text, author, context } = grounding;
    return {
      toId: quoteRef,
      evidence: "quote",
      writes: [{ type: "quote", action: "create", label: "quote", input: { text, author, context } }],
    };
  }
  if (grounding.kind === "quote-ref") return { toId: grounding.id, evidence: "quote", writes: [] };
  const { id, source, path, commitSha, lineStart, lineEnd, digest } = grounding;
  return {
    toId: id,
    evidence: { source, path, commitSha, lineStart, lineEnd, digest },
    writes: [],
  };
}

const plainField = ({ kind }: { kind: string }) => kind !== "step-list" && kind !== "text-list";
export const plainGroundableFields = (schema: EntitySchemaMetadata | undefined) =>
  (schema?.grounding?.blocks ?? []).filter(plainField);
export const groundableFields = (type: string, context: OperationContext) =>
  plainGroundableFields(context.visibleEntitySchemas?.().get(type));

export function createGrounding(schema: EntitySchemaMetadata | undefined) {
  if (schema?.structuralGrounding) return { kind: "structural" } as const;
  const fields = schema?.grounding?.blocks?.filter(({ kind }) => kind === "field").map(({ field }) => field) ?? [];
  return fields.length ? ({ kind: "text", fields } as const) : undefined;
}

function binding({ field, input }: GroundedWriteInput["create"], method: CreateGrounding) {
  const fields = method?.kind === "text" ? method.fields : [];
  const candidates = fields.flatMap((key) => {
    const text = input[key];
    return typeof text === "string" && text.trim() ? [[key, text] as const] : [];
  });
  if (field !== undefined) return candidates.find(([key]) => field === key);
  return candidates.length === 1 ? candidates[0] : undefined;
}

function statementSummary(input: GroundedWriteInput["create"]["input"], text: string): string {
  const title =
    [input.title, input.name, input.text, text].find(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    ) ?? text;
  return title;
}

function statement({ key, create }: GroundedWriteInput, context: OperationContext, field: string, text: string): Entry {
  const actor = context.audit?.actor;
  // The name is also the statement key, so identical titles must not collide across writes.
  const suffix = createHash("sha256")
    .update(JSON.stringify(["graph.write", actor?.id ?? context.principal.id, key]))
    .digest("hex");
  return {
    type: "statement",
    action: "create",
    label: "statement",
    binding: { target: "entity", field, id: field },
    input: {
      name: proposedStatementName(statementSummary(create.input, text), suffix),
      page: create.type,
      order: 0,
      text,
      language: create.language ?? "und",
      author: actor?.name || context.principal.id,
      authorKind: "agent",
      availability: "available",
      support: "unverified",
      acceptance: "proposed",
      freshness: "fresh",
    },
  };
}

const invalidBinding = (type: string): Problem => ({
  code: "invalid_binding",
  path: "/create/field",
  reason: "Grounded creation needs one populated groundable text field.",
  nextAction: `Supply a groundable text field in create.input and use create.field if more than one is populated. Run madarch types ${type} --json.`,
});
const managedEvidence = {
  code: "server_managed",
  path: "/create/input/evidence",
  reason: "Evidence is built from create.grounding.",
  nextAction: "Remove create.input.evidence and supply the source in create.grounding.",
};

type CreateGrounding = ReturnType<typeof createGrounding>;

function structuralEntries(
  { type, input, grounding, field, language }: GroundedWriteInput["create"],
  method: CreateGrounding,
  problems: Problem[],
): Entry[] {
  if (method?.kind !== "structural" || field !== undefined || language !== undefined) {
    problems.push({
      code: "invalid_structural_grounding",
      path: "/create/grounding",
      reason: "Structural grounding requires a type that declares it and has no field or language.",
      nextAction: `Supply a verified source for the declared owner and required relations. Run madarch types ${type} --json.`,
    });
    return [];
  }
  if (Object.hasOwn(input, "ownerEvidence")) {
    problems.push({
      ...managedEvidence,
      path: "/create/input/ownerEvidence",
      nextAction: "Remove create.input.ownerEvidence and supply the source in create.grounding.",
    });
    return [];
  }
  return [{ type, action: "create", label: "entity", input: { ...input, evidence: grounding } }];
}

const structuralGroundingRequired = (type: string): Problem => ({
  code: "structural_grounding_required",
  path: "/create/grounding",
  reason: "This type uses structural grounding.",
  nextAction: `Provide a verified excerpt with grounding.kind "structural". Run madarch types ${type} --json.`,
});

export function groundedEntries(
  input: GroundedWriteInput,
  context: OperationContext,
  problems: Problem[],
  schema?: EntitySchemaMetadata,
): Entry[] {
  const { type, input: fields, grounding } = input.create;
  if (Object.hasOwn(fields, "evidence")) {
    problems.push(managedEvidence);
    return [];
  }
  const method = createGrounding(schema ?? context.visibleEntitySchemas?.().get(type));
  if (grounding.kind === "structural") return structuralEntries(input.create, method, problems);
  const anchor = binding(input.create, method);
  if (!anchor) {
    problems.push(method?.kind === "structural" ? structuralGroundingRequired(type) : invalidBinding(type));
    return [];
  }
  const { toId, evidence, writes } = groundingSource(grounding);
  return [
    ...writes,
    statement(input, context, ...anchor),
    {
      type: "statement",
      action: "relation.link",
      input: { relationType: "grounded-in", fromId: statementRef, toId, evidence },
    },
    { type, action: "create", label: "entity", input: { ...fields, evidence: statementRef } },
    {
      type,
      action: "relation.link",
      input: {
        relationType: "has-statement",
        fromId: `@local:entity:${type}`,
        toId: statementRef,
        evidence: statementRef,
      },
    },
  ];
}
