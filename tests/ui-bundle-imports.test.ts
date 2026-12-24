import { localizationAssets } from "../packages/contracts/localization/src/index.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { webForServe } from "../apps/madarch/src/web.ts";
import { PLATFORM_IMPORT_MAP } from "../plugins/interface/web/src/platform.ts";

const jsScanner = new Bun.Transpiler({ loader: "js" });
const ALLOWED_BARE = new Set<string>(Object.keys(PLATFORM_IMPORT_MAP));

function isBareSpecifier(specifier: string): boolean {
  return !specifier.startsWith("/") && !specifier.startsWith("./") && !specifier.startsWith("../");
}

function unmappedBareImports(code: string): string[] {
  const imports = jsScanner.scanImports(code);
  return imports.map(({ path }) => path).filter((spec) => isBareSpecifier(spec) && !ALLOWED_BARE.has(spec));
}

function stubOperationsPlugin(): Plugin {
  const service: Operations = {
    list: () => [],
    describe: () => undefined,
    invoke: () => Promise.reject(new Error("unused")),
  };
  return {
    manifest: { version: "0.1.0", id: "ops-stub", requires: [], provides: [operations] },
    setup(ctx) {
      ctx.provide(operations, service);
    },
  };
}

function startFullWeb(port: number, localized = true, testProvider?: Plugin) {
  const prevPort = process.env.MADARCH_WEB_PORT;
  const prevHost = process.env.MADARCH_WEB_HOST;
  const prevOrigin = process.env.MADARCH_WEB_ORIGIN;
  process.env.MADARCH_WEB_PORT = String(port);
  process.env.MADARCH_WEB_HOST = "127.0.0.1";
  delete process.env.MADARCH_WEB_ORIGIN;
  const web = webForServe(
    true,
    {},
    () => ({ health: () => ({ live: true, ready: true }), manifests: () => [] }),
    () => () => {},
  );
  assert.ok(web);
  const kernel = createKernel({
    plugins: [
      stubOperationsPlugin(),
      ...(testProvider ? [testProvider] : []),
      ...web.plugins.filter((plugin) => localized || plugin.manifest.id !== "i18n"),
    ],
    grants: { "ops-stub": { read: [], provide: [operations] }, ...web.grants },
  });
  return {
    kernel,
    restoreEnv: () => {
      if (prevPort === undefined) delete process.env.MADARCH_WEB_PORT;
      else process.env.MADARCH_WEB_PORT = prevPort;
      if (prevHost === undefined) delete process.env.MADARCH_WEB_HOST;
      else process.env.MADARCH_WEB_HOST = prevHost;
      if (prevOrigin === undefined) delete process.env.MADARCH_WEB_ORIGIN;
      else process.env.MADARCH_WEB_ORIGIN = prevOrigin;
    },
  };
}

async function assertCleanBundle(base: string, urlPath: string): Promise<void> {
  const res = await fetch(`${base}${urlPath}`);
  assert.equal(res.status, 200, `${urlPath} returned ${String(res.status)}`);
  const code = await res.text();
  assert.equal(code.includes("react/jsx-dev-runtime"), false, `${urlPath} leaked react/jsx-dev-runtime`);
  // The bundled uuid dependency checks for native support before using its fallback.
  const withoutGuardedUuid = code.replaceAll(/&&crypto\.randomUUID\)return crypto\.randomUUID\(\);/g, "");
  assert.doesNotMatch(withoutGuardedUuid, /randomUUID/, urlPath);
  const unmapped = unmappedBareImports(code);
  assert.deepEqual(unmapped, [], `${urlPath} has unmapped bare imports: ${unmapped.join(", ")}`);
}

void test("all bundled UI modules, web.js, and platform assets use only mapped bare imports", async () => {
  const port = 17919;
  const base = `http://127.0.0.1:${String(port)}`;
  const { kernel, restoreEnv } = startFullWeb(port);
  try {
    await kernel.start();
    const list = (await (await fetch(`${base}/api/ui`)).json()) as UiContribution[];
    const themeRuntimeUrls = list.flatMap((item) =>
      item.slot === "theme" && item.runtimeUrl ? [item.runtimeUrl] : [],
    );
    assert.ok(themeRuntimeUrls.length > 0, "expected a theme runtime bundle");
    const jsPaths = [
      "/web.js",
      "/localization.js",
      "/platform/runtime.js",
      ...Object.values(PLATFORM_IMPORT_MAP),
      ...list.flatMap((item) => {
        if (item.slot === "object-extension") return [];
        return [...(item.slot === "theme" ? [] : [item.url]), ...(item.runtimeUrl ? [item.runtimeUrl] : [])];
      }),
    ];
    const loader = await (await fetch(`${base}/workspace.js`)).text();
    assert.ok(loader.includes('from "@madarch/contract-localization"'));
    assert.ok(!loader.includes("/localization.js"));
    const locales = await fetch(`${base}/api/locales`);
    assert.equal(locales.status, 200);
    assert.deepEqual(await locales.json(), {});
    assert.ok(jsPaths.length > 10, "expected full workspace UI contributions");
    for (const urlPath of jsPaths) await assertCleanBundle(base, urlPath);
  } finally {
    await kernel.stop().catch(() => {});
    restoreEnv();
  }
});

void test("web CSP allows self fonts and default theme CSS has no broken /fonts/ URLs", async () => {
  const port = 17920;
  const base = `http://127.0.0.1:${String(port)}`;
  const { kernel, restoreEnv } = startFullWeb(port);
  try {
    await kernel.start();
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get("content-security-policy") ?? "", /\bfont-src 'self'/);
    const cssRes = await fetch(`${base}/web.css`);
    assert.equal(cssRes.status, 200);
    const css = await cssRes.text();
    assert.doesNotMatch(css, /url\(["']?\/fonts\//);
    assert.match(css, /\.flex\s*\{/, "expected compiled Tailwind utility classes in /web.css");
    assert.doesNotMatch(css, /\\\]\\\[/, "invalid arbitrary CSS selector must not be emitted into /web.css");
  } finally {
    await kernel.stop().catch(() => {});
    restoreEnv();
  }
});

void test("web omits the localization module when its SDK provider is unavailable", async () => {
  const port = 17921;
  const base = `http://127.0.0.1:${String(port)}`;
  const { kernel, restoreEnv } = startFullWeb(port, false);
  try {
    await kernel.start();
    assert.equal((await fetch(`${base}/localization.js`)).status, 404);
    assert.ok(!(await (await fetch(`${base}/`)).text()).includes("/localization.js"));
    assert.ok(!(await (await fetch(`${base}/workspace.js`)).text()).includes("startLocalization"));
  } finally {
    await kernel.stop();
    restoreEnv();
  }
});

void test("web removes localization from all entry routes after SDK revocation", async () => {
  const port = 17922;
  const base = `http://127.0.0.1:${String(port)}`;
  let revoke: (() => void | Promise<void>) | undefined;
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "i18n", requires: [], provides: [localizationAssets] },
    setup(ctx) {
      const entry = new URL("../plugins/platform/i18n/src/browser-entry.ts", import.meta.url).pathname;
      revoke = ctx.provide(localizationAssets, { entry });
    },
  };
  const { kernel, restoreEnv } = startFullWeb(port, false, provider);
  try {
    await kernel.start();
    const body = (path: string) => fetch(base + path).then((response) => response.text());
    assert.match(await body("/"), /src="\/localization\.js"/);
    assert.match(await body("/workspace.js"), /startLocalization/);
    assert.equal((await fetch(base + "/localization.js")).status, 200);
    assert.ok(revoke);
    await revoke();
    assert.doesNotMatch(await body("/"), /src="\/localization\.js"/);
    assert.doesNotMatch(await body("/workspace.js"), /startLocalization/);
    assert.equal((await fetch(base + "/localization.js")).status, 404);
  } finally {
    await kernel.stop();
    restoreEnv();
  }
});
