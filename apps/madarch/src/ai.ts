import { aiFor, aiProvider, aiStore, type AiPolicy } from "@madarch/contract-ai";
import { createAiPlatform } from "@madarch/plugin-ai";
import {
  createOpenAiCompatible,
  DEFAULT_OPENAI_DRIVER_ID,
  type OpenAiProfile,
} from "@madarch/plugin-ai-openai-compatible";
import { createMemoryAiStorage, createPostgresAiStorage } from "@madarch/plugin-ai-storage";
import type { Host } from "./host.ts";

const CONSUMERS = ["fill.agent"] as const;

function parseJsonArray(raw: string | undefined): readonly unknown[] {
  if (!raw?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function buildAiWiring(
  host: Host,
  pgUrl: string | undefined,
  env: NodeJS.ProcessEnv,
  verifiedProfiles: NonNullable<Parameters<typeof createOpenAiCompatible>[0]["verifiedProfiles"]> = [],
) {
  const profiles = parseJsonArray(env.MADARCH_AI_PROFILES) as readonly OpenAiProfile[];
  const policies = parseJsonArray(env.MADARCH_AI_POLICIES) as readonly AiPolicy[];
  const isPg = Boolean(pgUrl);
  const storePlugin = isPg ? createPostgresAiStorage(policies) : createMemoryAiStorage(policies);
  const storeGrant = isPg
    ? { "ai-storage-postgres": { read: ["storage"], provide: [aiStore.name] } }
    : { "ai-storage-memory": { read: [], provide: [aiStore.name] } };
  const driverPlugin = profiles.length > 0 ? [createOpenAiCompatible({ profiles, verifiedProfiles })] : [];
  const driverToken = aiProvider(DEFAULT_OPENAI_DRIVER_ID);
  const driverIds = profiles.length > 0 ? [DEFAULT_OPENAI_DRIVER_ID] : [];
  const driverGrant =
    profiles.length > 0 ? { [`ai.${DEFAULT_OPENAI_DRIVER_ID}`]: { read: [], provide: [driverToken.name] } } : {};
  return {
    plugins: [storePlugin, ...driverPlugin, createAiPlatform({ host, consumers: CONSUMERS, driverIds })],
    grants: {
      ...storeGrant,
      ...driverGrant,
      "platform.ai": {
        read: [aiStore.name, ...(profiles.length > 0 ? [driverToken.name] : [])],
        provide: CONSUMERS.map((id) => aiFor(id).name),
      },
    },
  };
}
