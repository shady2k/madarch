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
type Pending = { column: Column; target: ts.PropertyAccessExpression }[];
const initializerCall = (node: ts.VariableDeclaration) =>
  node.initializer && ts.isCallExpression(node.initializer) ? node.initializer : undefined;
const tableColumns = (dbms: string | undefined, node: ts.Expression | undefined): node is ts.ObjectLiteralExpression =>
  Boolean(dbms) && node !== undefined && ts.isObjectLiteralExpression(node);
const drizzleDialect = (fn: string, schema: string | undefined) =>
  schema === undefined ? dialects.get(fn) : "postgresql";
function tableDeclaration(node: ts.Node, schemas: Map<string, string>) {
  if (!ts.isVariableDeclaration(node)) return;
  const call = initializerCall(node);
  if (!call) return;
  const binding = ident(node.name);
  const name = literal(call.arguments[0]);
  const fn = method(call);
  if (!binding || !name || !fn) return;
  captureSchema(fn, schemas, binding, name);
  const schema = schemaName(fn, call, schemas);
  const dbms = drizzleDialect(fn, schema);
  const cols = call.arguments[1];
  if (!tableColumns(dbms, cols)) return;
  return { binding, call, name, schema, dbms: dbms ?? "postgresql", cols };
}
function schemaName(fn: string, call: ts.CallExpression, schemas: Map<string, string>) {
  if (fn !== "table" || !ts.isPropertyAccessExpression(call.expression)) return;
  return schemas.get(ident(call.expression.expression) ?? "");
}
function applyModifiers(column: Column, modifiers: ts.CallExpression[], pending: Pending): void {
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
        addReference(column, mod.arguments[0], pending);
        break;
      }
    }
  }
}
function addReference(column: Column, target: ts.Expression | undefined, pending: Pending): void {
  if (target && ts.isArrowFunction(target) && ts.isPropertyAccessExpression(target.body))
    pending.push({ column, target: target.body });
}
function readColumns(
  cols: ts.ObjectLiteralExpression,
  table: ParsedTable,
  columns: Map<string, Column>,
  pending: Pending,
): void {
  for (const prop of cols.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = ident(prop.name) ?? literal(prop.name);
    const [first, ...modifiers] = chain(prop.initializer);
    if (!first || !key) continue;
    const type = method(first);
    if (!type) continue;
    const column = makeColumn(literal(first.arguments[0]) ?? key, type);
    applyModifiers(column, modifiers, pending);
    columns.set(key, column);
    table.columns.push(column);
  }
}
function readIndex(n: ts.CallExpression, table: ParsedTable, columns: Map<string, Column>): void {
  if (method(n) !== "on") return;
  const [builder] = chain(n);
  if (!builder) return;
  const kind = method(builder);
  const name = literal(builder.arguments[0]);
  if (!name || (kind !== "index" && kind !== "uniqueIndex")) return;
  const names = n.arguments.flatMap((arg) => {
    const col = ts.isPropertyAccessExpression(arg) ? columns.get(arg.name.text) : undefined;
    return col ? [col.name] : [];
  });
  if (names.length === n.arguments.length) table.indexes.push({ name, columns: names, unique: kind === "uniqueIndex" });
}
function readIndexes(node: ts.Node, table: ParsedTable, columns: Map<string, Column>): void {
  if (ts.isCallExpression(node)) readIndex(node, table, columns);
  ts.forEachChild(node, (child) => {
    readIndexes(child, table, columns);
  });
}
function parseDrizzle(nodes: readonly ts.Node[], location: (n: ts.Node) => Location): ParsedTable[] {
  const schemas = new Map<string, string>();
  const byBinding = new Map<string, { table: ParsedTable; columns: Map<string, Column> }>();
  const pending: Pending = [];
  const tables: ParsedTable[] = [];
  for (const node of nodes) {
    const declaration = tableDeclaration(node, schemas);
    if (!declaration) continue;
    const { binding, call, name, schema, dbms, cols } = declaration;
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
    readColumns(cols, table, columns, pending);
    byBinding.set(binding, { table, columns });
    const extra = call.arguments[2];
    if (extra) readIndexes(extra, table, columns);
    tables.push(table);
  }
  resolveReferences(pending, byBinding);
  return tables;
}

function resolveReferences(
  pending: Pending,
  byBinding: ReadonlyMap<string, { table: ParsedTable; columns: Map<string, Column> }>,
): void {
  for (const { column, target } of pending) {
    const binding = byBinding.get(ident(target.expression) ?? "");
    const key = binding?.columns.get(target.name.text);
    if (binding && key)
      column.references = { schema: binding.table.schema, table: binding.table.name, column: key.name };
  }
}

function captureSchema(fn: string, schemas: Map<string, string>, binding: string, name: string): void {
  if (fn === "pgSchema") schemas.set(binding, name);
}
