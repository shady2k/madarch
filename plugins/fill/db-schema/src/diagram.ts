import type { ParsedTable } from "./table.ts";

export const tableLookupKey = (schema: string | null, name: string) => JSON.stringify([schema, name]);
const key = tableLookupKey;
const label = (value: string) => value.replaceAll(/[^\p{L}\p{N}_. -]/gu, "_");
const token = (value: string) => {
  const cleaned = value.replaceAll(/[^a-zA-Z0-9_]/g, "_") || "_";
  const initial = cleaned.charAt(0);
  return !/^[a-zA-Z_]$/.test(initial) || /^(pk|fk|uk)$/i.test(cleaned) ? `_${cleaned}` : cleaned;
};

export function erDiagram(tables: readonly ParsedTable[], focus?: ParsedTable): string {
  const byName = new Map(tables.map((t) => [key(t.schema, t.name), t]));
  const related = (t: ParsedTable) => relatedTables(t, byName);
  const visible = focus ? neighbors(focus, byName) : new Set(byName.values());
  const ordered = [...visible].sort((a, b) => key(a.schema, a.name).localeCompare(key(b.schema, b.name), "en"));
  const ids = new Map(ordered.map((t, i) => [t, `T${String(i + 1)}`]));
  const lines = ["erDiagram"];
  for (const t of ordered) {
    const id = ids.get(t);
    if (!id) continue;
    lines.push(...entityLines(t, id, focus !== undefined));
    lines.push(
      ...edges(
        id,
        related(t).filter(({ to }) => !focus || t === focus || to === focus),
        ids,
      ),
    );
  }
  return lines.join("\n");
}

export const relatedTables = (t: ParsedTable, byName: ReadonlyMap<string, ParsedTable>) =>
  t.columns.flatMap((col) => {
    const r = col.references;
    if (!r) return [];
    const to = byName.get(key(r.schema ?? t.schema, r.table)) ?? byName.get(key(r.schema, r.table));
    return to ? [{ to, col }] : [];
  });
function neighbors(focus: ParsedTable, tables: ReadonlyMap<string, ParsedTable>): Set<ParsedTable> {
  const visible = new Set([focus, ...relatedTables(focus, tables).map(({ to }) => to)]);
  for (const table of tables.values()) {
    if (relatedTables(table, tables).some(({ to }) => to === focus)) visible.add(table);
  }
  return visible;
}
function entityLines(t: ParsedTable, id: string, detailed: boolean): string[] {
  const name = label(t.schema ? `${t.schema}.${t.name}` : t.name);
  const header = `  ${id}["${name}"]`;
  if (!detailed || !t.columns.length) return [header];
  const attributes = t.columns.map((c) => {
    const flags = [c.primaryKey ? "PK" : "", c.references ? "FK" : ""].filter(Boolean).join(",");
    return `    ${token(c.type.replaceAll("[]", ""))}${"[]".repeat(c.type.match(/\[\]/g)?.length ?? 0)} ${token(c.name)}${flags ? ` ${flags}` : ""}${c.nullable ? ' "NULL"' : ""}`;
  });
  return [`${header} {`, ...attributes, "  }"];
}

function edges(
  id: string,
  relations: ReturnType<typeof relatedTables>,
  ids: ReadonlyMap<ParsedTable, string>,
): string[] {
  return relations.flatMap(({ to, col }) => {
    const target = ids.get(to);
    return target ? [`  ${id} }o..${col.nullable ? "o|" : "||"} ${target} : "${label(col.name)}"`] : [];
  });
}

export function erdDocument(tables: readonly ParsedTable[], focus?: ParsedTable) {
  const lookup = new Map(tables.map((table) => [key(table.schema, table.name), table]));
  const visible = focus ? neighbors(focus, lookup) : new Set(lookup.values());
  const ordered = [...visible].sort((a, b) => key(a.schema, a.name).localeCompare(key(b.schema, b.name), "en"));
  const ids = new Map(ordered.map((table, index) => [table, `T${String(index + 1)}`]));
  return {
    entities: ordered.map((table) => ({
      id: ids.get(table) ?? "",
      label: table.schema ? `${table.schema}.${table.name}` : table.name,
      attributes: table.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        key: [...(column.primaryKey ? ["PK"] : []), ...(column.references ? ["FK"] : [])],
      })),
    })),
    relationships: ordered.flatMap((table) =>
      relatedTables(table, lookup).flatMap(({ to, col }) => {
        const target = ids.get(to);
        if (!target) return [];
        return [
          {
            from: ids.get(table) ?? "",
            to: target,
            fromCardinality: "many",
            toCardinality: "one",
            fromOptional: true,
            toOptional: col.nullable,
            label: col.name,
          },
        ];
      }),
    ),
  };
}
