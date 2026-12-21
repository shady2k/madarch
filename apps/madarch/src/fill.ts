import { dirname, join, resolve } from "node:path";
import { gitSource, worktreeSource } from "@madarch/contract-source";
import { createGitSource } from "@madarch/plugin-source-git";
import { createWorktreeSource } from "@madarch/plugin-source-worktree";
import { createFillAgent, fillAgent } from "@madarch/plugin-fill-agent";
import { executableAgentRunner } from "./fill-agent-runner.ts";
import { createSourceExcerpt } from "@madarch/plugin-source-excerpt";
import { createFill } from "@madarch/plugin-fill";
import { DB_SCHEMA_KINDS, MARKDOWN_KINDS, REPO_KINDS } from "./fill-kinds.ts";
import { isolatedProducer, type FillSandbox } from "@madarch/plugin-fill-sandbox";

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
const sourceGrants = {
  [gitSource.name]: { read: [], provide: [gitSource.name] },
  [worktreeSource.name]: { read: [], provide: [worktreeSource.name] },
  "source-excerpt": { read: [gitSource.name, "operations", "operations.registry"], provide: [] },
};
export function buildFillWiring(env: NodeJS.ProcessEnv, cwd: string) {
  const [sourceRoot, sandbox] = [env.MADARCH_FILL_SOURCE_ROOT?.trim() || cwd, sandboxFromEnv(env)];
  const disabled = parseDisabled(env.MADARCH_FILL_DISABLED);
  const runnerPath = env.MADARCH_FILL_AGENT_RUNNER;
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id)).map((entry) =>
    isolatedProducer(entry, sandbox),
  );
  const runner = runnerPath && !disabled.has("agent") ? executableAgentRunner(runnerPath) : undefined;
  const producerTokens = active.map((entry) => entry.token);
  const requiredProducerTokens = runner ? [fillAgent] : [];
  const extractorGrants = Object.fromEntries(
    active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }]),
  );
  return {
    plugins: [
      ...active.map((entry) => entry.plugin),
      ...(runner ? [createFillAgent(runner)] : []),
      createGitSource(sourceRoot),
      createWorktreeSource(sourceRoot),
      createSourceExcerpt(),
      createFill({ producerTokens, requiredProducerTokens, sourceRoot }),
    ],
    providers: [],
    grants: {
      ...extractorGrants,
      ...sourceGrants,
      ...(runner ? { "fill.agent": { read: ["operations"], provide: [fillAgent.name] } } : {}),
      "platform.fill": {
        read: [
          "operations",
          "operations.registry",
          gitSource.name,
          ...[...producerTokens, ...requiredProducerTokens].map((token) => token.name),
        ],
        provide: ["fill"],
      },
    },
    opReads: [] as string[],
  };
}
