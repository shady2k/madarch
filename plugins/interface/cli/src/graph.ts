import { InvalidArgumentError, type Command } from "commander";
type Invoke = (name: string, input: unknown, json: boolean) => Promise<void>;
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
  command("types", "List or describe enabled types (example: madarch types --query design)")
    .argument("[type]")
    .option("--query <query>", "Filter by type identifier, ID prefix, or name")
    .action((type: string | undefined, { json, query }: { json?: boolean; query?: string }) => {
      if (type !== undefined && query !== undefined)
        throw new InvalidArgumentError("Choose a type or --query, not both");
      return invoke("graph.types", type !== undefined ? { type } : query !== undefined ? { query } : {}, !!json);
    });
  command("ls", "List graph types or the nodes of one type")
    .argument("[type]")
    .action((type: string | undefined, opts: { json?: boolean }) =>
      type ? invoke("graph.search", { type }, !!opts.json) : invoke("graph.types", {}, !!opts.json),
    );
  command("search", "Search the graph by text, type, or path")
    .alias("grep")
    .argument("[query]")
    .option("--type <type>", "Only search this type")
    .option("--limit <n>", "Maximum matches", positive)
    .option("--path <prefix>", "Only search within a repository-relative path")
    .option("--cursor <token>", "Continue the previous search")
    .action((query: string | undefined, { json, ...input }: { json?: boolean }) =>
      invoke("graph.search", { ...input, ...(query !== undefined && { query }) }, !!json),
    );
  command("show", "Inspect a graph node by ID or key")
    .argument("<id>")
    .option("--include <sections>", "Comma-separated fields,edges,backlinks,evidence", (raw) => raw.split(","))
    .option("--limit <n>", "Maximum edges per section (default 25, up to 100)", positive)
    .option("--depth <n>", "Traverse 1 to 3 steps", positive)
    .option("--direction <direction>", "Traversal direction (in, out, both)")
    .action((id: string, { json, ...input }: { json?: boolean }) => invoke("graph.show", { id, ...input }, !!json));
  addWriteCommand(command, invoke);
  addNavigationCommands(command, invoke);
  addText(command, invoke);
  addBatchGet(program, invoke);
}
type WriteOptions = { key?: string; writes?: string; stdin?: boolean; dryRun?: boolean; json?: boolean };

function writeEnvelope(value: unknown, { key, stdin, dryRun }: WriteOptions) {
  const preview = dryRun ? { dryRun: true } : {};
  if (Array.isArray(value)) {
    if (!key) throw new InvalidArgumentError("--key is required when passing a JSON array of writes");
    return { key, writes: value as unknown[], ...preview };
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
  let value: unknown;
  try {
    value = JSON.parse(stdin ? await Bun.stdin.text() : (writes ?? ""));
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
    .action(async (options: WriteOptions) => invoke("graph.write", await readWriteInput(options), !!options.json));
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
          "graph.text",
          {
            id,
            ...(opts.field && { field: opts.field }),
            ...(opts.lineStart && { lineStart: opts.lineStart }),
            ...(opts.columnStart && { columnStart: opts.columnStart }),
            ...opts.lines,
          },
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
    .action((id: string, { json, ...input }: { json?: boolean }) => invoke("graph.impact", { id, ...input }, !!json));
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
      invoke("graph.neighbors", { id, ...input }, !!json),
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
      invoke("graph.batch_get", { ids, ...input }, !!json),
    );
}
type Row = Record<string, unknown>;
function cell(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}
function table(rows: unknown[], columns: string[]): string[] {
  return (rows as Row[]).map((row) => columns.map((column) => cell(row[column])).join("\t"));
}
function evidenceLocation(evidence: unknown): string {
  const { path, lineStart } = (evidence ?? {}) as Row;
  if (typeof path !== "string") return "";
  return typeof lineStart === "number" ? `${path}:${String(lineStart)}` : path;
}
function relations(name: string, rows: unknown[], total: unknown, direction?: string): string[] {
  return [
    `${name} ${String(rows.length)}/${String(typeof total === "number" ? total : rows.length)}`,
    ...(rows as Row[]).map(({ relationType, fromId, toId, neighbor, evidence }) => {
      const { id, type, title } = (neighbor ?? {}) as Row;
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
    .map(([key, value]) => `${key}\t${cell(value)}`);
  if (Array.isArray(edges)) lines.push(...relations("edges", edges, edgesTotal, "→"));
  if (Array.isArray(backlinks)) lines.push(...relations("backlinks", backlinks, backlinksTotal, "←"));
  if (traversal && typeof traversal === "object") {
    const { edges, total, nodes } = traversal as Row;
    if (Array.isArray(nodes)) lines.push("traversal nodes", ...table(nodes, ["id", "type", "title"]));
    if (Array.isArray(edges)) lines.push(...relations("traversal edges", edges, total));
  }
  return lines;
}
function targetList(targets: unknown): string {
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

function typeSection(title: string, rows: unknown, render: (row: Row) => string): string[] {
  return Array.isArray(rows) && rows.length ? ["", title, ...(rows as Row[]).map(render)] : [];
}

function formatTypes(row: Row): string {
  if (Array.isArray(row.types)) {
    const lines = table(row.types, ["type", "title"]);
    if (!lines.length) lines.push("No matching types.");
    if (typeof row.next === "string") lines.push(`Next: ${row.next}`);
    return lines.join("\n");
  }
  if (!Array.isArray(row.fields)) return formatRows(row);
  const example = (row.examples as Row | undefined)?.cli;
  return [
    `${cell(row.title)} (${cell(row.type)})`,
    ...typeSection("Input fields:", row.fields, fieldLine),
    ...typeSection("Relations:", row.relations, relationLine),
    ...typeSection("Creation prerequisites:", row.prerequisites, prerequisiteLine),
    ...(typeof example === "string" ? ["", "Grounded write example:", example] : []),
  ].join("\n");
}

function formatRows(row: Row): string {
  return Object.entries(row)
    .map(([key, value]) => `${key}\t${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n");
}

export function formatGraph(output: unknown, operation?: string): string {
  const row = output as Row;
  if (operation === "graph.types") return formatTypes(row);
  if (row.status === "unknown") return "unknown";
  if (typeof row.text === "string")
    return row.truncated ? `${row.text}\n[truncated; continuation: ${JSON.stringify(row.continuation)}]` : row.text;
  if (Array.isArray(row.types)) return table(row.types, ["type", "count"]).join("\n");
  if (Array.isArray(row.items)) {
    return formatItems(row, row.items, operation);
  }
  if (row.status === "found") return showLines(row).join("\n");
  return formatRows(row);
}

function formatImpact(row: Row, items: unknown[]): string {
  const lines = [
    `revision	${cell(row.revision)}`,
    ...Object.entries((row.countsByDepth ?? {}) as Row).map(([depth, count]) => `depth ${depth}	${cell(count)}`),
    ...Object.entries((row.countsByType ?? {}) as Row).map(([type, count]) => `type ${type}	${cell(count)}`),
  ];
  for (const { id, type, depth, path } of items as Row[]) {
    lines.push([id, type, depth].map(cell).join("\t"));
    for (const { from, to, relation, reversed } of path as Row[]) {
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

function formatItems(row: Row, items: unknown[], operation?: string): string {
  if (operation === "graph.impact") return formatImpact(row, items);
  if (operation === "graph.batch_get") {
    return [...table(items, ["id", "status", "node"]), `${String(row.processed)}/${String(row.total)} processed`].join(
      "\n",
    );
  }
  if (operation === "graph.neighbors") {
    const lines = relations("neighbors", items, row.total);
    return [...lines, ...(typeof row.cursor === "string" ? [`cursor\t${row.cursor}`] : [])].join("\n");
  }
  return [
    ...table(items, ["id", "type", "title", "snippet"]),
    `${String(row.count)}/${String(row.total)} matches`,
    ...(typeof row.cursor === "string" ? [`cursor\t${row.cursor}`] : []),
  ].join("\n");
}
