import { AiError, aiProvider, type AiProfile, type AiProvider, type AiProviderStatus } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import { discoverAcpProfiles, type AcpBinaryResolver, type DiscoveredAcp } from "./discovery.ts";
import type { AcpProcessSpawner, AcpProfile } from "./process.ts";
import { probeAcpProfile } from "./probe.ts";
import { createAcpSession } from "./session.ts";

export type { AcpProfile } from "./process.ts";
export const DEFAULT_ACP_DRIVER_ID = "acp";
export const DEFAULT_UNAVAILABLE_TTL_MS = 15_000;

interface AcpOptions {
  readonly driverId?: string;
  readonly profiles: readonly AcpProfile[];
  readonly spawn?: AcpProcessSpawner;
  readonly resolveBinary?: AcpBinaryResolver;
  readonly autoDiscover?: boolean;
  readonly unavailableTtlMs?: number;
  readonly now?: () => number;
}

type ProviderState = {
  readonly refresh: () => DiscoveredAcp;
  readonly overrides: Map<string, AiProviderStatus>;
  readonly unavailableUntil: Map<string, number>;
  readonly unavailableTtlMs: number;
  readonly now: () => number;
  readonly usedRuns: Set<string>;
  readonly spawn?: AcpProcessSpawner;
};

function setOverride(st: ProviderState, profileId: string, status: AiProviderStatus) {
  st.overrides.set(profileId, status);
  if (status === "unavailable") {
    st.unavailableUntil.set(profileId, st.now() + st.unavailableTtlMs);
  } else {
    st.unavailableUntil.delete(profileId);
  }
}

function clearOverride(st: ProviderState, profileId: string) {
  st.overrides.delete(profileId);
  st.unavailableUntil.delete(profileId);
}

function clearAllOverrides(st: ProviderState) {
  st.overrides.clear();
  st.unavailableUntil.clear();
}

function hasFreshOverride(st: ProviderState, profileId: string): boolean {
  const status = st.overrides.get(profileId);
  if (status === undefined) return false;
  if (status !== "unavailable") return true;
  const expiresAt = st.unavailableUntil.get(profileId);
  if (expiresAt === undefined || st.now() >= expiresAt) {
    clearOverride(st, profileId);
    return false;
  }
  return true;
}

async function probeStatus(st: ProviderState, profile: AcpProfile, signal: AbortSignal): Promise<AiProviderStatus> {
  try {
    await probeAcpProfile(profile, signal, st.spawn);
    setOverride(st, profile.id, "connected");
    return "connected";
  } catch {
    setOverride(st, profile.id, "unavailable");
    return "unavailable";
  }
}

async function listWithRefresh(
  st: ProviderState,
  signal: AbortSignal,
  doRefresh: boolean,
): Promise<readonly AiProfile[]> {
  signal.throwIfAborted();
  if (doRefresh) clearAllOverrides(st);
  const current = st.refresh();
  return await Promise.all(
    current.profiles.map(async (entry) => {
      const rt = current.runtime.get(entry.id);
      if (!rt || entry.status === "not_installed") {
        clearOverride(st, entry.id);
        return entry;
      }
      if (!doRefresh && hasFreshOverride(st, entry.id)) return entry;
      return { ...entry, status: await probeStatus(st, rt, signal) };
    }),
  );
}

async function loadOptions(st: ProviderState, profileId: string, signal: AbortSignal) {
  const profile = st.refresh().runtime.get(profileId);
  if (!profile || !profile.command.trim()) {
    setOverride(st, profileId, "not_installed");
    throw new AiError("provider_unavailable", "ACP profile missing");
  }
  try {
    const res = await probeAcpProfile(profile, signal, st.spawn);
    setOverride(st, profileId, "connected");
    return res;
  } catch (err) {
    setOverride(st, profileId, "unavailable");
    throw err;
  }
}

export function createAcpProvider(options: AcpOptions): Plugin {
  const driverId = options.driverId ?? DEFAULT_ACP_DRIVER_ID;
  const known = (options.autoDiscover ?? true) ? undefined : [];
  const overrides = new Map<string, AiProviderStatus>();
  const st: ProviderState = {
    overrides,
    unavailableUntil: new Map<string, number>(),
    unavailableTtlMs: options.unavailableTtlMs ?? DEFAULT_UNAVAILABLE_TTL_MS,
    now: options.now ?? Date.now,
    usedRuns: new Set<string>(),
    ...(options.spawn ? { spawn: options.spawn } : {}),
    refresh: () => discoverAcpProfiles(options.profiles, options.resolveBinary, known, overrides),
  };
  const token = aiProvider(driverId);
  const provider: AiProvider = Object.freeze<AiProvider>({
    driverId,
    listProfiles: (signal, doRefresh = false) => listWithRefresh(st, signal, doRefresh),
    getConfigOptions: (profileId, signal) => loadOptions(st, profileId, signal),
    open(input, signal) {
      if (signal.aborted) return Promise.reject(new AiError("cancelled", "ACP open cancelled"));
      const profile = st.refresh().runtime.get(input.profileId);
      if (!profile || !profile.command.trim())
        return Promise.reject(new AiError("provider_unavailable", "ACP profile missing"));
      if (st.usedRuns.has(input.runId)) return Promise.reject(new AiError("session_busy", "Run ID already opened"));
      st.usedRuns.add(input.runId);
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
