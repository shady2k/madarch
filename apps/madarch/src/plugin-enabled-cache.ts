type EnabledPluginsLookup = (workspaceId: string) => ReadonlySet<string> | undefined;

export function cachedEnabledPlugins(lookup: EnabledPluginsLookup, subscribe: (listener: () => void) => () => void) {
  const cache = new Map<string, ReadonlySet<string> | undefined>();
  const invalidate = () => {
    cache.clear();
  };
  subscribe(invalidate);
  const enabled: EnabledPluginsLookup = (workspaceId) => {
    if (cache.has(workspaceId)) return cache.get(workspaceId);
    const plugins = lookup(workspaceId);
    cache.set(workspaceId, plugins);
    return plugins;
  };
  return { enabled, invalidate };
}
