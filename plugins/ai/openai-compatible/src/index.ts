import { AiError, aiProvider, type AiProvider } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import { validateTokenBound, type OpenAiTokenBound } from "./codec.ts";
import { createOpenAiSession } from "./session.ts";

export interface OpenAiProfile {
  readonly id: string;
  readonly baseURL: string;
  readonly model: string;
  readonly apiKeyRef?: string;
  readonly allowNoKey?: boolean;

}

interface OpenAiCompatibleOptions {
  readonly driverId?: string;
  readonly profiles: readonly OpenAiProfile[];
  readonly resolveSecret?: (ref: string) => string | undefined;
  readonly fetch?: typeof fetch;
  readonly verifiedProfiles?: readonly (Pick<OpenAiProfile, "id" | "baseURL" | "model"> & { bound: OpenAiTokenBound })[];
}

export const DEFAULT_OPENAI_DRIVER_ID = "openai-compatible";

function validateProfile(profile: OpenAiProfile) {
  const [id, baseURL, model] = [profile.id.trim(), profile.baseURL.trim(), profile.model.trim()];
  if (!id || !baseURL || !model) throw new Error(`Invalid OpenAI-compatible profile: ${profile.id}`);
  if (!/^https?:\/\//i.test(baseURL)) throw new Error(`Invalid baseURL for profile: ${id}`);
  return Object.freeze({ id, baseURL, model, apiKeyRef: profile.apiKeyRef, allowNoKey: profile.allowNoKey });
}

function resolveApiKey(profile: Pick<ReturnType<typeof validateProfile>, "id" | "apiKeyRef" | "allowNoKey">, resolver: (ref: string) => string | undefined): string {
  if (!profile.apiKeyRef) {
    if (profile.allowNoKey) return "local-no-key";
    throw new AiError("provider_unavailable", `Missing secret reference for AI profile: ${profile.id}`);
  }
  const secret = resolver(profile.apiKeyRef)?.trim();
  if (!secret) throw new AiError("provider_unavailable", `Unresolved host secret for AI profile: ${profile.id}`);
  return secret;
}

export function createOpenAiCompatible(options: OpenAiCompatibleOptions): Plugin {
  const driverId = options.driverId?.trim() || DEFAULT_OPENAI_DRIVER_ID;
  const token = aiProvider(driverId);
  const profiles = new Map(options.profiles.map((p) => [p.id.trim(), validateProfile(p)] as const));
  const verified = options.verifiedProfiles?.map((p) => ({ ...p, bound: validateTokenBound(p.bound, p.id) }));
  const resolver = options.resolveSecret ?? ((ref: string) => process.env[ref]);
  const provider: AiProvider = Object.freeze<AiProvider>({
    driverId,
    open(input, signal) {
      if (signal.aborted) return Promise.reject(new AiError("cancelled", "AI open cancelled"));
      const profile = profiles.get(input.profileId);
      if (!profile)
        return Promise.reject(new AiError("provider_unavailable", `Unknown AI profile: ${input.profileId}`));
      const match = verified?.find((p) => p.id === profile.id && p.model === profile.model && p.baseURL === profile.baseURL);
      const apiKey = match?.bound ? resolveApiKey(profile, resolver) : "disabled";
      return Promise.resolve(
        createOpenAiSession({
          baseURL: profile.baseURL,
          model: profile.model,
          apiKey,
          ...(match?.bound ? { tokenBound: match.bound } : {}),
          ...(options.fetch ? { fetch: options.fetch } : {}),
          instructions: input.instructions,
          tools: input.tools,
        }),
      );
    },
  });
  return {
    manifest: { id: `ai.${driverId}`, requires: [], provides: [token.name] },
    setup: (ctx) => void ctx.provide(token, provider),
  };
}
