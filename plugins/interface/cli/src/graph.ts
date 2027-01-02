import { InvalidArgumentError, type Command } from "commander";
import { graphValue, type GraphRow, type GraphValue } from "@madarch/contract-graph";
import {
  graphGroundedWriteInput,
  graphOperation,
  graphTypesInput,
  graphShowInput,
  graphWriteInput,
  graphTextInput,
  graphImpactInput,
  graphNeighborsInput,
  graphBatchInput,
} from "@madarch/contract-graph/operations";
import {
  attachCallerValidationIssues,
  PublicOperationError,
  type OperationValidationIssue,
  type TypedOperation,
} from "@madarch/contract-operations";

type Invoke = <In, Out>(operation: TypedOperation<In, Out>, input: NoInfer<In>, json: boolean) => Promise<void>;
type ZodIssueLike = {
  path: PropertyKey[];
  code: string;
  message: string;
  keys?: readonly string[];
  errors?: readonly (readonly ZodIssueLike[])[];
};
type ParseResult<T> = { success: true; data: T } | { success: false; error: { issues: readonly ZodIssueLike[] } };

const CLI_SAFE_KEY_RE = /^[A-Za-z_$][A-Za-z0-9_$-]{0,63}$/;
const CLI_SENSITIVE_KEY_RE = /(password|passwd|secret|token|api[-_]?key|auth|cookie|credential)/i;

function pointerJoin(base: readonly PropertyKey[], extra?: string): string {
  const parts = extra !== undefined ? [...base, extra] : base;
  if (!parts.length) return "/";
  return `/${parts.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}

function safeCliKey(key: string): string {
  return CLI_SAFE_KEY_RE.test(key) && !CLI_SENSITIVE_KEY_RE.test(key) ? key : "<field>";
}

const GROUNDING_ALLOWED_BY_KIND: ReadonlyMap<string, readonly string[]> = new Map(
  graphGroundedWriteInput.shape.create.shape.grounding.options.map((branch) => [
    branch.shape.kind.value,
    Object.keys(branch.shape).sort(),
  ]),
);

function groundingHint(raw: unknown): string {
  if (!raw || typeof raw !== "object" || !("create" in raw)) return "";
  const create = (raw as { create?: unknown }).create;
  if (!create || typeof create !== "object" || !("grounding" in create)) return "";
  const grounding = (create as { grounding?: unknown }).grounding;
  if (!grounding || typeof grounding !== "object" || !("kind" in grounding)) return "";
  const kind = (grounding as { kind?: unknown }).kind;
  const allowed = typeof kind === "string" ? GROUNDING_ALLOWED_BY_KIND.get(kind) : undefined;
  return allowed?.length ? `; for kind="${String(kind)}", allowed fields are: ${allowed.join(", ")}` : "";
}

function pickUnionBranch(errors: readonly (readonly ZodIssueLike[])[], raw: unknown): readonly ZodIssueLike[] {
  if (raw && typeof raw === "object") {
    if ("create" in raw && errors[1]?.length) return errors[1];
    if ("writes" in raw && errors[0]?.length) return errors[0];
  }
  return errors.slice().sort((a, b) => a.length - b.length)[0] ?? [];
}

function flattenZodIssues(
  issues: readonly ZodIssueLike[],
  raw: unknown,
  fix: string,
  caller: boolean,
): OperationValidationIssue[] {
  const out: OperationValidationIssue[] = [];
  const hint = groundingHint(raw);
  for (const issue of issues) {
    if (issue.code === "invalid_union" && issue.errors?.length) {
      out.push(...flattenZodIssues(pickUnionBranch(issue.errors, raw), raw, fix, caller));
      continue;
    }
    if (issue.code === "unrecognized_keys" && issue.keys?.length) {
      const hasGroundingHint = issue.path.includes("grounding") ? hint : "";
      for (const key of issue.keys) {
        const safe = caller ? safeCliKey(key) : "<field>";
        out.push({
          path: pointerJoin(issue.path, safe),
          code: "additionalProperties",
          message: caller && safe !== "<field>" ? `unknown field "${safe}"` : "unknown field",
          fix: `${fix}${hasGroundingHint}`,
        });
      }
      continue;
    }
    out.push({
      path: pointerJoin(issue.path),
      code: issue.code,
      message: issue.message,
      fix: `${fix}${issue.path.includes("grounding") ? hint : ""}`,
    });
  }
  return out;
}

function parseWithIssues<T>(schema: { safeParse: (raw: unknown) => ParseResult<T> }, raw: unknown, fix: string): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const logIssues = flattenZodIssues(parsed.error.issues, raw, fix, false);
  const callerIssues = flattenZodIssues(parsed.error.issues, raw, fix, true);
  const error = new PublicOperationError("validation", "Invalid input", logIssues);
  attachCallerValidationIssues(error, callerIssues);
  throw error;
}
function positive(raw: string) {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new InvalidArgumentError("Expected a positive integer");
  }
  return value;
}
const commaList = (raw: string) => raw.split(",");

function lines(raw: string) {
  const match = /^(\d+)-(\d+)$/.exec(raw);
  if (!match?.[1] || !match[2]) throw new InvalidArgumentError("Expected start-end");
  const lineStart = positive(match[1]);
  const lineEnd = positive(match[2]);
  if (lineEnd < lineStart) throw new InvalidArgumentError("End must follow start");
  return { lineStart, lineEnd };
}
export function addGraphCommands(program: Command, invoke: Invoke): void {
  const command = (name: string, description: string) =>
    program.command(name).description(description).option("--json", "Write JSON to stdout");
  command("types", "List or describe enabled types (example: madarch types requirement defect)")
    .argument("[types...]")
    .option("--query <query>", "Filter by type identifier, ID prefix, or name")
    .action((types: string[], { json, query }: { json?: boolean; query?: string }) => {
      if (types.length && query !== undefined)
        throw new InvalidArgumentError("Choose one or more types or --query, not both");
      const raw =
        types.length === 1 ? { type: types[0] } : types.length > 1 ? { types } : query !== undefined ? { query } : {};
      return invoke(
        graphOperation.types,
        parseWithIssues(graphTypesInput, raw, "Run madarch types to list enabled types."),
        !!json,
      );
    });
  command("ls", "List graph types or the nodes of one type")
    .argument("[type]")
    .action((type: string | undefined, opts: { json?: boolean }) =>
      type ? invoke(graphOperation.search, { type }, !!opts.json) : invoke(graphOperation.types, {}, !!opts.json),
    );
  addSearchCommands(command, invoke);
  addWriteCommand(command, invoke);
  addNavigationCommands(command, invoke);
  addText(command, invoke);
  addBatchGet(program, invoke);
}
function parseShowOptions(raw: Parameters<typeof graphShowInput.parse>[0]) {
  const { id, include, direction, depth, limit } = parseWithIssues(
    graphShowInput,
    raw,
    "Run madarch show --help for valid options.",
  );
  return {
    id,
    ...(include !== undefined ? { include } : {}),
    ...(direction !== undefined ? { direction } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}
function parseTextOptions(raw: Parameters<typeof graphTextInput.parse>[0]) {
  const { id, field, lineStart, lineEnd, columnStart } = parseWithIssues(
    graphTextInput,
    raw,
    "Run madarch text --help for valid options.",
  );
  return {
    id,
    ...(field !== undefined ? { field } : {}),
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
    ...(columnStart !== undefined ? { columnStart } : {}),
  };
}
function parseImpactOptions(raw: Parameters<typeof graphImpactInput.parse>[0]) {
  const { id, to, direction, depth, edgeTypes, entityTypes, limit, cursor } = parseWithIssues(
    graphImpactInput,
    raw,
    "Run madarch impact --help for valid options.",
  );
  return {
    id,
    ...(to !== undefined ? { to } : {}),
    ...(direction !== undefined ? { direction } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(edgeTypes !== undefined ? { edgeTypes } : {}),
    ...(entityTypes !== undefined ? { entityTypes } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  };
}
function parseNeighborsOptions(raw: Parameters<typeof graphNeighborsInput.parse>[0]) {
  const { id, direction, relationTypes, nodeTypes, limit, cursor, evidence } = parseWithIssues(
    graphNeighborsInput,
    raw,
    "Run madarch neighbors --help for valid options.",
  );
  return {
    id,
    ...(direction !== undefined ? { direction } : {}),
    ...(relationTypes !== undefined ? { relationTypes } : {}),
    ...(nodeTypes !== undefined ? { nodeTypes } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  };
}
function addSearchCommands(command: (name: string, description: string) => Command, invoke: Invoke) {
  command("search", "Search the graph by text, type, or path")
    .alias("grep")
    .argument("[query]")
    .option("--type <type>", "Only search this type")
    .option("--limit <n>", "Maximum matches", positive)
    .option("--path <prefix>", "Only search within a repository-relative path")
    .option("--cursor <token>", "Continue the previous search")
    .action((query: string | undefined, { json, ...input }: { json?: boolean }) =>
      invoke(graphOperation.search, { ...input, ...(query !== undefined && { query }) }, !!json),
    );
  command("show", "Inspect a graph node by ID or key")
    .argument("<id>")
    .option("--include <sections>", "Comma-separated fields,edges,backlinks,evidence", (raw) => raw.split(","))
    .option("--limit <n>", "Maximum edges per section (default 25, up to 100)", positive)
    .option("--depth <n>", "Traverse 1 to 3 steps", positive)
    .option("--direction <direction>", "Traversal direction (in, out, both)")
    .action((id: string, { json, ...input }: { json?: boolean }) =>
      invoke(graphOperation.show, parseShowOptions({ id, ...input }), !!json),
    );
}
type WriteOptions = { key?: string; writes?: string; stdin?: boolean; dryRun?: boolean; json?: boolean };

function writeEnvelope(value: GraphValue, { key, stdin, dryRun }: WriteOptions) {
  const preview = dryRun ? { dryRun: true } : {};
  if (Array.isArray(value)) {
    if (!key) throw new InvalidArgumentError("--key is required when passing a JSON array of writes");
    return { key, writes: value, ...preview };
  }
  if (!stdin || value === null || typeof value !== "object")
    throw new InvalidArgumentError("--writes requires a JSON array; --stdin accepts a write object or an array");
  if (key !== undefined) throw new InvalidArgumentError("Supply key in the JSON object, not as --key");
  return { ...value, ...preview };
}

async function readWriteInput(options: WriteOptions) {
  const { stdin, writes } = options;
  if (Boolean(stdin) === (writes !== undefined))
    throw new InvalidArgumentError("Supply exactly one of --stdin and --writes");
  let value: GraphValue;
  try {
    value = graphValue.parse(JSON.parse(stdin ? await Bun.stdin.text() : (writes ?? "")));
  } catch {
    throw new InvalidArgumentError(`${stdin ? "--stdin" : "--writes"} must contain valid JSON`);
  }
  return writeEnvelope(value, options);
}

function addWriteCommand(command: (name: string, description: string) => Command, invoke: Invoke) {
  command("write", "Create one grounded entity or atomically apply a batch")
    .option("--key <key>", "Idempotency key for a JSON array of writes")
    .option("--writes <json>", "JSON array of {type, action, input} entries")
    .option("--stdin", "Read {key, create} or {key, writes} JSON from stdin (use --key for a bare array)")
    .option("--dry-run", "Validate and plan without committing")
    .addHelpText(
      "after",
      `\nUse madarch types <type> --json for input fields and a grounded write example.\n\nBatch references:\n  label: unique name on an entity create or update in this batch.\n  @local:<label>:<type>: refers to an earlier labeled entity in supported ID/evidence fields.\n  binding: {target, field, id} on a proposed statement derives its fragment digest from a labeled entity write. Include the has-statement link.\n\nExamples:\n  madarch write --stdin --json < change.json\n  madarch write --key capture-1 --dry-run --writes '[{"type":"quote","action":"create","input":{"text":"Example","author":"Reporter","context":"Interview"}}]' --json`,
    )
    .action(async (options: WriteOptions) =>
      invoke(
        graphOperation.write,
        parseWithIssues(
          graphWriteInput,
          await readWriteInput(options),
          "Run madarch types <type> --json for input fields.",
        ),
        !!options.json,
      ),
    );
}
function addText(command: (name: string, description: string) => Command, invoke: Invoke) {
  command("text", "Read a graph text field")
    .alias("cat")
    .argument("<id>")
    .option("--field <name>", "Name of the text field")
    .option("--line-start <n>", "Resume at this line", positive)
    .option("--column-start <n>", "Resume within the first line (UTF-16 units)", positive)
    .option("--lines <start-end>", "Inclusive line range", lines)
    .action(
      (
        id: string,
        opts: {
          json?: boolean;
          field?: string;
          lineStart?: number;
          columnStart?: number;
          lines?: ReturnType<typeof lines>;
        },
      ) =>
        invoke(
          graphOperation.text,
          parseTextOptions({
            id,
            ...(opts.field && { field: opts.field }),
            ...(opts.lineStart && { lineStart: opts.lineStart }),
            ...(opts.columnStart && { columnStart: opts.columnStart }),
            ...opts.lines,
          }),
          !!opts.json,
        ),
    );
}
function addNavigationCommands(command: (name: string, description: string) => Command, invoke: Invoke): void {
  command("impact", "Analyze dependencies and dependents by node ID or key")
    .argument("<id>")
    .option("--direction <direction>", "dependents, dependencies, or both (default)")
    .option("--depth <n>", "Maximum traversal depth, 1–20 (default 3, or 20 with --to)", positive)
    .option("--to <id>", "Find the shortest path to this node")
    .option("--edge-types <types>", "Comma-separated relation types to traverse", commaList)
    .option("--entity-types <types>", "Comma-separated entity types to return", commaList)
    .option("--limit <n>", "Maximum results per page, 1–100", positive)
    .option("--cursor <cursor>", "Continue with the same query and graph revision")
    .addHelpText("after", "\nExample: madarch impact api --direction dependents --depth 2 --json")
    .action((id: string, { json, ...input }: { json?: boolean }) =>
      invoke(graphOperation.impact, parseImpactOptions({ id, ...input }), !!json),
    );
  command("neighbors", "List direct graph neighbors by ID or key")
    .argument("<id>")
    .option("--direction <direction>", "Edge direction (in, out, both; default both)")
    .option("--relation-types <types>", "Comma-separated relation types", commaList)
    .option("--node-types <types>", "Comma-separated neighbor node types", commaList)
    .option("--limit <n>", "Maximum neighbors per page (default 25, up to 100)", positive)
    .option("--cursor <token>", "Continue with the same filters")
    .option("--evidence", "Include edge provenance")
    .addHelpText("after", "\nExample: madarch neighbors NODE --direction out --limit 10 --json")
    .action((id: string, { json, ...input }: { json?: boolean }) =>
      invoke(graphOperation.neighbors, parseNeighborsOptions({ id, ...input }), !!json),
    );
}
function addBatchGet(program: Command, invoke: Invoke) {
  program
    .command("batch-get", { hidden: true })
    .description("Read graph cards in request order (up to 100 IDs and 64 KiB)")
    .option("--json", "Write JSON to stdout")
    .argument("<ids...>")
    .option("--fields <names>", "Comma-separated field names to include", commaList)
    .addHelpText("after", "\nExample: madarch batch-get NODE1 NODE2 --fields name,path --json")
    .action((ids: string[], { json, ...input }: { json?: boolean }) =>
      invoke(
        graphOperation.batch,
        parseWithIssues(graphBatchInput, { ids, ...input }, "Run madarch batch-get --help for valid options."),
        !!json,
      ),
    );
}
type Row = GraphRow;
function asRow(value: GraphValue | undefined): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function formatCellObject(value: GraphValue): string {
  return Object.entries(asRow(value))
    .filter(([, entry]) => entry !== undefined && entry !== null)
    .map(([key, entry]) => `${key}=${cell(entry)}`)
    .join(" ");
}
function cell(value: GraphValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return Array.isArray(value)
    ? value
        .map(cell)
        .filter((part) => part !== "")
        .join(", ")
    : formatCellObject(value);
}
function table(rows: GraphValue[], columns: string[]): string[] {
  return rows.map(asRow).map((row) => columns.map((column) => cell(row[column])).join("\t"));
}
function evidenceLocation(evidence: GraphValue | undefined): string {
  const { path, lineStart } = asRow(evidence);
  if (typeof path !== "string") return "";
  return typeof lineStart === "number" ? `${path}:${String(lineStart)}` : path;
}
function relations(name: string, rows: GraphValue[], total: GraphValue | undefined, direction?: string): string[] {
  return [
    `${name} ${String(rows.length)}/${String(typeof total === "number" ? total : rows.length)}`,
    ...rows.map(asRow).map(({ relationType, fromId, toId, neighbor, evidence }) => {
      const { id, type, title } = asRow(neighbor);
      const location = evidenceLocation(evidence);
      const endpoint = direction === "←" ? fromId : toId;
      return [
        relationType,
        direction ?? `${cell(fromId)} →`,
        type,
        title ?? endpoint,
        ...(id === undefined ? [] : [id]),
        location,
      ]
        .map((value) => cell(value).replace(/[\t\r\n]/g, " "))
        .join("\t");
    }),
  ];
}

function showLines(row: Row): string[] {
  const { edges, edgesTotal, backlinks, backlinksTotal, traversal } = row;
  const sections = new Set([
    "edges",
    "edgesTotal",
    "edgesHasMore",
    "backlinks",
    "backlinksTotal",
    "backlinksHasMore",
    "traversal",
  ]);
  const lines = Object.entries(row)
    .filter(([key]) => !sections.has(key))
    .flatMap(([key, value]) => formatKeyValue(key, value));
  if (Array.isArray(edges)) lines.push(...relations("edges", edges, edgesTotal, "→"));
  if (Array.isArray(backlinks)) lines.push(...relations("backlinks", backlinks, backlinksTotal, "←"));
  if (traversal && typeof traversal === "object") {
    const { edges, total, nodes } = asRow(traversal);
    if (Array.isArray(nodes)) lines.push("traversal nodes", ...table(nodes, ["id", "type", "title"]));
    if (Array.isArray(edges)) lines.push(...relations("traversal edges", edges, total));
  }
  return lines;
}
function targetList(targets: GraphValue | undefined): string {
  return Array.isArray(targets) ? targets.map(cell).join(", ") : "";
}

function fieldLine(field: Row): string {
  const flags = [field.required ? "required" : "optional"];
  if (field.generatedOnCreate) flags.push("generated if omitted");
  if (field.nullable) flags.push("nullable");
  if (Array.isArray(field.values)) flags.push(`values: ${targetList(field.values)}`);
  return `  ${cell(field.name)}: ${cell(field.type)} (${flags.join("; ")})`;
}

function relationLine(relation: Row): string {
  return `  ${relation.direction === "out" ? "→" : "←"} ${cell(relation.relation)}: ${targetList(relation.targetTypes)}`;
}

function prerequisiteLine(rule: Row): string {
  const dependency = typeof rule.dependsOn === "string" ? `; depends on ${rule.dependsOn}` : "";
  return `  ${cell(rule.relation)}: at least ${cell(rule.minCount)} (${targetList(rule.targetTypes)}; ${cell(rule.requiredWhen)}${dependency})`;
}

function typeSection(title: string, rows: GraphValue | undefined, render: (row: Row) => string): string[] {
  return Array.isArray(rows) && rows.length ? ["", title, ...rows.map(asRow).map(render)] : [];
}

function formatUnavailableType(row: Row): string {
  const header = typeof row.type === "string" ? `${row.type}: unavailable` : "unavailable";
  return `${header} — type is not registered, enabled, or visible to this caller.\nNext: run madarch types to list visible enabled types.`;
}

function formatTypeDetail(row: Row): string {
  if (row.status === "unavailable") return formatUnavailableType(row);
  if (!Array.isArray(row.fields)) return formatRows(row);
  const example = asRow(row.examples).cli;
  return [
    `${cell(row.title)} (${cell(row.type)})`,
    ...typeSection("Input fields:", row.fields, fieldLine),
    ...typeSection("Relations:", row.relations, relationLine),
    ...typeSection("Creation prerequisites:", row.prerequisites, prerequisiteLine),
    ...(typeof example === "string" ? ["", "Grounded write example:", example] : []),
  ].join("\n");
}

function formatTypes(row: Row): string {
  if (Array.isArray(row.results)) {
    const blocks = row.results.map(asRow).map(formatTypeDetail);
    if (!blocks.length) return "No matching types.\nNext: madarch types";
    if (typeof row.next === "string") blocks.push(`Next: ${row.next}`);
    return blocks.join("\n\n");
  }
  if (Array.isArray(row.types)) {
    const lines = table(row.types, ["type", "title"]);
    if (!lines.length) lines.push("No matching types.");
    const next = typeof row.next === "string" ? row.next : "madarch types <type>";
    lines.push(`Next: ${next}`);
    return lines.join("\n");
  }
  return formatTypeDetail(row);
}

function formatArrayItem(item: GraphValue): string {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return `  ${cell(item)}`;
  return `  ${Object.entries(asRow(item))
    .map(([k, v]) => `${k}=${cell(v)}`)
    .join("\t")}`;
}
function formatKeyValue(key: string, value: GraphValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    if (!value.length) return [];
    if (value.every((item) => item === null || typeof item !== "object"))
      return [`${key}\t${value.map(cell).join(", ")}`];
    return [key, ...value.map(formatArrayItem)];
  }
  if (typeof value === "object") {
    const entries = Object.entries(asRow(value)).filter(([, entry]) => entry !== undefined && entry !== null);
    if (!entries.length) return [];
    return [key, ...entries.map(([k, v]) => `  ${k}\t${cell(v)}`)];
  }
  return [`${key}\t${String(value)}`];
}

function formatReceiptItem(item: Row): string {
  return [item.ref, item.status, item.action, item.id, item.version !== undefined ? `v${cell(item.version)}` : ""]
    .filter(Boolean)
    .map(cell)
    .join("\t");
}
function formatReceiptProblem(problem: Row): string[] {
  const lines = [`${cell(problem.path)}\t${cell(problem.code)}\t${cell(problem.reason)}`];
  if (typeof problem.expected === "string") lines.push(`  Expected: ${problem.expected}`);
  if (typeof problem.nextAction === "string") lines.push(`  Next: ${problem.nextAction}`);
  return lines;
}
function formatWriteReceipt(row: Row): string {
  if (row.outcome === "unknown") {
    return "outcome\tunknown\nWrite outcome is unknown; it may have already been committed.\nNext: check current graph state before retrying the write.";
  }
  const lines = [
    `outcome\t${cell(row.outcome)}`,
    ...(row.written !== undefined ? [`written\t${cell(row.written)}`] : []),
    ...(row.replayed === true ? ["replayed\ttrue"] : []),
    ...(row.dryRun === true && row.valid === true ? ["dryRun\tvalid"] : []),
  ];
  if (Array.isArray(row.results)) lines.push(...row.results.map(asRow).map(formatReceiptItem));
  if (Array.isArray(row.problems)) lines.push(...row.problems.map(asRow).flatMap(formatReceiptProblem));
  return lines.join("\n");
}

function formatContinuation(value: GraphValue | undefined): string {
  const cont = asRow(value);
  const flags = [
    ...(typeof cont.lineStart === "number" ? [`--line-start ${String(cont.lineStart)}`] : []),
    ...(typeof cont.columnStart === "number" ? [`--column-start ${String(cont.columnStart)}`] : []),
  ];
  return flags.length ? `[truncated; next: ${flags.join(" ")}]` : "[truncated]";
}

function formatRows(row: Row): string {
  if (
    typeof row.outcome === "string" &&
    (row.outcome === "unknown" || Array.isArray(row.results) || Array.isArray(row.problems) || row.dryRun === true)
  ) {
    return formatWriteReceipt(row);
  }
  return Object.entries(row)
    .flatMap(([key, value]) => formatKeyValue(key, value))
    .join("\n");
}

export function formatGraph(output: Row, operation?: string): string {
  const row = output;
  if (operation === graphOperation.types.name) return formatTypes(row);
  if (row.status === "unknown") return "unknown";
  if (typeof row.text === "string")
    return row.truncated ? `${row.text}\n${formatContinuation(row.continuation)}` : row.text;
  if (Array.isArray(row.types)) return table(row.types, ["type", "count"]).join("\n");
  if (Array.isArray(row.items)) {
    return formatItems(row, row.items, operation);
  }
  if (row.status === "found") return showLines(row).join("\n");
  return formatRows(row);
}

function formatImpact(row: Row, items: GraphValue[]): string {
  const lines = [
    `revision	${cell(row.revision)}`,
    ...Object.entries(asRow(row.countsByDepth)).map(([depth, count]) => `depth ${depth}	${cell(count)}`),
    ...Object.entries(asRow(row.countsByType)).map(([type, count]) => `type ${type}	${cell(count)}`),
  ];
  for (const { id, type, depth, path } of items.map(asRow)) {
    lines.push([id, type, depth].map(cell).join("\t"));
    for (const { from, to, relation, reversed } of Array.isArray(path) ? path.map(asRow) : []) {
      lines.push(
        reversed
          ? `  ${cell(from)} <- ${cell(relation)} <- ${cell(to)}`
          : `  ${cell(from)} -> ${cell(relation)} -> ${cell(to)}`,
      );
    }
  }
  if (typeof row.cursor === "string") lines.push(`cursor	${row.cursor}`);
  return lines.join("\n");
}

function countLabel(value: GraphValue | undefined): string {
  return String(typeof value === "number" ? value : undefined);
}

function formatItems(row: Row, items: GraphValue[], operation?: string): string {
  if (operation === graphOperation.impact.name) return formatImpact(row, items);
  if (operation === graphOperation.batch.name) {
    return [
      ...table(items, ["id", "status", "node"]),
      `${countLabel(row.processed)}/${countLabel(row.total)} processed`,
    ].join("\n");
  }
  if (operation === graphOperation.neighbors.name) {
    const lines = relations("neighbors", items, row.total);
    return [...lines, ...(typeof row.cursor === "string" ? [`cursor\t${row.cursor}`] : [])].join("\n");
  }
  return [
    ...table(items, ["id", "type", "title", "snippet"]),
    `${countLabel(row.count)}/${countLabel(row.total)} matches`,
    ...(typeof row.cursor === "string" ? [`cursor\t${row.cursor}`] : []),
  ].join("\n");
}
