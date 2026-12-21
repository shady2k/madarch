import { aiFor, type AiTool } from "@madarch/contract-ai";
import { gitSource, worktreeSource } from "@madarch/contract-source";
import { createFill } from "@madarch/plugin-fill";
import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";
import { createSourceExcerpt } from "@madarch/plugin-source-excerpt";
import { createGitSource } from "@madarch/plugin-source-git";
import { createWorktreeSource } from "@madarch/plugin-source-worktree";
import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  DB_SCHEMA_KINDS,
  MARKDOWN_KINDS,
  REPO_KINDS,
  moduleFolderRelation,
  writesTableRelation,
} from "./fill-kinds.ts";

const FILL_AGENT_AI = aiFor("fill.agent");
const FILL_EXTRACTORS = [
  { id: "repo", name: "Repository & Code Extractor", produces: Object.values(REPO_KINDS) },
  { id: "markdown", name: "Markdown, ADR & Glossary Extractor", produces: Object.values(MARKDOWN_KINDS) },
  {
    id: "db-schema",
    name: "SQL & Drizzle Schema Extractor",
    produces: [DB_SCHEMA_KINDS.database, DB_SCHEMA_KINDS.table],
    reads: [DB_SCHEMA_KINDS.repository, DB_SCHEMA_KINDS.file],
  },
] as const;

type FillExtractor = (typeof FILL_EXTRACTORS)[number];
type ActiveExtractor = {
  readonly token: ServiceToken<FillProducer>;
  readonly plugin: Plugin;
  readonly pluginId: string;
};

const parseDisabled = (raw?: string): Set<string> =>
  new Set(
    raw
      ? raw
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      : [],
  );

function createExtractor(entry: FillExtractor): ActiveExtractor {
  switch (entry.id) {
    case "repo":
      return {
        token: fillRepo,
        plugin: createFillRepo({ kinds: REPO_KINDS, relations: { moduleFolder: moduleFolderRelation } }),
        pluginId: "fill.repo",
      };
    case "markdown":
      return { token: fillMarkdown, plugin: createFillMarkdown({ kinds: MARKDOWN_KINDS }), pluginId: "fill.markdown" };
    case "db-schema":
      return {
        token: fillDbSchema,
        plugin: createFillDbSchema({ kinds: DB_SCHEMA_KINDS, relations: { writesTable: writesTableRelation } }),
        pluginId: "fill.db-schema",
      };
  }
}

function buildFillGrants(active: readonly ActiveExtractor[], useAgent: boolean) {
  const producerNames = active.map((entry) => entry.token.name);
  return {
    ...Object.fromEntries(active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }])),
    [gitSource.name]: { read: [], provide: [gitSource.name] },
    [worktreeSource.name]: { read: [], provide: [worktreeSource.name] },
    "source-excerpt": { read: [gitSource.name, "operations", "operations.registry"], provide: [] },
    ...(useAgent ? { "fill.agent": { read: [], provide: [fillAgent.name] } } : {}),
    "platform.fill": {
      read: [
        "operations",
        "operations.registry",
        gitSource.name,
        ...producerNames,
        ...(useAgent ? [fillAgent.name, FILL_AGENT_AI.name] : []),
      ],
      provide: ["fill"],
    },
  };
}

export function buildFillWiring(
  env: NodeJS.ProcessEnv,
  cwd: string,
  readTools: readonly AiTool[],
  resolveContentLanguage?: (workspaceId: string) => string | undefined,
) {
  const sourceRoot = env.MADARCH_FILL_SOURCE_ROOT?.trim() || cwd;
  const disabled = parseDisabled(env.MADARCH_FILL_DISABLED);
  const useAgent = !disabled.has("agent");
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id)).map(createExtractor);
  const producerTokens = active.map((entry) => entry.token);
  return {
    plugins: [
      ...active.map((entry) => entry.plugin),
      ...(useAgent ? [createFillAgent()] : []),
      createGitSource(sourceRoot),
      createWorktreeSource(sourceRoot),
      createSourceExcerpt(),
      createFill({
        producerTokens,
        sourceRoot,
        readTools,
        ...(useAgent ? { agentToken: fillAgent } : {}),
        ...(resolveContentLanguage ? { resolveContentLanguage } : {}),
      }),
    ],
    providers: [],
    grants: buildFillGrants(active, useAgent),
    opReads: [] as string[],
  };
}
