import type { PluginManifest } from "@madarch/plugin-api";

export function requireCapability(manifest: PluginManifest, name: string, mode: "read" | "provide"): void {
  const allowed = mode === "provide" ? manifest.provides : [...manifest.requires, ...(manifest.optional ?? [])];
  if (!allowed.includes(name)) throw new Error(`Undeclared ${mode} service: ${name}`);
}
