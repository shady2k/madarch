import type { AiProfile, AiProviderStatus } from "@madarch/contract-ai";
import type { AcpProfile } from "./process.ts";

type KnownProvider = Readonly<{
  id: string;
  label: string;
  candidates: readonly string[];
  args?: readonly string[];
}>;

export const KNOWN_ACP_PROVIDERS: readonly KnownProvider[] = [
  { id: "codex", label: "Codex", candidates: ["codex-acp", "codex"] },
  { id: "claude", label: "Claude Code", candidates: ["claude-code-acp", "claude-agent-acp", "claude"] },
  { id: "opencode", label: "OpenCode", candidates: ["opencode"], args: ["acp"] },
  { id: "gemini", label: "Gemini CLI", candidates: ["gemini"], args: ["--experimental-acp"] },
];

export type AcpBinaryResolver = (command: string) => string | undefined;
export type DiscoveredAcp = Readonly<{ profiles: readonly AiProfile[]; runtime: ReadonlyMap<string, AcpProfile> }>;

const baseName = (cmd: string) => cmd.split("/").pop()?.split(String.fromCharCode(92)).pop() || cmd;

export function resolveCommandOnPath(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) return undefined;
  return Bun.which(trimmed) ?? undefined;
}

function resolveStatus(
  id: string,
  found: boolean,
  overrides?: ReadonlyMap<string, AiProviderStatus>,
): AiProviderStatus {
  if (!found) return "not_installed";
  return overrides?.get(id) ?? "unavailable";
}

function findCandidate(entry: KnownProvider, resolve: AcpBinaryResolver) {
  for (const candidate of entry.candidates) {
    const hit = resolve(candidate);
    if (hit) return { path: hit, name: candidate };
  }
  return { path: undefined, name: entry.candidates[0] ?? entry.id };
}

function addEnvProfile(
  env: AcpProfile,
  resolve: AcpBinaryResolver,
  seen: Set<string>,
  runtime: Map<string, AcpProfile>,
  profiles: AiProfile[],
  overrides?: ReadonlyMap<string, AiProviderStatus>,
) {
  const id = env.id.trim();
  if (!id || seen.has(id)) return;
  seen.add(id);
  runtime.set(id, Object.freeze({ ...env, id }));
  const status = resolveStatus(id, Boolean(resolve(env.command)), overrides);
  profiles.push({ id, label: id, command: baseName(env.command), status, source: "env" });
}

function addKnownProfile(
  entry: KnownProvider,
  resolve: AcpBinaryResolver,
  seen: Set<string>,
  runtime: Map<string, AcpProfile>,
  profiles: AiProfile[],
  overrides?: ReadonlyMap<string, AiProviderStatus>,
) {
  if (seen.has(entry.id)) return;
  seen.add(entry.id);
  const { path, name } = findCandidate(entry, resolve);
  if (path) {
    runtime.set(entry.id, Object.freeze({ id: entry.id, command: path, ...(entry.args ? { args: entry.args } : {}) }));
  }
  const status = resolveStatus(entry.id, Boolean(path), overrides);
  profiles.push({ id: entry.id, label: entry.label, command: name, status, source: "auto" });
}

export function discoverAcpProfiles(
  envProfiles: readonly AcpProfile[],
  resolve: AcpBinaryResolver = resolveCommandOnPath,
  known: readonly KnownProvider[] = KNOWN_ACP_PROVIDERS,
  statusOverrides?: ReadonlyMap<string, AiProviderStatus>,
): DiscoveredAcp {
  const runtime = new Map<string, AcpProfile>();
  const profiles: AiProfile[] = [];
  const seen = new Set<string>();
  for (const env of envProfiles) addEnvProfile(env, resolve, seen, runtime, profiles, statusOverrides);
  for (const entry of known) addKnownProfile(entry, resolve, seen, runtime, profiles, statusOverrides);
  return { profiles, runtime };
}
