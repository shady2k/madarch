import { Parser } from "node-sql-parser";
import PgQuery from "pg-query-emscripten";
import { makeColumn, type Column, type ParsedTable } from "./table.ts";

const pg = await new PgQuery();
const other = new Parser();
type Location = Pick<ParsedTable, "path" | "lineStart" | "lineEnd">;
type TableKey = Pick<ParsedTable, "name" | "schema">;
export type SchemaChange = { table: ParsedTable } | (TableKey & { apply(table: ParsedTable): void });
type Ast = Record<string, unknown>;
const obj = (v: unknown): Ast => (v && typeof v === "object" && !Array.isArray(v) ? (v as Ast) : {});
const list = (v: unknown): Ast[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
const number = (v: unknown) => (typeof v === "number" ? v : undefined);
const pgNames = (v: unknown) => list(v).flatMap((n) => text(obj(n.String).sval) ?? []);
const sqlName = (v: Ast) => text(v.column) ?? text(obj(obj(v.column).expr).value);
const sqlNames = (v: unknown) => list(v).flatMap((n) => sqlName(n) ?? []);
const emptyTable = (key: TableKey, dbms: string, location: Location): ParsedTable => ({
  ...key,
  dbms,
  ...location,
  columns: [],
  indexes: [],
  constraints: [],
});
function tableKey(v: unknown, pg: boolean): TableKey | undefined {
  const n = obj(Array.isArray(v) ? v[0] : v);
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
  if (column && tag === "CONSTR_NOTNULL") column.nullable = false;
  if (column && tag === "CONSTR_DEFAULT" && defaultSql) column.default = defaultSql;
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
function pgColumn(table: ParsedTable, col: Ast, bytes: Uint8Array, boundaryAfterColumn?: number): void {
  const name = text(col.colname);
  if (!name) return;
  const type = obj(col.typeName);
  const constraints = list(col.constraints).map((n) => obj(n.Constraint));
  const start = number(type.location);
  const boundary = number(constraints[0]?.location);
  const names = pgNames(type.names);
  const canonical =
    (names[0] === "pg_catalog" ? names.slice(1) : names).join(".") + "[]".repeat(list(type.arrayBounds).length);
  const clean = (end: number) => {
    const value = new TextDecoder().decode(bytes.subarray(0, end)).trimEnd();
    return value.endsWith(",") || value.endsWith(")")
      ? new TextEncoder().encode(value.slice(0, -1).trimEnd()).length
      : end;
  };
  const afterColumn = boundaryAfterColumn === undefined ? undefined : clean(boundaryAfterColumn);
  const typeEnd = boundary ?? afterColumn;
  const fromSource =
    start !== undefined && typeEnd !== undefined
      ? new TextDecoder().decode(bytes.subarray(start, typeEnd)).trim()
      : undefined;
  const column = makeColumn(name, fromSource || canonical);
  table.columns.push(column);
  for (const [i, constraint] of constraints.entries()) {
    const begin = number(constraint.location);
    const end = number(constraints[i + 1]?.location) ?? afterColumn;
    const value =
      begin !== undefined && end !== undefined
        ? new TextDecoder().decode(bytes.subarray(begin + "DEFAULT".length, end)).trim()
        : undefined;
    pgConstraint(table, constraint, column, value);
  }
}
function pgChanges(raw: unknown, sql: string, location: Location): SchemaChange[] {
  const bytes = new TextEncoder().encode(sql);
  const decoder = new TextDecoder();
  const line = (offset: number) =>
    location.lineStart + decoder.decode(bytes.subarray(0, offset)).split("\n").length - 1;
  return list(obj(obj(raw).parse_tree).stmts).flatMap((entry): SchemaChange[] => {
    const stmt = obj(entry.stmt);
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
      const elements = list(create.tableElts);
      for (const [i, el] of elements.entries()) {
        if (!el.ColumnDef) continue;
        const next = elements[i + 1];
        const after =
          number(obj(next?.ColumnDef ?? next?.Constraint).location) ?? (end === undefined ? bytes.length : start + end);
        pgColumn(table, obj(el.ColumnDef), bytes, after);
      }
      for (const el of elements) if (el.Constraint) pgConstraint(table, obj(el.Constraint));
      return [{ table }];
    }
    const index = obj(stmt.IndexStmt);
    const target = tableKey(index.relation, true);
    const indexName = text(index.idxname);
    if (target && indexName)
      return [
        {
          ...target,
          apply: (t) =>
            t.indexes.push({
              name: indexName,
              unique: index.unique === true,
              columns: list(index.indexParams).flatMap((n) => text(obj(n.IndexElem).name) ?? []),
            }),
        },
      ];
    const alter = obj(stmt.AlterTableStmt);
    const owner = tableKey(alter.relation, true);
    return owner
      ? [
          {
            ...owner,
            apply(t) {
              for (const { AlterTableCmd } of list(alter.cmds)) {
                const cmd = obj(AlterTableCmd);
                if (cmd.subtype === "AT_AddConstraint") pgConstraint(t, obj(obj(cmd.def).Constraint));
                if (cmd.subtype === "AT_AddColumn") pgColumn(t, obj(obj(cmd.def).ColumnDef), bytes);
                const column = t.columns.find((c) => c.name === cmd.name);
                if (column && cmd.subtype === "AT_SetNotNull") column.nullable = false;
                if (column && cmd.subtype === "AT_DropNotNull") column.nullable = true;
              }
            },
          },
        ]
      : [];
  });
}
function sqlDefinition(t: ParsedTable, n: Ast, database: "sqlite" | "mysql"): void {
  const col = sqlName(obj(n.column));
  const dataType = text(obj(n.definition).dataType);
  const ref = obj(n.reference_definition);
  const target = tableKey(ref.table, false);
  if (col && dataType) {
    const type = obj(n.definition);
    const size = number(type.length);
    const scale = number(type.scale);
    const c = makeColumn(
      col,
      size === undefined ? dataType : `${dataType}(${size}${scale === undefined ? "" : `,${scale}`})`,
    );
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
  const constraint = text(n.constraint_type);
  if (constraint) constrain(t, constraint.toUpperCase(), sqlNames(n.definition), target, sqlNames(ref.definition));
  const index = text(n.index);
  if (index)
    t.indexes.push({ name: index, columns: sqlNames(n.definition), unique: constraint?.toUpperCase() === "UNIQUE" });
}
function otherChanges(raw: unknown, database: "sqlite" | "mysql", location: Location): SchemaChange[] {
  return list(Array.isArray(raw) ? raw : [raw]).flatMap((n): SchemaChange[] => {
    const key = tableKey(n.table, false);
    if (!key) return [];
    if (n.type === "create" && n.keyword === "table" && !n.temporary) {
      const table = emptyTable(key, database, location);
      const definitions = list(n.create_definitions);
      for (const d of definitions.filter((d) => d.resource === "column")) sqlDefinition(table, d, database);
      for (const d of definitions.filter((d) => d.resource !== "column")) sqlDefinition(table, d, database);
      return [{ table }];
    }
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
  });
}
export function parseSql(sql: string, location: Location, embedded: boolean): SchemaChange[] {
  const initial = sql.trimStart().slice(0, 6).toUpperCase();
  if (
    embedded &&
    initial !== "CREATE" &&
    initial !== "ALTER " &&
    !initial.startsWith("--") &&
    !initial.startsWith("/*")
  )
    return [];
  const result = obj(pg.parse(sql));
  if (!result.error) return pgChanges(result, sql, location);
  for (const database of ["sqlite", "mysql"] as const) {
    try {
      return otherChanges(other.astify(sql, { database }), database, location);
    } catch {
      /* Try the next dialect. */
    }
  }
  return [];
}
