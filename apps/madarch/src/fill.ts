import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { executableAgentRunner } from "./fill-agent-runner.ts";
import { adrKind } from "@madarch/plugin-adr";
import { databaseKind } from "@madarch/plugin-database";
import { directoryKind } from "@madarch/plugin-directory";
import { documentKind } from "@madarch/plugin-document";
import { fileKind } from "@madarch/plugin-file";
import { createFill } from "@madarch/plugin-fill";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";
import { glossaryTermKind } from "@madarch/plugin-glossary-term";
import { moduleFolderRelation, moduleKind } from "@madarch/plugin-module";
import { personKind } from "@madarch/plugin-person";
import { repositoryKind } from "@madarch/plugin-repository";
import { symbolKind } from "@madarch/plugin-symbol";
import { tableKind, writesTableRelation } from "@madarch/plugin-table";

const REPO_KINDS = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  person: personKind,
};
const MARKDOWN_KINDS = { document: documentKind, adr: adrKind, term: glossaryTermKind };
const DB_SCHEMA_KINDS = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };

const FILL_EXTRACTORS = [
  {
    id: "repo",
    token: fillRepo,
    pluginId: "fill.repo",
    create: () => createFillRepo({ kinds: REPO_KINDS, relations: { moduleFolder: moduleFolderRelation } }),
  },
  {
    id: "markdown",
    token: fillMarkdown,
    pluginId: "fill.markdown",
    create: () => createFillMarkdown({ kinds: MARKDOWN_KINDS }),
  },
  {
    id: "db-schema",
    token: fillDbSchema,
    pluginId: "fill.db-schema",
    create: () => createFillDbSchema({ kinds: DB_SCHEMA_KINDS, relations: { writesTable: writesTableRelation } }),
  },
] as const;

function parseDisabled(raw?: string): Set<string> {
  if (!raw?.trim()) return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function buildFillWiring(disabledEnv?: string, runnerPath?: string) {
  const disabled = parseDisabled(disabledEnv);
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id));
  const runner = runnerPath && !disabled.has("agent") ? executableAgentRunner(runnerPath) : undefined;
  const agentPlugins = runner ? [createFillAgent(runner)] : [];
  const producerTokens = active.map((entry) => entry.token);
  const requiredProducerTokens = runner ? [fillAgent] : [];
  const extractorGrants = Object.fromEntries(
    active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }]),
  );
  return {
    plugins: [
      ...active.map((entry) => entry.create()),
      ...agentPlugins,
      createFill({ producerTokens, requiredProducerTokens }),
    ],
    providers: [],
    grants: {
      ...extractorGrants,
      ...(runner ? { "fill.agent": { read: ["operations.v1"], provide: [fillAgent.name] } } : {}),
      "platform.fill": {
        read: [
          "operations.v1",
          "operations.registry.v1",
          ...[...producerTokens, ...requiredProducerTokens].map((token) => token.name),
        ],
        provide: ["fill.v1"],
      },
    },
    opReads: [] as string[],
  };
}
