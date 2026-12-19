import { createFill, fillOperations } from "@madarch/plugin-fill";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";

const FILL_EXTRACTORS = [
  { id: "repo", token: fillRepo, pluginId: "fill.repo", create: createFillRepo },
  { id: "markdown", token: fillMarkdown, pluginId: "fill.markdown", create: createFillMarkdown },
  { id: "db-schema", token: fillDbSchema, pluginId: "fill.db-schema", create: createFillDbSchema },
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

export function buildFillWiring(disabledEnv?: string) {
  const disabled = parseDisabled(disabledEnv);
  const active = FILL_EXTRACTORS.filter((entry) => !disabled.has(entry.id));
  const producerTokens = active.map((entry) => entry.token);
  const extractorGrants = Object.fromEntries(
    active.map((entry) => [entry.pluginId, { read: [], provide: [entry.token.name] }]),
  );
  return {
    plugins: [...active.map((entry) => entry.create()), createFill({ producerTokens })],
    providers: [{ token: fillOperations, owner: "fill", prefix: "fill" }],
    grants: {
      ...extractorGrants,
      "platform.fill": {
        read: ["graph.v1", ...producerTokens.map((token) => token.name)],
        provide: ["fill.v1", fillOperations.name],
      },
    },
    opReads: [fillOperations.name],
  };
}
