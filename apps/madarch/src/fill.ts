import { dirname, join, resolve } from "node:path";
import { aiFor } from "@madarch/contract-ai";
import { gitSource, worktreeSource } from "@madarch/contract-source";
import { createFill } from "@madarch/plugin-fill";
import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { isolatedProducer, type FillSandbox } from "@madarch/plugin-fill-sandbox";
import { createGitSource } from "@madarch/plugin-source-git";
import { createWorktreeSource } from "@madarch/plugin-source-worktree";
import { DB_SCHEMA_KINDS, MARKDOWN_KINDS, REPO_KINDS } from "./fill-kinds.ts";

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

function parseDisabled(raw?: string): Set<string> {
  if (!raw?.trim()) return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

function sandboxFromEnv(env: NodeJS.ProcessEnv): FillSandbox | undefined {
  const [worker, guard] = [env.MADARCH_FILL_WORKER, env.MADARCH_FILL_GUARD];
  if (worker || guard) return worker && guard ? { executable: worker, guard } : undefined;
  const directory = import.meta.dir.startsWith("/$bunfs/")
    ? dirname(process.execPath)
    : resolve(import.meta.dir, "../../../.tmp/fill-worker");
  return { executable: join(directory, "worker"), guard: join(directory, "guard.so") };
}

export function buildFillWiring(
  env: NodeJS.ProcessEnv,
  cwd: string,
  resolveContentLanguage?: (workspaceId: string) => string | undefined,
) {
  const [sourceRoot, sandbox] = [env.MADARCH_FILL_SOURCE_ROOT?.trim() || cwd, sandboxFromEnv(env)];
  const disabled = parseDisabled(env.MADARCH_FILL_DISABLED);
  const useAgent = !disabled.has("agent");
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id)).map((entry) =>
    isolatedProducer(entry, sandbox),
  );
  const producerTokens = active.map((entry) => entry.token);
  const extractorGrants = Object.fromEntries(
    active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }]),
  );
  return {
    plugins: [
      ...active.map((entry) => entry.plugin),
      ...(useAgent ? [createFillAgent()] : []),
      createGitSource(sourceRoot),
      createWorktreeSource(sourceRoot),
      createFill({
        producerTokens,
        sourceRoot,
        ...(useAgent ? { agentToken: fillAgent } : {}),
        ...(resolveContentLanguage ? { resolveContentLanguage } : {}),
      }),
    ],
    providers: [],
    grants: {
      ...extractorGrants,
      [gitSource.name]: { read: [], provide: [gitSource.name] },
      [worktreeSource.name]: { read: [], provide: [worktreeSource.name] },
      ...(useAgent ? { "fill.agent": { read: [], provide: [fillAgent.name] } } : {}),
      "platform.fill": {
        read: [
          "operations",
          "operations.registry",
          gitSource.name,
          ...producerTokens.map((token) => token.name),
          ...(useAgent ? [fillAgent.name, FILL_AGENT_AI.name] : []),
        ],
        provide: ["fill"],
      },
    },
    opReads: [] as string[],
  };
}
