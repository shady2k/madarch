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
  {
    id: "repo",
    token: fillRepo,
    create: () => createFillRepo({ kinds: REPO_KINDS, relations: { moduleFolder: moduleFolderRelation } }),
  },
  { id: "markdown", token: fillMarkdown, create: () => createFillMarkdown({ kinds: MARKDOWN_KINDS }) },
  {
    id: "db-schema",
    token: fillDbSchema,
    create: () => createFillDbSchema({ kinds: DB_SCHEMA_KINDS, relations: { writesTable: writesTableRelation } }),
  },
];

type ActiveExtractor = { readonly token: ServiceToken<FillProducer>; readonly plugin: Plugin };

const parseDisabled = (raw?: string): Set<string> =>
  new Set(
    raw
      ? raw
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      : [],
  );

function buildFillGrants(active: readonly ActiveExtractor[], useAgent: boolean) {
  const producerNames = active.map((entry) => entry.token.name);
  return {
    ...Object.fromEntries(active.map((entry) => [entry.plugin.manifest.id, { read: [], provide: [entry.token.name] }])),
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

const catalogProducerId = (id: string) => (id === "agent" ? "fill.agent" : id);
function producerGate(enabled?: (workspace: string, id: string) => boolean) {
  return enabled
    ? { producerEnabled: (workspace: string, id: string) => enabled(workspace, catalogProducerId(id)) }
    : {};
}
export function buildFillWiring(
  env: NodeJS.ProcessEnv,
  cwd: string,
  readTools: readonly AiTool[],
  resolveContentLanguage?: (workspaceId: string) => string | undefined,
  pluginEnabled?: (workspaceId: string, id: string) => boolean,
) {
  const sourceRoot = env.MADARCH_FILL_SOURCE_ROOT?.trim() || cwd;
  const disabled = parseDisabled(env.MADARCH_FILL_DISABLED);
  const useAgent = !disabled.has("agent");
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id)).map(({ token, create }) => ({
    token,
    plugin: create(),
  }));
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
        ...producerGate(pluginEnabled),
        ...(useAgent ? { agentToken: fillAgent } : {}),
        ...(resolveContentLanguage ? { resolveContentLanguage } : {}),
      }),
    ],
    producerIds: [
      ...active.map(({ plugin }) => plugin.manifest.id.slice("fill.".length)),
      ...(useAgent ? ["fill.agent"] : []),
    ],
    providers: [],
    grants: buildFillGrants(active, useAgent),
    opReads: [] as string[],
  };
}
