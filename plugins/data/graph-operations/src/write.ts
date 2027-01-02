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
  readCallerValidationIssues,
  readOperationErrorCode,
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

const asObject = (value: GraphValue | undefined): GraphRow => graphObject(value) ?? {};
const problem = (code: string, path: string, reason: string, nextAction: string, expected?: string) => ({
  code,
  path,
  reason,
  nextAction,
  ...(expected !== undefined && { expected }),
});
type Problem = ReturnType<typeof problem>;
const typeGuide = (type?: string) => `Run madarch types ${type ?? "<type>"} --json.`;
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
  return { fragmentField: binding.field, fragmentId: binding.id, fragmentStepId: binding.id, fragmentDigest: digest };
}

function issuePathToPointer(raw: string): string {
  if (!raw || raw === "/" || raw === "$") return "";
  if (raw.startsWith("/")) return raw;
  if (!raw.startsWith("$")) return `/${raw}`;
  const segments: string[] = [];
  let i = 1;
  while (i < raw.length) {
    if (raw[i] === ".") {
      i += 1;
      const start = i;
      while (i < raw.length && raw[i] !== "." && raw[i] !== "[") i += 1;
      segments.push(raw.slice(start, i));
    } else if (raw[i] === "[") {
      const end = raw.indexOf("]", i);
      if (end === -1) break;
      const token = raw.slice(i + 1, end);
      i = end + 1;
      segments.push(token.startsWith('"') && token.endsWith('"') ? token.slice(1, -1) : token);
    } else {
      break;
    }
  }
  return segments.length ? `/${segments.map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}` : "";
}

function evidenceTargetProblem(code: string, path: string, type: string) {
  if (code === "statement_evidence_target_person_or_account") {
    return [
      problem(
        code,
        path,
        "Cannot ground a statement in an account or person.",
        "Create a quote entity containing the verbatim words and ground the statement in that quote instead.",
      ),
    ];
  }
  if (code === "statement_evidence_target_invalid") {
    return [
      problem(
        code,
        path,
        "Grounded-in target is not an allowed evidence source.",
        `Use a supported evidence source entity for grounded-in. ${typeGuide(type)}`,
      ),
    ];
  }
  return undefined;
}

function issuesFor(error: object | null, path: string, type: string): Problem[] {
  if (error instanceof EvidenceReferenceError)
    return [
      problem(
        error.code,
        path,
        "The batch reference could not be resolved.",
        "Use @local:<label>:<type> with a matching label from an earlier entity write.",
      ),
    ];
  const issues = readCallerValidationIssues(error);
  if (issues) {
    return issues.map((issue) =>
      problem(
        issue.code,
        `${path}${issuePathToPointer(issue.path)}`,
        issue.message,
        `${issue.fix} ${typeGuide(type)}`,
        issue.expected,
      ),
    );
  }
  const code = readOperationErrorCode(error) ?? "invalid_input";
  const specialized = evidenceTargetProblem(code, path, type);
  if (specialized) return specialized;
  return [
    problem(
      code,
      path,
      "Input does not match the registered schema or write policy.",
      `Correct the input for ${type}. ${typeGuide(type)}`,
    ),
  ];
}

export const managedFields = [
  "requestId",
  "approval",
  "fragmentDigest",
  "fragmentField",
  "fragmentId",
  "fragmentStepId",
  "fragmentRefs",
] as const;
function reservedFields(data: GraphRow, path: string) {
  return managedFields
    .filter((key) => Object.hasOwn(data, key))
    .map((key) => problem("server_managed", `${path}/${key}`, "This field is server managed.", "Remove the field."));
}
const entityLabelAction = (action: EntityWriteAction) => action === "create" || action === "update";

const validVersion = (value: GraphValue | undefined) => Number.isSafeInteger(value) && Number(value) > 0;
export const versioned = (action: EntityWriteAction) => action === "update" || action === "confirm";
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
  inputPath: string;
  payload: GraphRow;
  label: Entry["label"];
  fragments: Entry["fragments"];
  referenceFields?: readonly string[];
};
function resolveWriteParser(
  type: string,
  action: EntityWriteAction,
  context: OperationContext,
): EntityWritePrimitive["parse"] | undefined {
  const primitive = context.resolveEntityWrite?.(type, action);
  if (primitive) return primitive.parse;
  if (!context.canPlanEntityWrite?.(type, action)) return undefined;
  return context.describeEntityWrites?.(type)?.[action]?.parse;
}

async function planEntry(
  entry: Entry,
  path: string,
  inputPath: string,
  writes: readonly Entry[],
  context: OperationContext,
  backend?: Graph,
) {
  const { type, action, input: raw } = entry;
  if (action === "confirm" && !humanWeb(context))
    return {
      problems: [
        problem("forbidden", path, "Confirmation requires a direct human web session.", "Confirm in the web UI."),
      ],
    };
  const parse = resolveWriteParser(type, action, context);
  if (!parse)
    return {
      problems: [
        problem(
          "write_unavailable",
          path,
          "The type or action is unavailable to this caller.",
          `Check enabled types and write permissions. ${typeGuide(type)}`,
        ),
      ],
    };
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return {
      problems: [problem("invalid_input", inputPath, "Expected an object.", "Supply an entity payload object.")],
    };
  return buildPlan(entry, asObject(raw), path, inputPath, writes, parse, backend);
}
async function buildPlan(
  entry: Entry,
  input: GraphRow,
  path: string,
  inputPath: string,
  writes: readonly Entry[],
  parse: EntityWritePrimitive["parse"],
  backend?: Graph,
) {
  const { type, action, label, fragments } = entry;
  const problems = [
    ...reservedFields(input, inputPath),
    ...reservedFields(asObject(input["patch"]), `${inputPath}/patch`),
    ...preconditions(entry, input, path, writes),
  ];
  const anchor = backend ? await bindingInput(entry, writes, backend) : {};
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
    problems.push(...issuesFor(typeof error === "object" ? error : null, inputPath, type));
  }
  const planned: Planned = { type, action, path, inputPath, payload, label, fragments };
  return problems.length ? { problems } : { planned };
}
function entryPaths(entry: Entry, index: number, grounded: boolean): { path: string; inputPath: string } {
  if (!grounded) {
    const path = `/writes/${String(index)}`;
    return { path, inputPath: `${path}/input` };
  }
  if (entry.label === "quote") return { path: "/create/grounding", inputPath: "/create/grounding" };
  return { path: "/create", inputPath: "/create/input" };
}

async function plan(
  { writes }: Input,
  context: OperationContext,
  backend: Graph | undefined,
  problems: Problem[],
  grounded = false,
) {
  const planned: Planned[] = [];
  const labels = new Set<string>();
  for (const [index, entry] of writes.entries()) {
    const { label, action } = entry;
    const { path, inputPath } = entryPaths(entry, index, grounded);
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
    const result = await planEntry(entry, path, inputPath, writes, context, backend);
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
    : { problems: refusalFor(result, write.inputPath, write.type, write.action) };
}

async function executeWrite(
  write: Planned,
  context: OperationContext,
  entities: LocalEntities,
  backend: Graph,
  scope: Scope,
  signal: AbortSignal,
) {
  const { type, action, inputPath, payload } = write;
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
    return { problems: issuesFor(typeof error === "object" ? error : null, inputPath, type) };
  }
}

function gapProblem(
  gap: NonNullable<ApplyOutcome["gaps"]>[number],
  path: string,
  type?: string,
  action?: Entry["action"],
): Problem {
  if (gap.field?.startsWith("/")) {
    return problem(
      gap.code,
      `${path}${gap.field}`,
      gap.field === "/evidence"
        ? "The structural source could not be verified."
        : "A generated link could not be written.",
      `${gap.fix} ${typeGuide(type)}`,
    );
  }
  if (gap.code === "unverified_evidence") {
    const subject = gap.field ? ` for ${gap.field}` : "";
    const repair =
      action === "create"
        ? "Check the source in create.grounding and match its kind to the type. For batch writes, supply source-backed evidence."
        : "Supply a source-backed statement for the affected field or link. For a fragment update, read its current digest with madarch text <id> --field <field> --json.";
    return problem(
      gap.code,
      path,
      `Source-backed evidence is missing or unverified${subject}.`,
      `${repair} ${typeGuide(type)}`,
    );
  }
  if (gap.code === "stale_fragment_digest") {
    return problem(
      gap.code,
      path,
      "The statement does not match the current fragment.",
      "Read the current fragment with madarch text <id> --field <field> --json, then update the binding and retry.",
    );
  }
  return problem(gap.code, path, "A graph prerequisite is not satisfied.", `${gap.fix} ${typeGuide(type)}`);
}

function refusalFor(result: ApplyOutcome, path: string, type?: string, action?: Entry["action"]): Problem[] {
  const validation = readRollbackValidation(result);
  if (validation)
    return [
      problem(
        validation.code,
        `${path}${validation.path}`,
        validation.message,
        `${validation.fix} ${typeGuide(type)}`,
        validation.expected,
      ),
    ];
  if (result.gaps?.length) return result.gaps.map((gap) => gapProblem(gap, path, type, action));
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
      `Check the current state and the type's prerequisites. ${typeGuide(type)}`,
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
function finalProblems(outcome: ApplyOutcome, writes: readonly Planned[]) {
  if (!outcome.gaps?.length) return refusalFor(outcome, "/writes");
  return outcome.gaps.map((gap) => {
    const write = gap.field?.startsWith("/") && writes.find(({ payload }) => payload.id === gap.entityId);
    return write ? gapProblem(gap, `${write.path}/input`, write.type, write.action) : gapProblem(gap, "/writes");
  });
}

function finish(outcome: ApplyOutcome, problems: Problem[], writes: readonly Planned[]): GraphWriteReceipt {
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
  return refused(problems.length ? problems : finalProblems(outcome, writes));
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

/** The grounded envelope owns one objective even when it creates support facts and links. */
function journalObjectives(input: GraphWriteEnvelope, writes: readonly Planned[]) {
  if ("create" in input) return writes.filter((write) => write.label === "entity");
  const nodes = writes.filter(({ action }) => action === "create" || action === "update" || action === "confirm");
  const targets = nodes.length ? nodes : writes;
  return [
    ...new Map(
      targets.map((write) => [
        typeof write.payload.id === "string" ? JSON.stringify([write.type, write.payload.id]) : write.path,
        write,
      ]),
    ).values(),
  ];
}

function journalObject(context: OperationContext, write: Planned, id: string | undefined) {
  if (id) context.journalTarget?.({ kind: "object", entityType: write.type, id });
}

function prepareJournalTarget(input: GraphWriteEnvelope, writes: readonly Planned[], context: OperationContext) {
  const objectives = journalObjectives(input, writes);
  if (objectives.length > 1) context.journalTarget?.({ kind: "batch", count: objectives.length });
  const target = objectives.length === 1 ? objectives[0] : undefined;
  if (target) journalObject(context, target, typeof target.payload.id === "string" ? target.payload.id : undefined);
  return target;
}

function completeJournalTarget(
  target: Planned | undefined,
  writes: readonly Planned[],
  outcome: ApplyOutcome,
  context: OperationContext,
) {
  if (target && outcome.outcome === "committed")
    journalObject(context, target, outcome.results?.[writes.indexOf(target)]?.id);
}

export async function prepareWrite(
  input: GraphWriteEnvelope,
  context: OperationContext,
  backend?: Graph,
  referenceFields?: (type: string) => readonly string[],
  schema?: import("@madarch/contract-operations").EntitySchemaMetadata,
) {
  const problems: Problem[] = [];
  const grounded = !("writes" in input);
  const entries = "writes" in input ? input.writes : groundedEntries(input, context, problems, schema);
  const writes = (await plan({ ...input, writes: entries }, context, backend, problems, grounded)).map((write) =>
    referenceFields ? { ...write, referenceFields: referenceFields(write.type) } : write,
  );
  return { problems, writes };
}

const primaryRequestIdFor = (input: GraphWriteEnvelope, target: Planned | undefined, count: number) =>
  "create" in input && target && count > 1 && typeof target.payload.requestId === "string"
    ? target.payload.requestId
    : undefined;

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
      const { problems, writes } = await prepareWrite(input, context, backend, referenceFields);
      if (problems.length) return refused(problems);
      const target = prepareJournalTarget(input, writes, context);
      if (!backend.atomic) throw new Error("Missing graph transaction");
      const { scope, signal } = access(context);
      const intent = writeIntent(input, context.audit?.actor.id ?? context.principal.id);
      const primaryRequestId = primaryRequestIdFor(input, target, writes.length);
      const outcome = await backend.atomic(
        scope,
        signal,
        () => executeBatch(writes, context, backend, scope, signal, problems),
        { key: input.key, intent, dryRun: input.dryRun === true, ...(primaryRequestId && { primaryRequestId }) },
      );
      completeJournalTarget(target, writes, outcome, context);
      return finish(outcome, problems, writes);
    },
  });
}
