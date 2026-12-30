import { erdDocument, relatedTables, tableLookupKey } from "./diagram.ts";
import type { FillBatch, FillEntityIntent, FillEvidence, FillIntent, FillRelationIntent } from "@madarch/contract-fill";
import { makeEvidence, sha256Hex, type SchemaRepo } from "./files.ts";
import { parseSchemaChanges, resolveSchemaChanges, type ParsedTable } from "./parse.ts";
const PRODUCER_ID = "db-schema";
export interface DbSchemaKinds {
  readonly repository: string;
  readonly file: string;
  readonly database: string;
  readonly table: string;
}
export interface DbSchemaRelations {
  readonly writesTable: string;
  readonly referencesTable: string;
  readonly contains: string;
}
export interface DbSchemaDatabaseFields {
  readonly name: string;
  readonly erDiagram: string;
}
export interface DbSchemaTableFields {
  readonly name: string;
  readonly schema: string;
  readonly constraint: string;
  readonly columns: string;
  readonly indexes: string;
  readonly erDiagram: string;
}
const MIGRATION_PATH_RE = /(migration|schema|statements)/i;
interface BuildCtx {
  readonly kinds: DbSchemaKinds;
  readonly relations: DbSchemaRelations;
  readonly databaseFields: DbSchemaDatabaseFields;
  readonly tableFields: DbSchemaTableFields;
  readonly repo: SchemaRepo;
  readonly repoRef: string;
  readonly dbRef: string;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly intents: FillIntent[];
  readonly seenRelations: Set<string>;
}

const refFor = (kind: string, ...parts: readonly string[]): string => `${kind}:${parts.join(":")}`;

function addEntity(ctx: BuildCtx, intent: FillEntityIntent): void {
  ctx.intents.push(intent);
}

function addRelation(ctx: BuildCtx, intent: FillRelationIntent): void {
  if (intent.fromRef === intent.toRef) return;
  const key = `${intent.relationType}|${intent.fromRef}|${intent.toRef}`;
  if (ctx.seenRelations.has(key)) return;
  ctx.seenRelations.add(key);
  ctx.intents.push(intent);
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
  const changes: ReturnType<typeof parseSchemaChanges> = [];
  const digests = new Map<string, string>();
  const migrationSet = new Set<string>();
  for (const file of repo.files) {
    digests.set(file.path, file.digest);
    const parsed = parseSchemaChanges(file.path, file.content, file.isSql);
    if (parsed.length === 0) continue;
    changes.push(...parsed);
    if (file.isSql || MIGRATION_PATH_RE.test(file.path)) migrationSet.add(file.path);
  }
  return { tables: resolveSchemaChanges(changes), digests, migrationPaths: [...migrationSet].sort() };
}

const tableIdentity = (table: ParsedTable): string => (table.schema ? `${table.schema}.${table.name}` : table.name);

function tableEvidence(ctx: BuildCtx, table: ParsedTable, digest: string): FillEvidence {
  return makeEvidence(
    ctx.repo.sourceName,
    table.path,
    table.lineStart,
    table.lineEnd,
    ctx.repo.commitSha,
    digest,
    ctx.verifiedAt,
  );
}

function addTable(
  ctx: BuildCtx,
  table: ParsedTable,
  digest: string,
  tables: readonly ParsedTable[],
  lookup: ReadonlyMap<string, ParsedTable>,
): void {
  const tableRef = refFor(ctx.kinds.table, ctx.repo.sourceName, tableIdentity(table));
  const fileRef = refFor(ctx.kinds.file, ctx.repo.sourceName, table.path);
  const ev = tableEvidence(ctx, table, digest);
  addEntity(ctx, {
    intent: "entity",
    ref: tableRef,
    entityKind: ctx.kinds.table,
    fields: {
      [ctx.tableFields.name]: tableIdentity(table),
      [ctx.tableFields.schema]: table.schema,
      [ctx.tableFields.constraint]: table.constraints,
      [ctx.tableFields.columns]: table.columns.map(({ references, ...column }) => ({
        ...column,
        references: references
          ? [references.schema, references.table, references.column].filter(Boolean).join(".")
          : null,
      })),
      [ctx.tableFields.indexes]: table.indexes,
      [ctx.tableFields.erDiagram]: JSON.stringify(erdDocument(tables, table)),
    },
    ownerRef: ctx.dbRef,
    ownerKind: ctx.kinds.database,
    evidence: ev,
    validFrom: ctx.validFrom,
  });
  addTableRelations(ctx, table, fileRef, tableRef, ev);
  addForeignKeys(ctx, table, lookup, tableRef, ev);
}

function addForeignKeys(
  ctx: BuildCtx,
  table: ParsedTable,
  lookup: ReadonlyMap<string, ParsedTable>,
  tableRef: string,
  ev: FillEvidence,
): void {
  for (const { to } of relatedTables(table, lookup)) {
    addRelation(ctx, {
      intent: "relation",
      relationType: ctx.relations.referencesTable,
      fromRef: tableRef,
      fromKind: ctx.kinds.table,
      toRef: refFor(ctx.kinds.table, ctx.repo.sourceName, tableIdentity(to)),
      toKind: ctx.kinds.table,
      evidence: ev,
      validFrom: ctx.validFrom,
    });
  }
}
function addTableRelations(
  ctx: BuildCtx,
  table: ParsedTable,
  fileRef: string,
  tableRef: string,
  ev: FillEvidence,
): void {
  addRelation(ctx, {
    intent: "relation",
    relationType: ctx.relations.contains,
    fromRef: ctx.dbRef,
    fromKind: ctx.kinds.database,
    toRef: tableRef,
    toKind: ctx.kinds.table,
    evidence: ev,
    validFrom: ctx.validFrom,
  });
  addRelation(ctx, {
    intent: "relation",
    relationType: ctx.relations.writesTable,
    fromRef: fileRef,
    fromKind: ctx.kinds.file,
    fromWhere: { path: table.path },
    fromOwner: { ref: ctx.repoRef, kind: ctx.kinds.repository, where: { name: ctx.repo.sourceName } },
    toRef: tableRef,
    toKind: ctx.kinds.table,
    evidence: ev,
    validFrom: ctx.validFrom,
  });
}

function addTables(
  ctx: BuildCtx,
  tables: readonly ParsedTable[],
  digests: ReadonlyMap<string, string>,
  fallbackDigest: string,
): void {
  const seen = new Set<string>();
  const lookup = new Map(tables.map((table) => [tableLookupKey(table.schema, table.name), table]));
  for (const table of tables) {
    const identity = tableIdentity(table);
    if (seen.has(identity)) continue;
    seen.add(identity);
    addTable(ctx, table, digests.get(table.path) ?? fallbackDigest, tables, lookup);
  }
}

function addDatabase(
  ctx: BuildCtx,
  tables: readonly ParsedTable[],
  migrationPaths: readonly string[],
  firstPath: string,
): string {
  const dbDigest = sha256Hex(`${ctx.repo.sourceName}:${ctx.repo.commitSha}:${tables.map(tableIdentity).join(",")}`);
  const dbEv = makeEvidence(ctx.repo.sourceName, firstPath, 1, 1, ctx.repo.commitSha, dbDigest, ctx.verifiedAt);
  addEntity(ctx, {
    intent: "entity",
    ref: ctx.dbRef,
    entityKind: ctx.kinds.database,
    fields: {
      [ctx.databaseFields.name]: ctx.repo.sourceName,
      [ctx.databaseFields.erDiagram]: JSON.stringify(erdDocument(tables)),
      migrations: migrationPaths.join(", ") || "not-described",
      dbms: chooseDbms(tables),
      path: firstPath,
    },
    ownerRef: ctx.repoRef,
    ownerKind: ctx.kinds.repository,
    ownerWhere: { name: ctx.repo.sourceName },
    evidence: dbEv,
    validFrom: ctx.validFrom,
  });
  return dbDigest;
}

export function buildSchemaBatch(
  repo: SchemaRepo,
  kinds: DbSchemaKinds,
  relations: DbSchemaRelations,
  tableFields: DbSchemaTableFields,
  validFrom: string,
  verifiedAt: string,
  databaseFields: DbSchemaDatabaseFields = tableFields,
): FillBatch {
  const { tables, digests, migrationPaths } = collectFindings(repo);
  const firstTable = tables[0];
  if (!firstTable) return { producerId: PRODUCER_ID, commitSha: repo.commitSha, intents: [] };
  const [repoRef, dbRef] = [refFor(kinds.repository, repo.sourceName), refFor(kinds.database, repo.sourceName)];
  const ctx: BuildCtx = {
    kinds,
    relations,
    databaseFields,
    tableFields,
    repo,
    repoRef,
    dbRef,
    validFrom,
    verifiedAt,
    intents: [],
    seenRelations: new Set(),
  };
  const dbDigest = addDatabase(ctx, tables, migrationPaths, migrationPaths[0] ?? firstTable.path);
  addTables(ctx, tables, digests, dbDigest);
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, intents: ctx.intents };
}
