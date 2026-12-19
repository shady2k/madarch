import type { Plugin, PluginManifest } from "@madarch/plugin-api";

export function validateGraph(plugins: readonly Plugin[]): void {
  const providers = new Map<string, Plugin>();
  for (const plugin of plugins)
    for (const name of plugin.manifest.provides) {
      if (providers.has(name)) throw new Error(`Duplicate service: ${name}`);
      providers.set(name, plugin);
    }
  const visited = new Set<Plugin>();
  const visiting = new Set<Plugin>();
  const visit = (plugin: Plugin): void => {
    if (visiting.has(plugin)) throw new Error("Dependency cycle");
    if (visited.has(plugin)) return;
    visiting.add(plugin);
    for (const name of [...plugin.manifest.requires, ...(plugin.manifest.optional ?? [])]) {
      const dependency = providers.get(name);
      if (dependency) visit(dependency);
    }
    visiting.delete(plugin);
    visited.add(plugin);
  };
  for (const plugin of plugins) visit(plugin);
}

export function requireCapability(manifest: PluginManifest, name: string, mode: "read" | "provide"): void {
  const allowed = mode === "provide" ? manifest.provides : [...manifest.requires, ...(manifest.optional ?? [])];
  if (!allowed.includes(name)) throw new Error(`Undeclared ${mode} service: ${name}`);
}
