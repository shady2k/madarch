import type { FillEdgeFact, FillEvidence, FillFact, FillFactBatch, FillNodeFact } from "@madarch/contract-fill";
import { edgeId, entityId, makeEvidence, sha256Hex, type SchemaRepo } from "./files.ts";
import { parseSchemaFile, type ParsedTable } from "./parse.ts";

const PRODUCER_ID = "db-schema";
const MIGRATION_PATH_RE = /(migration|schema|statements)/i;

interface BuildCtx {
  readonly repo: SchemaRepo;
  readonly repoId: string;
  readonly dbId: string;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly facts: FillFact[];
  readonly seenEdges: Set<string>;
}

function addNode(ctx: BuildCtx, type: string, id: string, value: Record<string, unknown>, ev: FillEvidence): void {
  const fact: FillNodeFact = {
    kind: "node",
    entityType: type,
    id,
    value: { ...value, version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
}

function addEdge(ctx: BuildCtx, relType: string, fromId: string, toId: string, ev: FillEvidence): void {
  if (fromId === toId) return;
  const id = edgeId(relType, fromId, toId);
  if (ctx.seenEdges.has(id)) return;
  ctx.seenEdges.add(id);
  const fact: FillEdgeFact = {
    kind: "edge",
    relationType: relType,
    id,
    fromId,
    toId,
    value: { version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
}

function chooseDbms(tables: readonly ParsedTable[]): string {
  const found = new Set(tables.map((t) => t.dbms));
  if (found.has("postgresql")) return "postgresql";
  if (found.has("sqlite")) return "sqlite";
  return found.has("mysql") ? "mysql" : "sql";
}

function collectFindings(repo: SchemaRepo): {
  tables: ParsedTable[];
  digests: Map<string, string>;
  migrationPaths: string[];
} {
  const tables: ParsedTable[] = [];
  const digests = new Map<string, string>();
  const migrationSet = new Set<string>();
  for (const file of repo.files) {
    digests.set(file.path, file.digest);
    const parsed = parseSchemaFile(file.path, file.content, file.isSql);
    if (parsed.length === 0) continue;
    tables.push(...parsed);
    if (file.isSql || MIGRATION_PATH_RE.test(file.path)) migrationSet.add(file.path);
  }
  return { tables, digests, migrationPaths: [...migrationSet].sort() };
}

function addTable(ctx: BuildCtx, table: ParsedTable, digest: string): void {
  const tableId = entityId("table", [table.name, ctx.dbId]);
  const ev = makeEvidence(
    ctx.repo.sourceName,
    table.path,
    table.lineStart,
    table.lineEnd,
    ctx.repo.commitSha,
    digest,
    ctx.verifiedAt,
  );
  const vals = {
    name: table.name,
    title: table.name,
    schema: table.schema,
    constraint: table.constraints,
    sourcePath: table.path,
  };
  addNode(ctx, "table", tableId, vals, ev);
  addEdge(ctx, "contains", ctx.dbId, tableId, ev);
  addEdge(ctx, "code.table-database", tableId, ctx.dbId, ev);
  addEdge(ctx, "code.writes-table", entityId("file", [table.path, ctx.repoId]), tableId, ev);
}

function addTables(
  ctx: BuildCtx,
  tables: readonly ParsedTable[],
  digests: ReadonlyMap<string, string>,
  fallbackDigest: string,
): void {
  const seen = new Set<string>();
  for (const table of tables) {
    const key = `${table.schema ?? ""}:${table.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    addTable(ctx, table, digests.get(table.path) ?? fallbackDigest);
  }
}

export function buildSchemaBatch(repo: SchemaRepo, validFrom: string, verifiedAt: string): FillFactBatch {
  const { tables, digests, migrationPaths } = collectFindings(repo);
  const firstTable = tables[0];
  if (!firstTable) return { producerId: PRODUCER_ID, commitSha: repo.commitSha, facts: [] };
  const repoId = entityId("repository", [repo.sourceName, null]);
  const dbId = entityId("database", [repo.sourceName, repoId]);
  const ctx: BuildCtx = { repo, repoId, dbId, validFrom, verifiedAt, facts: [], seenEdges: new Set() };
  const firstPath = migrationPaths[0] ?? firstTable.path;
  const dbDigest = sha256Hex(`${repo.sourceName}:${repo.commitSha}:${tables.map((t) => t.name).join(",")}`);
  const dbEv = makeEvidence(repo.sourceName, firstPath, 1, 1, repo.commitSha, dbDigest, verifiedAt);
  const vals = {
    name: repo.sourceName,
    title: repo.sourceName,
    migrations: migrationPaths.join(", ") || "not-described",
    dbms: chooseDbms(tables),
    path: firstPath,
  };
  addNode(ctx, "database", dbId, vals, dbEv);
  addEdge(ctx, "code.database-repository", dbId, repoId, dbEv);
  addTables(ctx, tables, digests, dbDigest);
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, facts: ctx.facts };
}
