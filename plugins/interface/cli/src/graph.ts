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
    .option("--depth <n>", "Traverse 1 to 3 steps", positive)
    .option("--direction <direction>", "Traversal direction (in, out, both)")
    .action((id: string, { json, ...input }: { json?: boolean }) => invoke("graph.show", { id, ...input }, !!json));
  addCat(program, invoke);
}
function addCat(program: Command, invoke: Invoke) {
  program
    .command("cat")
    .description("Read a graph text field")
    .option("--json", "Write JSON to stdout")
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
type Row = Record<string, unknown>;
function cell(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}
function table(rows: unknown[], columns: string[]): string[] {
  return (rows as Row[]).map((row) => columns.map((column) => cell(row[column])).join("\t"));
}
export function formatGraph(output: unknown): string {
  const row = output as Row;
  if (row.status === "unknown") return "unknown";
  if (typeof row.text === "string")
    return row.truncated ? `${row.text}\n[truncated; continuation: ${JSON.stringify(row.continuation)}]` : row.text;
  if (Array.isArray(row.types)) return table(row.types, ["type", "count"]).join("\n");
  if (Array.isArray(row.items)) {
    const items = table(row.items, ["id", "type", "title", "snippet"]);
    return [...items, `${String(row.count)}/${String(row.total)} matches`].join("\n");
  }
  return Object.entries(row)
    .map(([key, value]) => `${key}\t${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n");
}
