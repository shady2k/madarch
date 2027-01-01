import { isJsonValue, type JsonValue } from "@madarch/contract-object";
import { Parser } from "node-sql-parser";
import PgQuery from "pg-query-emscripten";
import { makeColumn, type Column, type ParsedTable } from "./table.ts";

const pg = await new PgQuery();
const other = new Parser();
// Parser nodes wrap nested expressions in multiple layers of metadata.
const MAX_SQL_AST_DEPTH = 256;
type Location = Pick<ParsedTable, "path" | "lineStart" | "lineEnd">;
type TableKey = Pick<ParsedTable, "name" | "schema">;
export type SchemaChange = { table: ParsedTable } | (TableKey & { apply(table: ParsedTable): void });
type Ast = Readonly<Record<string, JsonValue>>;
const array = (v: JsonValue | undefined): v is readonly JsonValue[] => Array.isArray(v);
const obj = (v: JsonValue | undefined): Ast => (v && typeof v === "object" && !array(v) ? v : {});
const list = (v: JsonValue | undefined): Ast[] => (array(v) ? v.map(obj) : []);
const text = (v: JsonValue | undefined) => (typeof v === "string" ? v : undefined);
const number = (v: JsonValue | undefined) => (typeof v === "number" ? v : undefined);
const pgNames = (v: JsonValue | undefined) => list(v).flatMap((n) => text(obj(n.String).sval) ?? []);
const sqlName = (v: Ast) => text(v.column) ?? text(obj(obj(v.column).expr).value);
const sqlNames = (v: JsonValue | undefined) => list(v).flatMap((n) => sqlName(n) ?? []);
const emptyTable = (key: TableKey, dbms: string, location: Location): ParsedTable => ({
  ...key,
  dbms,
  ...location,
  columns: [],
  indexes: [],
  constraints: [],
});
function tableKey(v: JsonValue | undefined, pg: boolean): TableKey | undefined {
  const n = obj(array(v) ? v[0] : v);
  const name = text(n[pg ? "relname" : "table"]);
  return name ? { name, schema: text(n[pg ? "schemaname" : "db"]) ?? null } : undefined;
}
function constrain(
  table: ParsedTable,
  kind: string,
  names: readonly string[],
  target?: TableKey,
  keys: readonly string[] = [],
): void {
  if (!table.constraints.includes(kind)) table.constraints.push(kind);
  names.forEach((name, i) => {
    const col = table.columns.find((c) => c.name === name);
    if (!col) return;
    if (!col.constraints.includes(kind)) col.constraints.push(kind);
    if (kind === "PRIMARY KEY") {
      col.primaryKey = true;
      col.nullable = false;
    }
    if (target) col.references = { schema: target.schema, table: target.name, column: keys[i] ?? null };
  });
}
const pgKinds: Readonly<Record<string, string>> = {
  CONSTR_PRIMARY: "PRIMARY KEY",
  CONSTR_FOREIGN: "FOREIGN KEY",
  CONSTR_CHECK: "CHECK",
  CONSTR_UNIQUE: "UNIQUE",
};
function pgConstraint(table: ParsedTable, n: Ast, column?: Column, defaultSql?: string): void {
  const tag = text(n.contype) ?? "";
  if (column) pgColumnModifier(column, tag, defaultSql);
  const kind = pgKinds[tag];
  if (kind)
    constrain(
      table,
      kind,
      column ? [column.name] : pgNames(n.fk_attrs ?? n.keys),
      tableKey(n.pktable, true),
      pgNames(n.pk_attrs),
    );
}
function pgColumnModifier(column: Column, tag: string, defaultSql: string | undefined): void {
  if (tag === "CONSTR_NOTNULL") column.nullable = false;
  if (tag === "CONSTR_DEFAULT" && defaultSql) column.default = defaultSql;
}
const decode = (bytes: Uint8Array, start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
function boundedSql(bytes: Uint8Array, start: number | undefined, end: number | undefined) {
  return start === undefined || end === undefined ? undefined : decode(bytes, start, end).trim();
}
function cleanEnd(bytes: Uint8Array, end: number | undefined) {
  if (end === undefined) return;
  const value = decode(bytes, 0, end).trimEnd();
  return value.endsWith(",") || value.endsWith(")")
    ? new TextEncoder().encode(value.slice(0, -1).trimEnd()).length
    : end;
}
function pgType(type: Ast, bytes: Uint8Array, end: number | undefined): string {
  const names = pgNames(type.names);
  const canonical =
    (names[0] === "pg_catalog" ? names.slice(1) : names).join(".") + "[]".repeat(list(type.arrayBounds).length);
  return boundedSql(bytes, number(type.location), end) || canonical;
}
function pgColumn(table: ParsedTable, col: Ast, bytes: Uint8Array, afterColumn?: number): void {
  const name = text(col.colname);
  if (!name) return;
  const type = obj(col.typeName);
  const constraints = list(col.constraints).map((n) => obj(n.Constraint));
  const column = makeColumn(name, pgType(type, bytes, number(constraints[0]?.location) ?? afterColumn));
  table.columns.push(column);
  for (const [i, constraint] of constraints.entries()) {
    const begin = number(constraint.location);
    const end = number(constraints[i + 1]?.location) ?? afterColumn;
    const value = boundedSql(bytes, begin === undefined ? undefined : begin + "DEFAULT".length, end);
    pgConstraint(table, constraint, column, value);
  }
}
function pgChanges(raw: JsonValue | undefined, sql: string, location: Location): SchemaChange[] {
  const bytes = new TextEncoder().encode(sql);
  const decoder = new TextDecoder();
  const line = (offset: number) =>
    location.lineStart + decoder.decode(bytes.subarray(0, offset)).split("\n").length - 1;
  return list(obj(obj(raw).parse_tree).stmts).flatMap((entry): SchemaChange[] => {
    const stmt = obj(entry.stmt);
    const change = pgCreate(entry, stmt, bytes, location, line) ?? pgIndex(stmt) ?? pgAlter(stmt, bytes, entry);
    return change ? [change] : [];
  });
}
function pgCreate(
  entry: Ast,
  stmt: Ast,
  bytes: Uint8Array,
  location: Location,
  line: (offset: number) => number,
): SchemaChange | undefined {
  const create = obj(stmt.CreateStmt);
  const relation = obj(create.relation);
  const key = tableKey(relation, true);
  if (key && relation.relpersistence !== "t") {
    const start = number(entry.stmt_location) ?? 0;
    const end = number(entry.stmt_len);
    const table = emptyTable(key, "postgresql", {
      ...location,
      lineStart: line(start),
      lineEnd: end === undefined ? location.lineEnd : line(start + end),
    });
    pgElements(table, list(create.tableElts), bytes, end === undefined ? bytes.length : start + end);
    return { table };
  }
  return undefined;
}
function pgElements(table: ParsedTable, elements: Ast[], bytes: Uint8Array, end: number): void {
  for (const [i, el] of elements.entries()) {
    if (!el.ColumnDef) continue;
    const next = elements[i + 1];
    const after = elementLocation(next) ?? end;
    pgColumn(table, obj(el.ColumnDef), bytes, cleanEnd(bytes, after));
  }
  for (const el of elements) if (el.Constraint) pgConstraint(table, obj(el.Constraint));
}
const elementLocation = (node: Ast | undefined) => number(obj(node?.ColumnDef ?? node?.Constraint).location);
function pgIndex(stmt: Ast): SchemaChange | undefined {
  const index = obj(stmt.IndexStmt);
  const target = tableKey(index.relation, true);
  const indexName = text(index.idxname);
  if (target && indexName)
    return {
      ...target,
      apply: (t) =>
        t.indexes.push({
          name: indexName,
          unique: index.unique === true,
          columns: list(index.indexParams).flatMap((n) => text(obj(n.IndexElem).name) ?? []),
        }),
    };
  return undefined;
}
function alterBoundaries(sql: string): number[] {
  const { tokens } = pg.scan(sql);
  const ends: number[] = [];
  let depth = 0;
  try {
    for (let i = 0; i < tokens.size(); i++) {
      const token = tokens.get(i);
      if (token.text === "(" || token.text === "[") depth++;
      if (token.text === ")" || token.text === "]") depth--;
      if (depth === 0 && token.text === ",") ends.push(token.start);
    }
  } finally {
    tokens.delete();
  }
  return ends;
}
function pgAlter(stmt: Ast, bytes: Uint8Array, entry: Ast): SchemaChange | undefined {
  const alter = obj(stmt.AlterTableStmt);
  const owner = tableKey(alter.relation, true);
  if (!owner) return;
  return {
    ...owner,
    apply(t) {
      const start = number(entry.stmt_location) ?? 0;
      const end = start + (number(entry.stmt_len) ?? bytes.length - start);
      const boundaries = alterBoundaries(decode(bytes, start, end));
      for (const [i, { AlterTableCmd }] of list(alter.cmds).entries()) {
        applyPgAlter(t, obj(AlterTableCmd), bytes, start + (boundaries[i] ?? end - start));
      }
    },
  };
}
function applyPgAlter(t: ParsedTable, cmd: Ast, bytes: Uint8Array, end: number): void {
  if (cmd.subtype === "AT_AddConstraint") pgConstraint(t, obj(obj(cmd.def).Constraint));
  if (cmd.subtype === "AT_AddColumn") pgColumn(t, obj(obj(cmd.def).ColumnDef), bytes, end);
  const column = t.columns.find((c) => c.name === cmd.name);
  if (column && cmd.subtype === "AT_SetNotNull") column.nullable = false;
  if (column && cmd.subtype === "AT_DropNotNull") column.nullable = true;
}
function sqlDefinition(t: ParsedTable, n: Ast, database: "sqlite" | "mysql"): void {
  const col = sqlName(obj(n.column));
  const dataType = text(obj(n.definition).dataType);
  const ref = obj(n.reference_definition);
  const target = tableKey(ref.table, false);
  if (col && dataType) {
    addSqlColumn(t, n, database, col, dataType);
  }
  const constraint = text(n.constraint_type);
  if (constraint) constrain(t, constraint.toUpperCase(), sqlNames(n.definition), target, sqlNames(ref.definition));
  const index = text(n.index);
  if (index)
    t.indexes.push({ name: index, columns: sqlNames(n.definition), unique: constraint?.toUpperCase() === "UNIQUE" });
}
function sqlType(type: Ast, dataType: string): string {
  const size = number(type.length);
  const scale = number(type.scale);
  return size === undefined
    ? dataType
    : `${dataType}(${String(size)}${scale === undefined ? "" : `,${String(scale)}`})`;
}
function addSqlColumn(t: ParsedTable, n: Ast, database: "sqlite" | "mysql", col: string, dataType: string): void {
  const ref = obj(n.reference_definition);
  const target = tableKey(ref.table, false);
  const c = makeColumn(col, sqlType(obj(n.definition), dataType));
  t.columns.push(c);
  c.nullable = obj(n.nullable).type !== "not null";
  if (n.primary_key) constrain(t, "PRIMARY KEY", [col]);
  if (n.unique) constrain(t, "UNIQUE", [col]);
  if (n.check) constrain(t, "CHECK", [col]);
  if (target) constrain(t, "FOREIGN KEY", [col], target, sqlNames(ref.definition));
  if (n.default_val) {
    try {
      c.default = other.exprToSQL(obj(n.default_val).value as Parameters<Parser["exprToSQL"]>[0], { database });
    } catch {
      /* Unsupported default expression. */
    }
  }
}
function otherChanges(raw: JsonValue, database: "sqlite" | "mysql", location: Location): SchemaChange[] {
  return list(array(raw) ? raw : [raw]).flatMap((n): SchemaChange[] => {
    const key = tableKey(n.table, false);
    if (!key) return [];
    if (n.type === "create" && n.keyword === "table")
      return n.temporary ? [] : [otherCreate(n, key, database, location)];
    return otherModification(n, key, database);
  });
}
function otherCreate(n: Ast, key: TableKey, database: "sqlite" | "mysql", location: Location): SchemaChange {
  const table = emptyTable(key, database, location);
  const definitions = list(n.create_definitions);
  for (const d of definitions.filter((d) => d.resource === "column")) sqlDefinition(table, d, database);
  for (const d of definitions.filter((d) => d.resource !== "column")) sqlDefinition(table, d, database);
  return { table };
}
function otherModification(n: Ast, key: TableKey, database: "sqlite" | "mysql"): SchemaChange[] {
  const name = text(n.index);
  if (n.type === "create" && n.keyword === "index" && name)
    return [
      {
        ...key,
        apply: (t) => t.indexes.push({ name, columns: sqlNames(n.index_columns), unique: n.index_type === "unique" }),
      },
    ];
  if (n.type === "alter" && n.keyword === "table")
    return [
      {
        ...key,
        apply(t) {
          for (const e of list(n.expr)) if (e.action === "add") sqlDefinition(t, obj(e.create_definitions), database);
        },
      },
    ];
  return [];
}
function possibleDdl(sql: string): boolean {
  const initial = sql.trimStart().slice(0, 6).toUpperCase();
  return initial === "CREATE" || initial === "ALTER " || initial.startsWith("--") || initial.startsWith("/*");
}
export function parseSql(sql: string, location: Location, embedded: boolean): SchemaChange[] {
  if (embedded && !possibleDdl(sql)) return [];
  const parsed = pg.parse(sql);
  const result = isJsonValue(parsed, MAX_SQL_AST_DEPTH) ? obj(parsed) : { error: true };
  if (!result.error) return pgChanges(result, sql, location);
  for (const database of ["sqlite", "mysql"] as const) {
    try {
      const parsed = other.astify(sql, { database });
      if (isJsonValue(parsed, MAX_SQL_AST_DEPTH)) return otherChanges(parsed, database, location);
    } catch {
      /* Try the next dialect. */
    }
  }
  return [];
}
