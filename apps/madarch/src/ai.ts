import { basename } from "node:path";
import { operationRegistry } from "@madarch/contract-operations";
import { storageGrant } from "@madarch/plugin-postgres";
import { aiFor, aiProvider, aiStore, type AiPolicy } from "@madarch/contract-ai";
import { createAiPlatform } from "@madarch/plugin-ai";
import { createAcpProvider, DEFAULT_ACP_DRIVER_ID, type AcpProfile } from "@madarch/plugin-ai-acp";
import { createMemoryAiStorage, createPostgresAiStorage } from "@madarch/plugin-ai-storage";
import { z } from "zod";
import type { Host } from "./host.ts";

const CONSUMERS = ["fill.agent", "translation"] as const;

const optionalText = z.string().exactOptional();
const optionalNumber = z.number().exactOptional();
const optionalStrings = z.array(z.string()).exactOptional();
const profilesSchema = z.array(
  z.object({
    id: z.string(),
    command: z.string(),
    args: optionalStrings,
    cwd: optionalText,
    envAllowlist: optionalStrings,
    graceMs: optionalNumber,
    termMs: optionalNumber,
    killMs: optionalNumber,
  }),
) satisfies z.ZodType<readonly AcpProfile[]>;
const policiesSchema = z.array(
  z.object({
    workspaceId: z.string(),
    enabled: z.boolean(),
    profileId: optionalText,
    driverId: optionalText,
    presetId: optionalText,
    model: optionalText,
    thoughtLevel: optionalText,
    maxTurns: optionalNumber,
    maxTokens: optionalNumber,
    timeoutMs: optionalNumber,
  }),
) satisfies z.ZodType<readonly AiPolicy[]>;

type AiConfigKey = "MADARCH_AI_PROFILES" | "MADARCH_AI_POLICIES";
function readAiConfig<T>(env: NodeJS.ProcessEnv, key: AiConfigKey, schema: z.ZodType<T[]>): T[] {
  const raw = env[key];
  if (!raw?.trim()) return [];
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    throw new Error(`Invalid ${key} configuration`);
  }
}

export function buildAiWiring(host: Host, pgUrl: string | undefined, env: NodeJS.ProcessEnv) {
  const profiles = readAiConfig(env, "MADARCH_AI_PROFILES", profilesSchema);
  const policies = readAiConfig(env, "MADARCH_AI_POLICIES", policiesSchema);
  const isPg = Boolean(pgUrl);
  const storePlugin = isPg ? createPostgresAiStorage(policies) : createMemoryAiStorage(policies);
  const storeGrant = isPg
    ? { "ai-storage-postgres": { read: [storageGrant], provide: [aiStore] } }
    : { "ai-storage-memory": { read: [], provide: [aiStore] } };
  const driverPlugin = [createAcpProvider({ profiles })];
  const driverToken = aiProvider(DEFAULT_ACP_DRIVER_ID);
  const driverIds = [DEFAULT_ACP_DRIVER_ID];
  const driverGrant = { [`ai.${DEFAULT_ACP_DRIVER_ID}`]: { read: [], provide: [driverToken] } };
  const settingsProfiles = profiles.map(({ id, command }) => ({
    id,
    label: id,
    command: basename(command),
    driverId: DEFAULT_ACP_DRIVER_ID,
  }));
  return {
    plugins: [
      storePlugin,
      ...driverPlugin,
      createAiPlatform({ host, consumers: CONSUMERS, driverIds, profiles: settingsProfiles }),
    ],
    grants: {
      ...storeGrant,
      ...driverGrant,
      "platform.ai": {
        read: [operationRegistry, aiStore, driverToken],
        provide: CONSUMERS.map((id) => aiFor(id)),
      },
    },
  };
}
