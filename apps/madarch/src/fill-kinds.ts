import { accountKind } from "@madarch/plugin-account";
import { commitKind } from "@madarch/plugin-commit";
import { adrKind } from "@madarch/plugin-adr";
import { databaseKind } from "@madarch/plugin-database";
import { directoryKind } from "@madarch/plugin-directory";
import { documentKind } from "@madarch/plugin-document";
import { fileKind } from "@madarch/plugin-file";
import { glossaryTermKind } from "@madarch/plugin-glossary-term";
import { moduleFolderRelation, moduleKind } from "@madarch/plugin-module";
import { repositoryKind } from "@madarch/plugin-repository";
import { symbolKind } from "@madarch/plugin-symbol";
import { tableKind, writesTableRelation } from "@madarch/plugin-table";

export const REPO_KINDS = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  account: accountKind,
  commit: commitKind,
};
export const MARKDOWN_KINDS = {
  document: documentKind,
  adr: adrKind,
  term: glossaryTermKind,
  file: fileKind,
  repository: repositoryKind,
};
export const DB_SCHEMA_KINDS = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };

export { moduleFolderRelation, writesTableRelation };
