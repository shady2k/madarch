import type { ParsedTable } from "./table.ts";

const key = (schema: string | null, name: string) => JSON.stringify([schema, name]);
const label = (value: string) => value.replaceAll(/[^\p{L}\p{N}_. -]/gu, "_");
const token = (value: string) => `_${value.replaceAll(/[^a-zA-Z0-9_]/g, "_")}`;

export function erDiagram(tables: readonly ParsedTable[], focus?: ParsedTable): string {
  const byName = new Map(tables.map((t) => [key(t.schema, t.name), t]));
  const related = (t: ParsedTable) =>
    t.columns.flatMap((col) => {
      const r = col.references;
      if (!r) return [];
      const to = byName.get(key(r.schema ?? t.schema, r.table)) ?? byName.get(key(r.schema, r.table));
      return to ? [{ to, col }] : [];
    });
  const visible = focus ? new Set([focus, ...related(focus).map(({ to }) => to)]) : new Set(byName.values());
  const ordered = [...visible].sort((a, b) => key(a.schema, a.name).localeCompare(key(b.schema, b.name), "en"));
  const ids = new Map(ordered.map((t, i) => [t, `T${i + 1}`]));
  const lines = ["erDiagram"];
  for (const t of ordered) {
    const id = ids.get(t);
    const name = label(t.schema ? `${t.schema}.${t.name}` : t.name);
    const header = `  ${id}["${name}"]`;
    if (!focus || !t.columns.length) lines.push(header);
    else {
      lines.push(`${header} {`);
      for (const c of t.columns) {
        const flags = [c.primaryKey ? "PK" : "", c.references ? "FK" : ""].filter(Boolean).join(",");
        lines.push(`    ${token(c.type)} ${token(c.name)}${flags ? ` ${flags}` : ""}`);
      }
      lines.push("  }");
    }
    for (const { to, col } of related(t)) {
      const target = ids.get(to);
      if (target && (!focus || t === focus))
        lines.push(`  ${id} }o..${col.nullable ? "o|" : "||"} ${target} : "${label(col.name)}"`);
    }
  }
  return lines.join("\n");
}
