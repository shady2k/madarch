type EnabledPluginsLookup = (workspaceId: string) => ReadonlySet<string> | undefined;

export function cachedEnabledPlugins(
  lookup: EnabledPluginsLookup,
  subscribe: (listener: () => void) => () => void,
): EnabledPluginsLookup {
  const cache = new Map<string, ReadonlySet<string> | undefined>();
  subscribe(() => {
    cache.clear();
  });
  return (workspaceId) => {
    if (cache.has(workspaceId)) return cache.get(workspaceId);
    const plugins = lookup(workspaceId);
    cache.set(workspaceId, plugins);
    return plugins;
  };
}
