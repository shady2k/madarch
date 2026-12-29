import {
  loadDomainPack,
  verifyDomainPackArtifact,
  type CompiledDomainPackArtifact,
  type LoadedDomainPack,
} from "@madarch/entity-runtime";
import pilotSandboxRaw from "../../../catalog/packs/pilot-sandbox/pack.artifact.json" with { type: "json" };

export const BUILTIN_DOMAIN_PACK_ARTIFACTS: ReadonlyMap<string, CompiledDomainPackArtifact> = new Map([
  ["pilot-sandbox", verifyDomainPackArtifact(pilotSandboxRaw)],
]);

export function resolveConfiguredDomainPacks(
  env: NodeJS.ProcessEnv = process.env,
): readonly CompiledDomainPackArtifact[] {
  const raw = env.MADARCH_DOMAIN_PACKS?.trim();
  if (!raw) return [];
  const names = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return names.map((name) => {
    const artifact = BUILTIN_DOMAIN_PACK_ARTIFACTS.get(name);
    if (!artifact) throw new Error(`Unknown domain pack: "${name}"`);
    return artifact;
  });
}

export function loadDomainPackArtifacts(artifacts: readonly CompiledDomainPackArtifact[]): readonly LoadedDomainPack[] {
  return artifacts.map((artifact) => loadDomainPack(verifyDomainPackArtifact(artifact)));
}
