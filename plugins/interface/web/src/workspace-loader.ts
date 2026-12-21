const BUILD_SHA_RE = /^[0-9a-f]{7,40}$/i;

function bootBuildShaArg(raw: string | undefined): string {
  const trimmed = raw?.trim();
  const sha = trimmed && BUILD_SHA_RE.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
  return sha ? `, undefined, ${JSON.stringify(sha)}` : "";
}

export function workspaceLoaderScript(
  items: readonly unknown[],
  rootComponentId?: string,
  localization = false,
  buildSha?: string,
): string {
  const rootArg = JSON.stringify(rootComponentId ?? null);
  const bootExtra = bootBuildShaArg(buildSha);
  return [
    `import { boot } from "/web.js";`,
    localization ? `import { bootLocalization } from "/localization.js";` : "",
    localization
      ? `await bootLocalization(await fetch("/api/locales").then((response) => response.ok ? response.json() : {}).catch(() => ({})));`
      : "",
    `const items = ${JSON.stringify(items)};`,
    `const rootId = ${rootArg};`,
    `const lazyLoader = (url) => {`,
    `  let attempt = 0;`,
    `  return () => {`,
    `    const suffix = attempt === 0 ? "" : (url.includes("?") ? "&" : "?") + "retry=" + String(attempt);`,
    `    attempt += 1;`,
    `    return import(url + suffix).then((mod) => mod.default);`,
    `  };`,
    `};`,
    `const loadItem = (item) => item.slot === "renderer"`,
    `  ? Promise.resolve({ ok: true, item: { ...item, load: lazyLoader(item.url) } })`,
    `  : import(item.url).then((mod) => ({ ok: true, item: { ...item, render: mod.default } }), (err) => ({ ok: false, item, err }));`,
    `Promise.all(items.map(loadItem)).then((res) => {`,
    `  const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId);`,
    `  if (rootFail) {`,
    `    const msg = rootFail.err instanceof Error ? rootFail.err.message : "Root UI module failed to load";`,
    `    boot([], rootId, msg);`,
    `    return;`,
    `  }`,
    `  boot(res.filter((r) => r.ok).map((r) => r.item), rootId${bootExtra});`,
    `}, (err) => {`,
    `  boot([], rootId, err instanceof Error ? err.message : "Workspace load failed");`,
    `});`,
  ].join("\n");
}
