import { AiError, aiProvider, type AiProvider } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import type { AcpProcessSpawner, AcpProfile } from "./process.ts";
import { probeAcpProfile } from "./probe.ts";
import { createAcpSession } from "./session.ts";

export type { AcpProfile } from "./process.ts";
export const DEFAULT_ACP_DRIVER_ID = "acp";
interface AcpOptions {
  readonly driverId?: string;
  readonly profiles: readonly AcpProfile[];
  readonly spawn?: AcpProcessSpawner;
}
export function createAcpProvider(options: AcpOptions): Plugin {
  const driverId = options.driverId ?? DEFAULT_ACP_DRIVER_ID;
  const profiles = new Map(options.profiles.map((p) => [p.id, Object.freeze({ ...p })]));
  const usedRuns = new Set<string>();
  const token = aiProvider(driverId);
  const provider: AiProvider = Object.freeze<AiProvider>({
    driverId,
    getConfigOptions(profileId, signal) {
      const profile = profiles.get(profileId);
      if (!profile || !profile.command.trim())
        return Promise.reject(new AiError("provider_unavailable", "ACP profile missing"));
      return probeAcpProfile(profile, signal, options.spawn);
    },
    open(input, signal) {
      if (signal.aborted) return Promise.reject(new AiError("cancelled", "ACP open cancelled"));
      const profile = profiles.get(input.profileId);
      if (!profile || !profile.command.trim())
        return Promise.reject(new AiError("provider_unavailable", "ACP profile missing"));
      if (usedRuns.has(input.runId)) return Promise.reject(new AiError("session_busy", "Run ID already opened"));
      usedRuns.add(input.runId);
      return Promise.resolve(createAcpSession(profile, input, options.spawn));
    },
  });
  return {
    manifest: { version: "1.0.0", id: `ai.${driverId}`, requires: [], provides: [token] },
    setup(ctx) {
      ctx.provide(token, provider);
    },
  };
}
