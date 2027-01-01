import {
  graphOperation,
  graphWriteInput,
  type GraphWriteEnvelope,
  type GraphWriteReceipt,
} from "@madarch/contract-graph/operations";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ApplyOutcome, Graph, GraphRow, GraphValue, GraphWriteResult, Scope } from "@madarch/contract-graph";
import {
  readOperationErrorCode,
  readOperationValidationIssues,
  readRollbackValidation,
  type EntityWriteAction,
  type EntityWritePrimitive,
  type OperationContext,
  type OperationSpec,
} from "@madarch/contract-operations";
import {
  EvidenceReferenceError,
  graphObject,
  resolveEvidenceInput,
  writtenEntity,
  type LocalEntities,
} from "./evidence-references.ts";
import { groundedEntries } from "./grounded-create.ts";
import { writeSchema } from "./graph-operations.operation-schemas.ts";

type Input = Extract<GraphWriteEnvelope, { writes: unknown }>;
type Entry = Input["writes"][number];

const exampleStatement = "After saving a change, show its receipt.";
const exampleQuote = "@local:source:quote";
const exampleProof = "@local:proof:statement";
const exampleCard = "@local:card:requirement";
const groundedRequirementWrites: readonly Entry[] = [
  {
    type: "quote",
    action: "create",
    label: "source",
    input: { text: "I need a receipt when I save a change.", author: "Example user", context: "Interview" },
  },
  {
    type: "statement",
    action: "create",
    label: "proof",
    binding: { target: "card", field: "statement", id: "statement" },
    input: {
      name: "receipt-requirement-evidence",
      page: "requirements",
      order: 0,
      text: exampleStatement,
      language: "en",
      author: "Example agent",
      authorKind: "agent",
      availability: "available",
      support: "unverified",
      acceptance: "proposed",
      freshness: "fresh",
    },
  },
  {
    type: "statement",
    action: "relation.link",
    input: { fromId: exampleProof, toId: exampleQuote, relationType: "grounded-in", evidence: "quote" },
  },
  {
    type: "requirement",
    action: "create",
    label: "card",
    input: { identifier: "FR-001", statement: exampleStatement, status: "draft", evidence: exampleProof },
  },
  {
    type: "requirement",
    action: "relation.link",
    input: { fromId: exampleCard, toId: exampleProof, relationType: "has-statement", evidence: exampleProof },
  },
];

export function groundedRequirementExample(context: OperationContext, visible: ReadonlySet<string>): Input | undefined {
  const audit = context.audit;
  if (audit?.actor.kind !== "agent" || (audit.via !== "cli" && audit.via !== "mcp")) return undefined;
  const writes = groundedRequirementWrites;
  const allowed = writes.every(({ type, action }) => visible.has(type) && context.canPlanEntityWrite?.(type, action));
  return allowed ? { key: "receipt-requirement-example", writes: structuredClone(writes) } : undefined;
}
const asObject = (value: GraphValue | undefined): GraphRow => graphObject(value) ?? {};
const problem = (code: string, path: string, reason: string, nextAction: string, expected?: string) => ({
  code,
  path,
  reason,
  nextAction,
  ...(expected !== undefined && { expected }),
});
type Problem = ReturnType<typeof problem>;
const refused = (problems: Problem[]) => ({ outcome: "rolled_back", written: false, problems }) as const;

function canonical(input: GraphValue | undefined): string {
  if (Array.isArray(input)) return `[${input.map(canonical).join(",")}]`;
  if (!input || typeof input !== "object") return JSON.stringify(input);
  return `{${Object.keys(input)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(input[key])}`)
    .join(",")}}`;
}

const proposedFields = ({ input, action }: Entry) => {
  const value = asObject(input);
  return action === "update" ? asObject(value["patch"]) : value;
};
const isProposedStatement = (entry: Entry) =>
  entry.type === "statement" && entry.action === "create" && asObject(entry.input)["acceptance"] === "proposed";

async function bindingInput(entry: Entry, writes: readonly Entry[], backend: Graph) {
  const { binding, label } = entry;
  if (!binding) return {};
  const target = writes.find((write) => write.label === binding.target && entityLabelAction(write.action));
  if (!label || !target || !isProposedStatement(entry)) return;
  const linked = writes.some(({ action, input }) => {
    const link = asObject(input);
    return (
      action === "relation.link" &&
      link["relationType"] === "has-statement" &&
      link["fromId"] === `@local:${binding.target}:${target.type}` &&
      link["toId"] === `@local:${label}:statement`
    );
  });
  if (!linked) return;
  const fields = proposedFields(target);
  const digest = await backend.digestNewBinding?.({ ...fields, entityType: target.type }, binding.field, binding.id);
  if (!digest) return;
  return { fragmentField: binding.field, fragmentId: binding.id, fragmentDigest: digest };
}

function issuesFor(error: object | null, path: string): Problem[] {
  if (error instanceof EvidenceReferenceError)
    return [
      problem(
        error.code,
        path,
        "The batch reference could not be resolved.",
        "Use a matching label from an earlier write.",
      ),
    ];
  const issues = readOperationValidationIssues(error);
  return (
    issues?.map((issue) =>
      problem(issue.code, `${path}${issue.path === "/" ? "" : issue.path}`, issue.message, issue.fix, issue.expected),
    ) ?? [
      problem(
        readOperationErrorCode(error) ?? "invalid_input",
        path,
        "Input does not match the registered schema or write policy.",
        "Inspect the type schema and correct the input.",
      ),
    ]
  );
}

const managedFields = [
  "requestId",
  "approval",
  "fragmentDigest",
  "fragmentField",
  "fragmentId",
  "fragmentStepId",
  "fragmentRefs",
];
function reservedFields(data: GraphRow, path: string) {
  return managedFields
    .filter((key) => Object.hasOwn(data, key))
    .map((key) => problem("server_managed", `${path}/${key}`, "This field is server managed.", "Remove the field."));
}
const entityLabelAction = (action: EntityWriteAction) => action === "create" || action === "update";

const validVersion = (value: GraphValue | undefined) => Number.isSafeInteger(value) && Number(value) > 0;
const versioned = (action: EntityWriteAction) => action === "update" || action === "confirm";
const humanWeb = ({ audit, runPrincipal }: OperationContext) =>
  !runPrincipal && audit?.actor.kind === "user" && audit.via === "web" && !audit.causedBy;

function supportsRelation(entry: Entry, writes: readonly Entry[]) {
  if (!entry.label) return false;
  const reference = `@local:${entry.label}:statement`;
  const links = writes.filter(({ action }) => action === "relation.link");
  const grounded = links.some(({ type, input }) => {
    const link = asObject(input);
    return type === "statement" && link["relationType"] === "grounded-in" && link["fromId"] === reference;
  });
  return (
    grounded &&
    links.some(({ input }) => {
      const link = asObject(input);
      const relationType = link["relationType"];
      return (
        typeof relationType === "string" &&
        !["grounded-in", "has-statement"].includes(relationType) &&
        link["evidence"] === reference
      );
    })
  );
}

function preconditions(entry: Entry, input: GraphRow, path: string, writes: readonly Entry[]) {
  if (versioned(entry.action) && !validVersion(input["expectedVersion"]))
    return [
      problem(
        "expected_version_required",
        `${path}/input/expectedVersion`,
        "This action requires a version precondition.",
        "Read the entity and supply its version.",
      ),
    ];
  if (entry.action !== "update" && entry.fragments !== undefined)
    return [
      problem(
        "unexpected_precondition",
        `${path}/fragments`,
        "Only updates accept fragment preconditions.",
        "Remove fragments from this entry.",
      ),
    ];
  if (isProposedStatement(entry) && !entry.binding && !supportsRelation(entry, writes))
    return [
      problem(
        "binding_required",
        `${path}/binding`,
        "Creating a statement requires a new binding.",
        "Specify the labeled target, field and fragment ID.",
      ),
    ];
  return [];
}
function previewPayload(input: GraphRow) {
  return {
    ...input,
    ...Object.fromEntries(
      ["id", "fromId", "toId", "ownerId"].flatMap((key) => {
        const value = input[key];
        return typeof value === "string" && value.startsWith("@local:") ? [[key, "local-placeholder"]] : [];
      }),
    ),
  };
}
type Planned = Pick<Entry, "type" | "action"> & {
  path: string;
  payload: GraphRow;
  label: Entry["label"];
  fragments: Entry["fragments"];
  referenceFields?: readonly string[];
};
async function planEntry(
  entry: Entry,
  path: string,
  writes: readonly Entry[],
  context: OperationContext,
  backend: Graph,
) {
  const { type, action, input: raw } = entry;
  if (action === "confirm" && !humanWeb(context))
    return {
      problems: [
        problem("forbidden", path, "Confirmation requires a direct human web session.", "Confirm in the web UI."),
      ],
    };
  const primitive = context.resolveEntityWrite?.(type, action);
  if (!primitive)
    return {
      problems: [
        problem(
          "write_unavailable",
          path,
          "The type or action is unavailable to this caller.",
          "Check enabled types and write permissions.",
        ),
      ],
    };
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return {
      problems: [problem("invalid_input", `${path}/input`, "Expected an object.", "Supply an entity payload object.")],
    };
  return buildPlan(entry, asObject(raw), path, writes, primitive.parse, backend);
}
async function buildPlan(
  entry: Entry,
  input: GraphRow,
  path: string,
  writes: readonly Entry[],
  parse: EntityWritePrimitive["parse"],
  backend: Graph,
) {
  const { type, action, label, fragments } = entry;
  const problems = [
    ...reservedFields(input, `${path}/input`),
    ...reservedFields(asObject(input["patch"]), `${path}/input/patch`),
    ...preconditions(entry, input, path, writes),
  ];
  const anchor = await bindingInput(entry, writes, backend);
  if (!anchor)
    problems.push(
      problem(
        "invalid_binding",
        `${path}/binding`,
        "The binding does not name a declared fragment and its link.",
        "Add the labeled fragment write and a has-statement link.",
      ),
    );
  const payload = { ...input, ...anchor, requestId: crypto.randomUUID() };
  try {
    parse(previewPayload(payload));
  } catch (error) {
    problems.push(...issuesFor(typeof error === "object" ? error : null, `${path}/input`));
  }
  const planned: Planned = { type, action, path, payload, label, fragments };
  return problems.length ? { problems } : { planned };
}
async function plan({ writes }: Input, context: OperationContext, backend: Graph, problems: Problem[]) {
  const planned: Planned[] = [];
  const labels = new Set<string>();
  for (const [index, entry] of writes.entries()) {
    const { label, action } = entry;
    const path = `/writes/${String(index)}`;
    if (label !== undefined && (labels.has(label) || !entityLabelAction(action))) {
      problems.push(
        problem(
          "invalid_label",
          `${path}/label`,
          "Only entity writes can declare a unique label.",
          "Choose a unique entity label.",
        ),
      );
      continue;
    }
    if (label !== undefined) labels.add(label);
    const result = await planEntry(entry, path, writes, context, backend);
    if (result.problems) problems.push(...result.problems);
    else planned.push(result.planned);
  }
  return planned;
}

const updateTarget = z.object({ id: z.string().min(1), patch: z.looseObject({}) });

type UpdateTarget = z.infer<typeof updateTarget>;
async function checkFragments(
  write: Planned,
  { id, patch }: UpdateTarget,
  backend: Graph,
  scope: Scope,
  signal: AbortSignal,
) {
  const current = (await backend.fragmentDigests?.(scope, { id, type: write.type }, Object.keys(patch), signal)) ?? [];
  const provided = write.fragments ?? [];
  const byFragment = new Map(provided.map((entry) => [JSON.stringify([entry.field, entry.id]), entry.digest]));
  const stale = current.some(({ field, id, digest }) => byFragment.get(JSON.stringify([field, id])) !== digest);
  const correctCount = current.length === provided.length && byFragment.size === provided.length;
  if (correctCount && !stale) return [];
  return [
    problem(
      "fragment_conflict",
      `${write.path}/fragments`,
      "A fragment precondition is missing, stale, or does not match the target.",
      "Read the current field with madarch cat <id> --field <field> --json and retry with its fragments.",
    ),
  ];
}

function resolveWriteOutcome(write: Planned, result: ApplyOutcome) {
  return result.outcome === "committed"
    ? { entity: writtenEntity(result), result: itemResult(write, result) }
    : { problems: refusalFor(result, `${write.path}/input`) };
}

async function executeWrite(
  write: Planned,
  context: OperationContext,
  entities: LocalEntities,
  backend: Graph,
  scope: Scope,
  signal: AbortSignal,
) {
  const { type, action, path, payload } = write;
  const primitive = context.resolveEntityWrite?.(type, action);
  if (!primitive) throw new Error("Write permission changed");
  try {
    const input = primitive.parse(resolveEvidenceInput(payload, entities, write.referenceFields ?? []));
    if (action === "update") {
      const target = updateTarget.parse(input);
      const conflicts = await checkFragments(write, target, backend, scope, signal);
      if (conflicts.length) return { problems: conflicts };
    }
    const result = (await primitive.write(input, context)) as ApplyOutcome;
    return resolveWriteOutcome(write, result);
  } catch (error) {
    return { problems: issuesFor(typeof error === "object" ? error : null, `${path}/input`) };
  }
}

function refusalFor(result: ApplyOutcome, path: string): Problem[] {
  const validation = readRollbackValidation(result);
  if (validation)
    return [
      problem(validation.code, `${path}${validation.path}`, validation.message, validation.fix, validation.expected),
    ];
  if (result.gaps?.length)
    return result.gaps.map((gap) =>
      problem(gap.code, path, "Evidence or graph constraints are not satisfied.", gap.fix),
    );
  if (result.conflict)
    return [
      problem(
        `${result.conflict}_conflict`,
        path,
        "The write precondition did not match.",
        "Read current state, reconcile, and retry.",
      ),
    ];
  return [
    problem(
      "write_rejected",
      path,
      "The write could not be applied.",
      "Check current state and the type's prerequisites.",
    ),
  ];
}

const actionStatus = {
  create: "created",
  update: "updated",
  confirm: "confirmed",
  "relation.link": "linked",
  "relation.unlink": "unlinked",
} as const;

function resultIdentity(identity: Parameters<EntityWritePrimitive["parse"]>[0]) {
  if (!identity || typeof identity !== "object" || !("id" in identity) || !("version" in identity))
    throw new Error("Missing write result identity");
  const { id, version } = identity;
  if (typeof id !== "string" || typeof version !== "number") throw new Error("Missing write result identity");
  return { id, version };
}

function itemResult(write: Planned, result: ApplyOutcome): GraphWriteResult {
  const value = result.value;
  const { id, version } = resultIdentity(value?.entity ?? (value && "relation" in value ? value.relation : undefined));
  return {
    ...(write.label === undefined ? {} : { ref: write.label }),
    action: write.action,
    id,
    version,
    status: value?.unchanged === true ? "unchanged" : actionStatus[write.action],
  };
}

async function executeBatch(
  writes: readonly Planned[],
  context: OperationContext,
  backend: Graph,
  scope: Scope,
  signal: AbortSignal,
  problems: Problem[],
) {
  const entities = new Map<string, NonNullable<ReturnType<typeof writtenEntity>>>();
  const results: GraphWriteResult[] = [];
  for (const write of writes) {
    signal.throwIfAborted();
    const result = await executeWrite(write, context, entities, backend, scope, signal);
    if (result.problems) {
      problems.push(...result.problems);
      throw new Error("Atomic write rejected");
    }
    results.push(result.result);
    if (write.label === undefined) continue;
    if (result.entity?.entityType !== write.type) throw new Error("Missing entity for local label");
    entities.set(write.label, result.entity);
  }
  return results;
}
function finish(outcome: ApplyOutcome, problems: Problem[]): GraphWriteReceipt {
  if (outcome.outcome === "unknown") return { ...outcome, outcome: "unknown" };
  if (outcome.preview) return { outcome: "rolled_back", written: false, dryRun: true, valid: true };
  if (outcome.idempotencyConflict)
    return refused([
      problem(
        "idempotency_conflict",
        "/key",
        "The key was already committed for different input.",
        "Use the original batch or a new key.",
      ),
    ]);
  if (outcome.outcome === "committed")
    return {
      outcome: "committed",
      written: !outcome.replayed,
      replayed: !!outcome.replayed,
      results: [...(outcome.results ?? [])],
    };
  return refused(problems.length ? problems : refusalFor(outcome, "/writes"));
}

function writeIntent(input: GraphWriteEnvelope, actor: string) {
  return createHash("sha256")
    .update(
      canonical([
        actor,
        "writes" in input
          ? input.writes.map(({ fragments, ...entry }) =>
              fragments === undefined ? entry : { ...entry, fragments: [...fragments] },
            )
          : input.create,
      ]),
    )
    .digest("hex");
}

export function writeOperation(
  backend: Graph,
  access: (context: OperationContext) => { scope: Scope; signal: AbortSignal },
  referenceFields?: (type: string) => readonly string[],
): OperationSpec {
  return graphOperation.write.implement({
    description: "Create one grounded entity or atomically apply a batch of registered entity writes",
    permission: "graph.write",
    mode: "write",
    locales: { en: { title: "Write graph entities" }, ru: { title: "Записать сущности графа" } },
    inputSchema: writeSchema,
    parseInput: (raw) => graphWriteInput.parse(raw),
    async handler(input, context) {
      const problems: Problem[] = [];
      const entries = "writes" in input ? input.writes : groundedEntries(input, context, problems);
      const writes = (await plan({ ...input, writes: entries }, context, backend, problems)).map((write) =>
        referenceFields ? { ...write, referenceFields: referenceFields(write.type) } : write,
      );
      if (problems.length) return refused(problems);
      if (!backend.atomic) throw new Error("Missing graph transaction");
      const { scope, signal } = access(context);
      const intent = writeIntent(input, context.audit?.actor.id ?? context.principal.id);
      const outcome = await backend.atomic(
        scope,
        signal,
        () => executeBatch(writes, context, backend, scope, signal, problems),
        { key: input.key, intent, dryRun: input.dryRun === true },
      );
      return finish(outcome, problems);
    },
  });
}
