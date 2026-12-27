import { InvalidArgumentError, type Command } from "commander";
type Invoke = (name: string, input: unknown, json: boolean) => Promise<void>;
function positive(raw: string) {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new InvalidArgumentError("Expected a positive integer");
  }
  return value;
}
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
  command("ls", "List graph types or the nodes of one type")
    .argument("[type]")
    .action((type: string | undefined, opts: { json?: boolean }) =>
      type ? invoke("graph.search", { type }, !!opts.json) : invoke("graph.schema", {}, !!opts.json),
    );
  command("grep", "Search the graph for text")
    .argument("<query>")
    .option("--type <type>", "Only search this type")
    .option("--limit <n>", "Maximum matches", positive)
    .action((query: string, { json, ...input }: { json?: boolean; type?: string; limit?: number }) =>
      invoke("graph.search", { query, ...input }, !!json),
    );
  command("show", "Inspect a graph node by ID or key")
    .argument("<id>")
    .option("--include <sections>", "Comma-separated fields,edges,backlinks,evidence", (raw) => raw.split(","))
    .option("--limit <n>", "Maximum edges per section (default 25, up to 100)", positive)
    .option("--depth <n>", "Traverse 1 to 3 steps", positive)
    .option("--direction <direction>", "Traversal direction (in, out, both)")
    .action((id: string, { json, ...input }: { json?: boolean }) => invoke("graph.show", { id, ...input }, !!json));
  command("cat", "Read a graph text field")
    .argument("<id>")
    .option("--field <name>", "Name of the text field")
    .option("--lines <start-end>", "Inclusive line range", lines)
    .action((id: string, opts: { json?: boolean; field?: string; lines?: ReturnType<typeof lines> }) =>
      invoke("graph.text", { id, field: opts.field, ...opts.lines }, !!opts.json),
    );
}
type Row = Record<string, unknown>;
function cell(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}
function table(rows: unknown[], columns: string[]): string[] {
  return (rows as Row[]).map((row) => columns.map((column) => cell(row[column])).join("\t"));
}
function relations(name: string, rows: unknown[], total: unknown, direction?: string): string[] {
  return [
    `${name} ${String(rows.length)}/${String(typeof total === "number" ? total : rows.length)}`,
    ...(rows as Row[]).map(({ relationType, fromId, toId, neighbor, evidence }) => {
      const { type, title } = (neighbor ?? {}) as Row;
      const { path, lineStart } = (evidence ?? {}) as Row;
      const location =
        typeof path === "string" ? `${path}${typeof lineStart === "number" ? `:${String(lineStart)}` : ""}` : "";
      const endpoint = direction === "←" ? fromId : toId;
      return [relationType, direction ?? `${cell(fromId)} →`, type, title ?? endpoint, location]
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
export function formatGraph(output: unknown): string {
  const row = output as Row;
  if (row.status === "unknown") return "unknown";
  if (typeof row.text === "string") return row.text;
  if (Array.isArray(row.types)) return table(row.types, ["type", "count"]).join("\n");
  if (Array.isArray(row.items)) {
    const items = table(row.items, ["id", "type", "title", "snippet"]);
    return [...items, `${String(row.count)}/${String(row.total)} matches`].join("\n");
  }
  if (row.status === "found") return showLines(row).join("\n");
  return Object.entries(row)
    .map(([key, value]) => `${key}\t${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n");
}
