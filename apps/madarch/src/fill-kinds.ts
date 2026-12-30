import { accountKind } from "@madarch/plugin-account";
import { ADR_MATCH_RULES, adrKind } from "@madarch/plugin-adr";
import { authoredByRelation, commitKind, commitRelation } from "@madarch/plugin-commit";
import { databaseContainsRelation, databaseFieldKeys, databaseKind } from "@madarch/plugin-database";
import { directoryKind } from "@madarch/plugin-directory";
import { describesRelation, documentKind, documentKindRules, documentsRelation } from "@madarch/plugin-document";
import { containsRelation, fileKind, importsRelation } from "@madarch/plugin-file";
import { moduleFolderRelation, moduleKind } from "@madarch/plugin-module";
import { repositoryContainsRelation, repositoryKind } from "@madarch/plugin-repository";
import { symbolKind } from "@madarch/plugin-symbol";
import { referencesTableRelation, tableFieldKeys, tableKind, writesTableRelation } from "@madarch/plugin-table";

export const REPO_KINDS = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  account: accountKind,
  commit: commitKind,
};
export const REPO_RELATIONS = {
  moduleFolder: moduleFolderRelation,
  contains: containsRelation,
  codeContains: repositoryContainsRelation,
  imports: importsRelation,
  authoredBy: authoredByRelation,
  commit: commitRelation,
};
export const MARKDOWN_KINDS = {
  document: documentKind,
  adr: adrKind,
  file: fileKind,
  repository: repositoryKind,
};
export const MARKDOWN_RELATIONS = {
  documents: documentsRelation,
  describes: describesRelation,
};
export const DB_SCHEMA_KINDS = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
export const DB_SCHEMA_RELATIONS = {
  writesTable: writesTableRelation,
  referencesTable: referencesTableRelation,
  contains: databaseContainsRelation,
};
export const DB_SCHEMA_DATABASE_FIELDS = databaseFieldKeys;
export const DB_SCHEMA_TABLE_FIELDS = tableFieldKeys;

export { ADR_MATCH_RULES, documentKindRules, moduleFolderRelation, writesTableRelation };
