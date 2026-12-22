export interface ParsedTable {
  readonly name: string;
  readonly schema: string | null;
  readonly dbms: string;
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly constraints: readonly string[];
}

const CREATE_TBL_RE =
  /\bCREATE\s+(?:(TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?([A-Za-z_][\w$]*)"?\.)?"?([A-Za-z_][\w$]*)"?)\s*\(/gi;
const DRIZZLE_TBL_RE = /\b(pgTable|sqliteTable|mysqlTable)\s*\(\s*["'`]([A-Za-z_][\w$-]*)["'`]/g;
const DRIZZLE_SCHEMA_RE = /\bpgSchema\s*\(\s*["'`]([A-Za-z_][\w$]*)["'`]\s*\)/;
const CONSTRAINT_RE = /\b(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK)\b/gi;

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function findParenEnd(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return openIdx;
}

function extractConstraints(body: string): string[] {
  const seen = new Set<string>();
  CONSTRAINT_RE.lastIndex = 0;
  for (let m = CONSTRAINT_RE.exec(body); m !== null; m = CONSTRAINT_RE.exec(body)) {
    const hit = m[1]?.replace(/\s+/g, " ").toUpperCase();
    if (hit) seen.add(hit);
  }
  return [...seen];
}

function detectDbmsFromSql(text: string): string {
  if (/\b(JSONB|TIMESTAMPTZ|TEXT\[\]|SERIAL|BIGSERIAL|pg_advisory)\b/i.test(text)) return "postgresql";
  if (/\bAUTOINCREMENT\b/i.test(text)) return "sqlite";
  if (/\bAUTO_INCREMENT\b/i.test(text)) return "mysql";
  return "sql";
}

function parseSqlTables(relPath: string, text: string): ParsedTable[] {
  const out: ParsedTable[] = [];
  const dbms = detectDbmsFromSql(text);
  CREATE_TBL_RE.lastIndex = 0;
  for (let m = CREATE_TBL_RE.exec(text); m !== null; m = CREATE_TBL_RE.exec(text)) {
    const temp = m[1]?.toUpperCase();
    if (temp === "TEMP" || temp === "TEMPORARY") continue;
    const tableName = m[3];
    if (!tableName) continue;
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findParenEnd(text, openIdx);
    const body = closeIdx > openIdx ? text.slice(openIdx + 1, closeIdx) : "";
    out.push({
      name: tableName,
      schema: m[2] ?? null,
      dbms,
      path: relPath,
      lineStart: lineAt(text, m.index),
      lineEnd: lineAt(text, Math.max(m.index, closeIdx)),
      constraints: extractConstraints(body),
    });
  }
  return out;
}

function drizzleDbms(fnName: string): string {
  if (fnName === "pgTable") return "postgresql";
  return fnName === "sqliteTable" ? "sqlite" : "mysql";
}

function parseDrizzleTables(relPath: string, text: string): ParsedTable[] {
  const out: ParsedTable[] = [];
  const schemaMatch = DRIZZLE_SCHEMA_RE.exec(text);
  const schemaName = schemaMatch?.[1] ?? null;
  DRIZZLE_TBL_RE.lastIndex = 0;
  for (let m = DRIZZLE_TBL_RE.exec(text); m !== null; m = DRIZZLE_TBL_RE.exec(text)) {
    const fnName = m[1];
    const tableName = m[2];
    if (!fnName || !tableName) continue;
    const openIdx = text.indexOf("(", m.index);
    const closeIdx = openIdx >= 0 ? findParenEnd(text, openIdx) : m.index + m[0].length;
    out.push({
      name: tableName,
      schema: schemaName,
      dbms: drizzleDbms(fnName),
      path: relPath,
      lineStart: lineAt(text, m.index),
      lineEnd: lineAt(text, Math.max(m.index, closeIdx)),
      constraints: [],
    });
  }
  return out;
}

export function parseSchemaFile(relPath: string, content: string, isSql: boolean): ParsedTable[] {
  const sqlTables = parseSqlTables(relPath, content);
  const drizzleTables = isSql ? [] : parseDrizzleTables(relPath, content);
  return [...sqlTables, ...drizzleTables];
}
