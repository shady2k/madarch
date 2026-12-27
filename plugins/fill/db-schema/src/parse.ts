import ts from "typescript";
import { parseSql, type SchemaChange } from "./sql.ts";

import { makeColumn, type Column, type ParsedTable } from "./table.ts";
export type { ParsedTable } from "./table.ts";

export function parseSchemaChanges(path: string, content: string, isSql: boolean): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const base = (start: number, end: number) => ({ path, lineStart: start, lineEnd: end });
  if (isSql) changes.push(...parseSql(content, base(1, content.split("\n").length), false));
  else {
    const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
    const nodes: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      nodes.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    const location = (node: ts.Node) =>
      base(
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        source.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
      );
    const drizzle = parseDrizzle(nodes, location);
    changes.push(...drizzle.map((table): SchemaChange => ({ table })));
    for (const node of nodes) {
      if (!ts.isStringLiteralLike(node) || ts.isImportDeclaration(node.parent)) continue;
      changes.push(...parseSql(node.text, location(node), true));
    }
  }
  return changes;
}

export function resolveSchemaChanges(changes: readonly SchemaChange[]): ParsedTable[] {
  const tables = changes.flatMap((c) => ("table" in c ? [c.table] : []));
  for (const change of changes) {
    if ("table" in change) continue;
    const table = tables.find((t) => t.name === change.name && t.schema === change.schema);
    if (table) change.apply(table);
  }
  return tables;
}

export function parseSchemaFile(path: string, content: string, isSql: boolean): ParsedTable[] {
  return resolveSchemaChanges(parseSchemaChanges(path, content, isSql));
}

type Location = Pick<ParsedTable, "path" | "lineStart" | "lineEnd">;
const dialects = new Map([
  ["pgTable", "postgresql"],
  ["sqliteTable", "sqlite"],
  ["mysqlTable", "mysql"],
]);
const literal = (n: ts.Node | undefined) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);
const ident = (n: ts.Node | undefined) => (n && ts.isIdentifier(n) ? n.text : undefined);
function chain(expr: ts.Expression): ts.CallExpression[] {
  if (!ts.isCallExpression(expr)) return [];
  return ts.isPropertyAccessExpression(expr.expression) ? [...chain(expr.expression.expression), expr] : [expr];
}
function method(call: ts.CallExpression): string | undefined {
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ident(call.expression);
}
function parseDrizzle(nodes: readonly ts.Node[], location: (n: ts.Node) => Location): ParsedTable[] {
  const schemas = new Map<string, string>();
  const byBinding = new Map<string, { table: ParsedTable; columns: Map<string, Column> }>();
  const pending: { column: Column; target: ts.PropertyAccessExpression }[] = [];
  const tables: ParsedTable[] = [];
  for (const node of nodes) {
    if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isCallExpression(node.initializer)) continue;
    const binding = ident(node.name);
    const call = node.initializer;
    const name = literal(call.arguments[0]);
    const fn = method(call);
    if (!binding || !name || !fn) continue;
    if (fn === "pgSchema") schemas.set(binding, name);
    const schema =
      fn === "table" && ts.isPropertyAccessExpression(call.expression)
        ? schemas.get(ident(call.expression.expression) ?? "")
        : undefined;
    const dbms = schema === undefined ? dialects.get(fn) : "postgresql";
    const cols = call.arguments[1];
    if (!dbms || !cols || !ts.isObjectLiteralExpression(cols)) continue;
    const table: ParsedTable = {
      name,
      schema: schema ?? null,
      dbms,
      ...location(call),
      columns: [],
      indexes: [],
      constraints: [],
    };
    const columns = new Map<string, Column>();
    for (const prop of cols.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const key = ident(prop.name) ?? literal(prop.name);
      const [first, ...modifiers] = chain(prop.initializer);
      const type = first && method(first);
      if (!key || !type) continue;
      const column = makeColumn(literal(first.arguments[0]) ?? key, type);
      for (const mod of modifiers) {
        switch (method(mod)) {
          case "primaryKey":
            column.primaryKey = true;
            column.nullable = false;
            break;
          case "notNull":
            column.nullable = false;
            break;
          case "unique":
            column.constraints.push("UNIQUE");
            break;
          case "default":
            if (mod.arguments[0]) column.default = mod.arguments[0].getText();
            break;
          case "references": {
            const target = mod.arguments[0];
            if (target && ts.isArrowFunction(target) && ts.isPropertyAccessExpression(target.body))
              pending.push({ column, target: target.body });
            break;
          }
        }
      }
      columns.set(key, column);
      table.columns.push(column);
    }
    byBinding.set(binding, { table, columns });
    const extra = call.arguments[2];
    if (extra) {
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && method(n) === "on") {
          const [builder] = chain(n);
          const kind = builder && method(builder);
          const indexName = builder && literal(builder.arguments[0]);
          if (indexName && (kind === "index" || kind === "uniqueIndex")) {
            const names = n.arguments.flatMap((arg) => {
              const col = ts.isPropertyAccessExpression(arg) && columns.get(arg.name.text);
              return col ? [col.name] : [];
            });
            if (names.length === n.arguments.length)
              table.indexes.push({ name: indexName, columns: names, unique: kind === "uniqueIndex" });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(extra);
    }
    tables.push(table);
  }
  for (const { column, target } of pending) {
    const binding = byBinding.get(ident(target.expression) ?? "");
    const key = binding?.columns.get(target.name.text);
    if (binding && key)
      column.references = { schema: binding.table.schema, table: binding.table.name, column: key.name };
  }
  return tables;
}
