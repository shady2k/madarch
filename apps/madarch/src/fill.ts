import { createFillHandoffPlugin } from "./fill-handoffs.ts";
import { graph } from "@madarch/contract-graph";
import { platformEvents } from "@madarch/contract-queue";
import { operationRegistry, operations } from "@madarch/contract-operations";
import { aiFor, type AiTool } from "@madarch/contract-ai";
import { gitSource, worktreeSource } from "@madarch/contract-source";
import { prepareProposedStatement } from "@madarch/plugin-statement";
import { createFill } from "@madarch/plugin-fill";
import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";
import { createFileSource } from "@madarch/plugin-file-source";
import { createSourceExcerpt } from "@madarch/plugin-source-excerpt";
import { createGitSource, localSourceFolders, localSourcePolicy } from "@madarch/plugin-source-git";
import { createWorktreeSource } from "@madarch/plugin-source-worktree";
import { fillHandoffStore, type FillPlanEvent, type FillProducer } from "@madarch/contract-fill";
import { join } from "node:path";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  ADR_MATCH_RULES,
  DB_SCHEMA_DATABASE_FIELDS,
  DB_SCHEMA_KINDS,
  DB_SCHEMA_RELATIONS,
  DB_SCHEMA_TABLE_FIELDS,
  MARKDOWN_KINDS,
  MARKDOWN_RELATIONS,
  REPO_KINDS,
  REPO_RELATIONS,
  documentKindRules,
} from "./fill-kinds.ts";

const FILL_AGENT_AI = aiFor("fill.agent");
const FILL_EXTRACTORS = [
  {
    id: "repo",
    token: fillRepo,
    create: () => createFillRepo({ kinds: REPO_KINDS, relations: REPO_RELATIONS }),
  },
  {
    id: "markdown",
    token: fillMarkdown,
    create: () =>
      createFillMarkdown({
        kinds: MARKDOWN_KINDS,
        relations: MARKDOWN_RELATIONS,
        adrRules: ADR_MATCH_RULES,
        docKindRules: documentKindRules,
      }),
  },
  {
    id: "db-schema",
    token: fillDbSchema,
    create: () =>
      createFillDbSchema({
        kinds: DB_SCHEMA_KINDS,
        relations: DB_SCHEMA_RELATIONS,
        databaseFields: DB_SCHEMA_DATABASE_FIELDS,
        tableFields: DB_SCHEMA_TABLE_FIELDS,
      }),
  },
];

type ActiveExtractor = { readonly id: string; readonly token: ServiceToken<FillProducer>; readonly plugin: Plugin };

const parseDisabled = (raw?: string): Set<string> =>
  new Set(
    raw
      ? raw
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      : [],
  );

function buildFillGrants(active: readonly ActiveExtractor[], useAgent: boolean, fillPlugin: Plugin, live: boolean) {
  const producers = active.map((entry) => entry.token);
  return {
    ...Object.fromEntries(active.map((entry) => [entry.plugin.manifest.id, { read: [], provide: [entry.token] }])),
    [gitSource.name]: { read: [], provide: [gitSource] },
    [worktreeSource.name]: { read: [], provide: [worktreeSource] },
    "file-source": { read: [gitSource, operations, operationRegistry], provide: [] },
    "source-excerpt": { read: [gitSource, operations, operationRegistry], provide: [] },
    ...(useAgent
      ? {
          "fill.agent": { read: [], provide: [fillAgent] },
          "fill-handoffs": { read: [graph], provide: [fillHandoffStore] },
        }
      : {}),
    "platform.fill": {
      read: [
        ...(live ? [platformEvents] : []),
        operations,
        operationRegistry,
        gitSource,
        worktreeSource,
        ...producers,
        ...(useAgent ? [fillAgent, FILL_AGENT_AI, fillHandoffStore] : []),
      ],
      provide: fillPlugin.manifest.provides,
    },
  };
}

const catalogProducerId = (id: string) => (id === "agent" ? "fill.agent" : id);
function producerGate(enabled?: (workspace: string, id: string) => boolean) {
  return enabled
    ? { producerEnabled: (workspace: string, id: string) => enabled(workspace, catalogProducerId(id)) }
    : {};
}
type ConnectionOptions = NonNullable<NonNullable<Parameters<typeof createFill>[0]>["connections"]>;

function normalizeRepoUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed || !["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) return null;
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  const normalizedPath = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${normalizedPath}`;
}

export function matchConnection(
  items: readonly import("@madarch/contract-source").SourceConnection[],
  workspaceId: string,
  enabled: ConnectionOptions["enabled"],
  repository: { name: string | null; url: string | null },
) {
  if (!enabled(workspaceId, gitSource.name)) return undefined;
  const rawUrl = repository.url?.trim() ?? "";
  if (rawUrl) {
    const targetUrl = normalizeRepoUrl(rawUrl);
    if (!targetUrl) return undefined;
    const matches = items.filter(
      (item) => item.type === gitSource.name && normalizeRepoUrl(item.inspection.url) === targetUrl,
    );
    return matches.length === 1 ? matches[0] : undefined;
  }
  const matches = items.filter(
    (item) => item.type === gitSource.name && Boolean(repository.name && item.inspection.title === repository.name),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
function captureConnector(gitPlugin: Plugin) {
  let connector: import("@madarch/contract-source").SourceConnector | undefined;
  void gitPlugin.setup({
    manifest: { id: "capture", version: "0.0.0", requires: [], provides: [] },
    provide: (_tok: unknown, value: unknown) => {
      connector = value as import("@madarch/contract-source").SourceConnector;
    },
    get: () => undefined,
    effect: () => undefined,
  } as never);
  return connector;
}
export function repositoryResolver(
  gitPlugin: Plugin,
  store: ConnectionOptions["store"],
  enabled: ConnectionOptions["enabled"],
  cachePath: ConnectionOptions["cachePath"],
) {
  return async (
    workspaceId: string,
    repository: { name: string | null; url: string | null },
    selection: import("@madarch/contract-source").SourceSelection,
    signal: AbortSignal,
  ) => {
    const items = store.list(workspaceId) as readonly import("@madarch/contract-source").SourceConnection[];
    const match = matchConnection(items, workspaceId, enabled, repository);
    const connector = match ? captureConnector(gitPlugin) : undefined;
    if (!match || !connector) return null;
    const result = await connector.snapshotAt(
      match.location,
      cachePath(workspaceId, match.id),
      { ...selection, cachedOnly: true },
      signal,
    );
    signal.throwIfAborted();
    const afterItems = store.list(workspaceId) as readonly import("@madarch/contract-source").SourceConnection[];
    const afterMatch = matchConnection(afterItems, workspaceId, enabled, repository);
    if (!afterMatch || afterMatch.id !== match.id) throw new Error("Forbidden");
    return result;
  };
}
function sourceWiring(
  env: NodeJS.ProcessEnv,
  stateDir: string,
  store: ConnectionOptions["store"],
  enabled: ConnectionOptions["enabled"],
) {
  const sourceRoot = env.MADARCH_FILL_SOURCE_ROOT?.trim();
  const localRoots = split(env.MADARCH_SOURCE_LOCAL_ROOTS);
  const localPath = localSourcePolicy(localRoots);
  const folders = localSourceFolders(localRoots);
  const hosts = split(env.MADARCH_SOURCE_GIT_HOSTS);
  const transport = (url: URL): Readonly<Record<string, string>> =>
    url.protocol === "ssh:" && env.MADARCH_SOURCE_GIT_SSH_CONFIG
      ? {
          GIT_SSH_COMMAND:
            "ssh -F " + shellArg(env.MADARCH_SOURCE_GIT_SSH_CONFIG) + " -o BatchMode=yes -o StrictHostKeyChecking=yes",
        }
      : url.protocol === "https:" && env.MADARCH_SOURCE_GIT_ASKPASS
        ? { GIT_ASKPASS: env.MADARCH_SOURCE_GIT_ASKPASS }
        : {};
  const connections = {
    cachePath: (workspace: string, source: string) =>
      join(stateDir, "sources", safeSegment(workspace), safeSegment(source)),
    store,
    enabled,
    folders,
  };
  const gitPlugin = createGitSource(sourceRoot, { localPath, hosts, transport });
  const resolveRepository = repositoryResolver(gitPlugin, store, enabled, connections.cachePath);
  return {
    sourceRoot,
    connections,
    plugins: [
      gitPlugin,
      createWorktreeSource(undefined, localPath),
      createSourceExcerpt({ entityKind: REPO_KINDS.file }),
      createFileSource({ entityKind: REPO_KINDS.file, resolveRepository }),
    ],
  };
}
const agentFillOptions = (enabled: boolean) =>
  enabled ? { agentToken: fillAgent, prepareStatement: prepareProposedStatement, persistHandoffs: true } : {};

function deterministicFillOptions(
  active: readonly ActiveExtractor[],
  run?: NonNullable<Parameters<typeof createFill>[0]>["runDeterministic"],
) {
  if (!run) return {};
  return {
    runDeterministic: <T>(producerId: string, fn: () => Promise<T>): Promise<T> =>
      active.some((entry) => entry.id === producerId) ? run(producerId, fn) : fn(),
  };
}

function fillPluginOptions(args: {
  active: readonly ActiveExtractor[];
  connections: ConnectionOptions;
  live: boolean;
  pluginEnabled: ((workspaceId: string, id: string) => boolean) | undefined;
  progressSink: Map<string, (event: FillPlanEvent) => Promise<void>> | undefined;
  readTools: readonly AiTool[];
  resolveContentLanguage: ((workspaceId: string) => string | undefined) | undefined;
  sourceRoot: string | undefined;
  useAgent: boolean;
  runDeterministic?: (<T>(producerId: string, fn: () => Promise<T>) => Promise<T>) | undefined;
}): Parameters<typeof createFill>[0] {
  const {
    active,
    connections,
    live,
    pluginEnabled,
    progressSink,
    readTools,
    resolveContentLanguage,
    sourceRoot,
    useAgent,
    runDeterministic,
  } = args;
  return {
    live,
    ...(progressSink
      ? { onProgress: (runId: string, ev: FillPlanEvent) => progressSink.get(runId)?.(ev) ?? Promise.resolve() }
      : {}),
    producerTokens: active.map((entry) => entry.token),
    ...(sourceRoot ? { sourceRoot } : {}),
    connections,
    readTools,
    ...producerGate(pluginEnabled),
    ...agentFillOptions(useAgent),
    ...(resolveContentLanguage ? { resolveContentLanguage } : {}),
    ...deterministicFillOptions(active, runDeterministic),
  };
}
function fillWiringResult(
  active: readonly ActiveExtractor[],
  plugins: readonly Plugin[],
  fillPlugin: Plugin,
  useAgent: boolean,
  sourceRoot: string | undefined,
  live: boolean,
  progressSink: Map<string, (event: FillPlanEvent) => Promise<void>> | undefined,
) {
  return {
    plugins: [
      ...active.map((entry) => entry.plugin),
      ...(useAgent ? [createFillAgent(), createFillHandoffPlugin()] : []),
      ...plugins,
      fillPlugin,
    ],
    producerIds: [
      ...active.map(({ plugin }) => plugin.manifest.id.slice("fill.".length)),
      ...(useAgent ? ["fill.agent"] : []),
    ],
    fillSource: { connected: true, sourceRootConfigured: Boolean(sourceRoot) },
    progressSink,
    providers: [],
    grants: buildFillGrants(active, useAgent, fillPlugin, live),
    opReads: [] as ServiceToken<unknown>[],
  };
}
export function buildFillWiring(
  env: NodeJS.ProcessEnv,
  stateDir: string,
  store: ConnectionOptions["store"],
  readTools: readonly AiTool[],
  resolveContentLanguage?: (workspaceId: string) => string | undefined,
  pluginEnabled?: (workspaceId: string, id: string) => boolean,
  live = false,
  progressSink?: Map<string, (event: FillPlanEvent) => Promise<void>>,
  runDeterministic?: <T>(producerId: string, fn: () => Promise<T>) => Promise<T>,
) {
  const { sourceRoot, connections, plugins } = sourceWiring(env, stateDir, store, pluginEnabled ?? (() => true));
  const disabled = parseDisabled(env.MADARCH_FILL_DISABLED);
  const useAgent = !disabled.has("agent");
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id)).map(({ id, token, create }) => ({
    id,
    token,
    plugin: create(),
  }));
  const fillPlugin = createFill(
    fillPluginOptions({
      active,
      connections,
      live,
      pluginEnabled,
      progressSink,
      readTools,
      resolveContentLanguage,
      runDeterministic,
      sourceRoot,
      useAgent,
    }),
  );
  return fillWiringResult(active, plugins, fillPlugin, useAgent, sourceRoot, live, progressSink);
}

const split = (raw?: string) =>
  raw
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean) ?? [];
const shellArg = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const safeSegment = (id: string) => (id === "." || id === ".." ? id.replaceAll(".", "%2E") : encodeURIComponent(id));
