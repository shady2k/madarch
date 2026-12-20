export function workspaceLoaderScript(
  items: readonly unknown[],
  rootComponentId?: string,
  localization = false,
): string {
  const rootArg = JSON.stringify(rootComponentId ?? null);
  return [
    `import { boot } from "/web.js";`,
    localization ? `import { bootLocalization } from "/localization.js";` : "",
    localization
      ? `await bootLocalization(await fetch("/api/locales").then((response) => response.ok ? response.json() : {}).catch(() => ({})));`
      : "",
    `const items = ${JSON.stringify(items)};`,
    `const rootId = ${rootArg};`,
    `Promise.all(items.map((item) => import(item.url).then((mod) => ({ ok: true, item: { ...item, render: mod.default } }), (err) => ({ ok: false, item, err })))).then((res) => {`,
    `  const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId);`,
    `  if (rootFail) {`,
    `    const msg = rootFail.err instanceof Error ? rootFail.err.message : "Root UI module failed to load";`,
    `    boot([], rootId, msg);`,
    `    return;`,
    `  }`,
    `  boot(res.filter((r) => r.ok).map((r) => r.item), rootId);`,
    `}, (err) => {`,
    `  boot([], rootId, err instanceof Error ? err.message : "Workspace load failed");`,
    `});`,
  ].join("\n");
}
