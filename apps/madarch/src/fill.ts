import { aiFor } from "@madarch/contract-ai";
import { operations } from "@madarch/contract-operations";
import { adrKind } from "@madarch/plugin-adr";
import { databaseKind } from "@madarch/plugin-database";
import { directoryKind } from "@madarch/plugin-directory";
import { documentKind } from "@madarch/plugin-document";
import { fileKind } from "@madarch/plugin-file";
import { createFill } from "@madarch/plugin-fill";
import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";
import { glossaryTermKind } from "@madarch/plugin-glossary-term";
import { moduleFolderRelation, moduleKind } from "@madarch/plugin-module";
import { personKind } from "@madarch/plugin-person";
import { repositoryKind } from "@madarch/plugin-repository";
import { symbolKind } from "@madarch/plugin-symbol";
import { tableKind, writesTableRelation } from "@madarch/plugin-table";
import { createFillAgentExecutor, fillAgentExecutor } from "./fill-agent.ts";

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
const FILL_AGENT_AI = aiFor("fill.agent");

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

function parseLanguageMap(raw?: string): Readonly<Record<string, string>> {
  if (!raw?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.trim()),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

export function buildFillWiring(disabledEnv?: string, env: NodeJS.ProcessEnv = process.env) {
  const disabled = parseDisabled(disabledEnv);
  const langMap = parseLanguageMap(env.MADARCH_WORKSPACE_LANGUAGES);
  const defaultLang = env.MADARCH_CONTENT_LANGUAGE?.trim() || undefined;
  const resolveContentLanguage = (workspaceId: string) => langMap[workspaceId] ?? defaultLang;
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id));
  const useAgent = !disabled.has("agent");
  const producerTokens = [...active.map((entry) => entry.token), ...(useAgent ? [fillAgentExecutor] : [])];
  const extractorGrants = Object.fromEntries(
    active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }]),
  );
  return {
    plugins: [
      ...active.map((entry) => entry.create()),
      ...(useAgent ? [createFillAgent(), createFillAgentExecutor({ resolveContentLanguage })] : []),
      createFill({ producerTokens }),
    ],
    providers: [],
    grants: {
      ...extractorGrants,
      ...(useAgent
        ? {
            "fill.agent": { read: [], provide: [fillAgent.name] },
            "fill.agent.executor": {
              read: [operations.name, fillAgent.name, FILL_AGENT_AI.name],
              provide: [fillAgentExecutor.name],
            },
          }
        : {}),
      "platform.fill": {
        read: ["operations", "operations.registry", ...producerTokens.map((token) => token.name)],
        provide: ["fill"],
      },
    },
    opReads: [] as string[],
  };
}
