import { z } from "zod";
import { graphRow, graphValue, type GraphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation, type EntityCall } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PLATFORM_IMPORT_MAP } from "../plugins/interface/web/src/platform.ts";
import { serveTest } from "./cli-timeout.ts";
import os from "node:os";
import { compileFreshBinary, withCompiledServer } from "./compiled-web-fixture.ts";
import { launchCdpPage, type CdpPage } from "./ui-browser-cdp.test.ts";

interface UiItem {
  readonly slot: string;
  readonly componentId?: string;
  readonly pageId?: string;
  readonly url?: string;
  readonly runtimeUrl?: string;
  readonly extensionId?: string;
  readonly page?: {
    readonly nodes?: readonly {
      readonly componentId?: string;
      readonly instanceId?: string;
      readonly props?: { readonly catalog?: { readonly areas?: readonly GraphValue[] } };
    }[];
  };
  readonly extension?: {
    readonly kind?: string;
    readonly entityKind?: string;
    readonly node?: { readonly componentId?: string };
  };
}

async function fetchOk(url: string, typePart?: string): Promise<string> {
  const res = await fetch(url);
  const text = await res.text();
  assert.equal(res.status, 200, `${url} returned ${String(res.status)}: ${text}`);
  if (typePart) assert.match(res.headers.get("content-type") ?? "", new RegExp(typePart), url);
  return text;
}

const marketplaceList = defineEntityTestOperation(
  "marketplace.list",
  z.object({ templates: z.array(z.object({ id: z.string() })) }),
);
const invokeBody = z.object({ value: graphValue.optional() });
function compiledCalls(url: string): EntityCall {
  return (operation, input) =>
    operation.call({ invoke: (name, raw) => invokeOp(url, name, graphRow.parse(raw)) }, input);
}
async function invokeOp(url: string, name: string, input: GraphRow): Promise<GraphValue | undefined> {
  const res = await fetch(`${url}/api/operations/invoke?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
  });
  const body = invokeBody.parse(await res.json());
  assert.equal(res.status, 200, `${name}: ${JSON.stringify(body)}`);
  return body.value;
}

function assertExtensions(extensions: readonly UiItem[]): void {
  assert.ok(extensions.length > 0, "expected object-extension declarations");
  for (const ext of extensions) {
    assert.equal(ext.url, undefined, `object-extension should not carry a JS URL: ${ext.extensionId ?? ""}`);
    assert.ok(typeof ext.extensionId === "string" && ext.extensionId.length > 0, "missing extensionId");
    assert.ok(typeof ext.extension?.node?.componentId === "string", `missing extension node: ${ext.extensionId}`);
  }
}

async function assertJsItems(url: string, jsItems: readonly UiItem[]): Promise<void> {
  assert.ok(jsItems.length > 10, "expected JS-backed UI contributions");
  for (const item of jsItems) {
    if (item.slot !== "theme") {
      assert.ok(typeof item.url === "string" && item.url.startsWith("/"), `missing JS URL for ${item.slot}`);
      assert.ok((await fetchOk(`${url}${item.url}`, "javascript")).length > 0, item.url);
    }
    if (item.runtimeUrl) {
      assert.ok(item.runtimeUrl.startsWith("/"), `missing runtime URL for ${item.slot}`);
      assert.ok((await fetchOk(`${url}${item.runtimeUrl}`, "javascript")).length > 0, item.runtimeUrl);
    }
  }
}

async function assertAssets(url: string): Promise<void> {
  assert.deepEqual(JSON.parse(await fetchOk(`${url}/health`, "json")), { live: true, ready: true });
  await fetchOk(`${url}/`, "text/html");
  assert.deepEqual(JSON.parse(await fetchOk(`${url}/api/locales`, "json")), {});
  const allContributions = JSON.parse(await fetchOk(`${url}/api/ui`, "json")) as UiItem[];
  const contributions = allContributions.filter((i) => i.slot !== "theme");
  const themeRuntime = allContributions.filter((i) => i.slot === "theme" && i.runtimeUrl).length;
  assert.ok(contributions.length > 10, "expected full workspace UI contributions");
  assert.ok(themeRuntime > 0, "expected a theme runtime contribution");
  for (const p of ["/web.js", "/localization.js", "/platform/runtime.js", ...Object.values(PLATFORM_IMPORT_MAP)]) {
    await fetchOk(`${url}${p}`, "javascript");
  }
  assertExtensions(contributions.filter((i) => i.slot === "object-extension"));
  await assertJsItems(
    url,
    allContributions.filter((i) => i.slot !== "object-extension"),
  );
  const match = /^const items = (\[.*\]);$/m.exec(await fetchOk(`${url}/workspace.js`, "javascript"));
  assert.ok(match?.[1], "workspace loader missing items array");
  assert.equal(
    (JSON.parse(match[1]) as UiItem[]).length,
    contributions.length + themeRuntime,
    "workspace loader dropped UI modules",
  );
}

async function assertThemeAndCatalog(url: string): Promise<void> {
  const css = await fetchOk(`${url}/web.css`, "text/css");
  assert.match(css, /\.flex\s*\{/, "expected Tailwind utility classes in /web.css");
  const fonts = [...new Set([...css.matchAll(/\/ui\/theme\/[A-Za-z0-9._-]+\.woff2/g)].map((m) => m[0]))];
  assert.ok(fonts.length > 0, "expected embedded theme fonts in /web.css");
  for (const fontPath of fonts) {
    const res = await fetch(`${url}${fontPath}`);
    assert.equal(res.status, 200, fontPath);
    assert.match(res.headers.get("content-type") ?? "", /font\/woff2/, fontPath);
  }
  const call = compiledCalls(url);
  const catalog = await call(marketplaceList, {});
  const ids = catalog.templates.map((t) => t.id);
  assert.ok(ids.includes("product-management") && ids.includes("dev-workspace"), ids.join(","));
  const created = await call(browserWorkspaceOps.create, { name: "Smoke", template: "product-management" });
  assert.equal(created.outcome, "committed");
  await assertCatalogInWorkspaceJs(url);
}

async function assertCatalogInWorkspaceJs(url: string): Promise<void> {
  const match = /^const items = (\[.*\]);$/m.exec(await fetchOk(`${url}/workspace.js`, "javascript"));
  assert.ok(match?.[1], "workspace loader missing items array after workspace.create");
  const items = JSON.parse(match[1]) as UiItem[];
  assert.ok(
    items.some((item) => item.slot === "component" && item.componentId === "page.catalog"),
    "workspace.js must include page.catalog component",
  );
  assert.ok(
    items.some((item) => item.slot === "component" && item.componentId === "ui.page-loading"),
    "workspace.js must include ui.page-loading component",
  );
  const catalogPage = items.find((item) => item.slot === "page" && item.pageId === "catalog");
  assert.ok(catalogPage, "workspace.js must include catalog page");
  const mainNode = catalogPage.page?.nodes?.find(
    (node) => node.componentId === "page.catalog" && node.instanceId === "catalog-main",
  );
  assert.ok(mainNode, "catalog page in workspace.js must include catalog-main node");
  const areas = mainNode.props?.catalog?.areas;
  assert.ok(
    Array.isArray(areas) && areas.length > 0,
    "catalog-main in workspace.js must expose non-empty catalog.areas",
  );
}

const CDP_ERRORS: Readonly<Record<string, (params: GraphRow) => string | undefined>> = {
  "Runtime.exceptionThrown": (p) => `exception:${JSON.stringify(p.exceptionDetails ?? {})}`,
  "Runtime.consoleAPICalled": (p) => (p.type === "error" ? `console:${JSON.stringify(p.args ?? [])}` : undefined),
  "Log.entryAdded": (p) => {
    const entry = p.entry as { level?: string; text?: string } | undefined;
    return entry?.level === "error" ? `log:${entry.text ?? ""}` : undefined;
  },
  "Network.loadingFailed": (p) => `network:${typeof p.errorText === "string" ? p.errorText : "failed"}`,
  "Network.responseReceived": (p) => {
    const res = p.response as { status?: number; url?: string } | undefined;
    return res?.status !== undefined && res.status >= 400 ? `http:${String(res.status)}:${res.url ?? ""}` : undefined;
  },
};

async function assertThemeToggle(page: CdpPage): Promise<void> {
  const theme = await page.evalJs<{
    before: string | null;
    after: string | null;
    saved: string | null;
  }>(`(async () => {
    const toggle = document.querySelector('[data-testid="theme-toggle"]');
    if (!(toggle instanceof HTMLElement)) throw new Error("missing theme toggle");
    const before = document.documentElement.dataset.theme ?? null;
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { before, after: document.documentElement.dataset.theme ?? null, saved: localStorage.getItem("madarch.color-theme") };
  })()`);
  assert.ok(theme.after === "dark" || theme.after === "light", `unexpected theme after toggle: ${theme.after ?? ""}`);
  assert.equal(theme.saved, theme.after);
  assert.notEqual(theme.before, theme.after);
}

async function assertBrowserMount(url: string): Promise<void> {
  const errors: string[] = [];
  const page = await launchCdpPage((method, params) => {
    const err = CDP_ERRORS[method]?.(params);
    if (err) errors.push(err);
  });
  try {
    await page.navigate(`${url}/`);
    await page.waitFor(
      `Boolean(document.querySelector("main#workspace") || document.querySelector(".ui-unavailable"))`,
    );
    const diag = await page.evalJs<string | null>(
      `document.querySelector(".ui-unavailable")?.getAttribute("data-diagnostic") ?? null`,
    );
    assert.equal(diag, null, `ui.shell failed to mount: ${diag ?? ""}`);
    assert.deepEqual(errors, [], `browser errors on compiled binary: ${errors.join("; ")}`);
    const state = await page.evalJs<string[]>(`(async () => {
      const { localization } = await import("/platform/madarch-contract-i18n.js");
      localization().select("ru");
      const { startLocalization } = await import("/platform/madarch-contract-localization.js");
      await startLocalization({});
      const active = document.documentElement.lang;
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      if (!localization()) throw new Error("Localization stopped while page was cached");
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      return [active, document.documentElement.lang, String(localization())];
    })()`);
    assert.deepEqual(state, ["ru", "en", "undefined"]);
    await assertThemeToggle(page);
  } finally {
    await page.close();
  }
}

function seedLegacyCatalogDisabledWorkspace(dir: string): void {
  const now = new Date().toISOString();
  const state = {
    lastWorkspaceId: "legacy-ws",
    workspaces: [
      {
        id: "legacy-ws",
        name: "Legacy",
        template: "product-management",
        contentLanguage: "ru",
        translationLanguages: ["en"],
        timeZone: "Europe/Moscow",
        plugins: ["product-management"],
        disabledPlugins: ["page.catalog", "ui.page-loading"],
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "workspaces.json"), JSON.stringify(state, null, 2) + "\n", "utf8");
}

serveTest("compiled madarch binary serves UI assets, catalog, and mounts in headless Chromium", async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-compiled-bin-"));
  try {
    const binary = compileFreshBinary(binDir);
    await withCompiledServer(
      async (url) => {
        await assertAssets(url);
        await assertThemeAndCatalog(url);
        await assertBrowserMount(url);
      },
      { binary },
    );
    await withCompiledServer(
      async (url) => {
        await assertCatalogInWorkspaceJs(url);
      },
      { binary, seed: seedLegacyCatalogDisabledWorkspace, hostAccess: false },
    );
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});
