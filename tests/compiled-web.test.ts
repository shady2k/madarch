import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { PLATFORM_IMPORT_MAP } from "../plugins/interface/web/src/platform.ts";
import { serveTest, waitForServerUrl } from "./cli-timeout.ts";
import { launchCdpPage } from "./ui-browser-cdp.test.ts";

interface UiItem {
  readonly slot: string;
  readonly url?: string;
  readonly extensionId?: string;
  readonly extension?: {
    readonly kind?: string;
    readonly entityKind?: string;
    readonly node?: { readonly componentId?: string };
  };
}

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => {
        if (!addr || typeof addr === "string") reject(new Error("Missing port"));
        else resolve(addr.port);
      });
    });
  });

function compileFreshBinary(dir: string): string {
  const target = path.join(dir, "madarch");
  const res = spawnSync(process.execPath, ["run", "build"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  fs.copyFileSync(".tmp/madarch", target);
  fs.chmodSync(target, fs.statSync(".tmp/madarch").mode);
  return target;
}

const isolatedEnv = (dir: string, port: number): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "",
  HOME: dir,
  TMPDIR: dir,
  MADARCH_HOME: dir,
  MADARCH_GRAPH: "memory",
  MADARCH_WEB_PORT: String(port),
  MADARCH_WEB_HOST: "127.0.0.1",
  MADARCH_NO_OPEN: "1",
  MADARCH_HOST_ACCESS: JSON.stringify({
    principal: { id: "local" },
    revision: "1",
    permissions: ["workspace.read", "workspace.write", "marketplace.read"],
  }),
});

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      clearTimeout(killTimer);
      clearTimeout(waitTimer);
      resolve();
    };
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
      waitTimer = setTimeout(finish, 1_000);
    }, 2_000);
    child.once("exit", finish);
    child.once("error", finish);
    child.kill("SIGTERM");
  });
}

async function withCompiledServer(run: (url: string) => Promise<void>): Promise<void> {
  const dir = makeTempDir("madarch-compiled-web-");
  const binary = compileFreshBinary(dir);
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const child = spawn(binary, ["serve", "--no-open"], {
    cwd: dir,
    env: isolatedEnv(dir, port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    assert.ok((await waitForServerUrl(child, url)).includes(url), stderr);
    assert.doesNotMatch(stderr, /ENOENT|\$bunfs/);
    await run(url);
  } finally {
    await stopChild(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function fetchOk(url: string, typePart?: string): Promise<string> {
  const res = await fetch(url);
  const text = await res.text();
  assert.equal(res.status, 200, `${url} returned ${String(res.status)}: ${text}`);
  if (typePart) assert.match(res.headers.get("content-type") ?? "", new RegExp(typePart), url);
  return text;
}

async function invokeOp(url: string, name: string, input: unknown): Promise<unknown> {
  const res = await fetch(`${url}/api/operations/invoke?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { readonly value?: unknown };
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
    assert.ok(typeof item.url === "string" && item.url.startsWith("/"), `missing JS URL for ${item.slot}`);
    assert.ok((await fetchOk(`${url}${item.url}`, "javascript")).length > 0, item.url);
  }
}

async function assertAssets(url: string): Promise<void> {
  assert.deepEqual(JSON.parse(await fetchOk(`${url}/health`, "json")), { live: true, ready: true });
  await fetchOk(`${url}/`, "text/html");
  assert.deepEqual(JSON.parse(await fetchOk(`${url}/api/locales`, "json")), {});
  const contributions = (JSON.parse(await fetchOk(`${url}/api/ui`, "json")) as UiItem[]).filter(
    (i) => i.slot !== "theme",
  );
  assert.ok(contributions.length > 10, "expected full workspace UI contributions");
  for (const p of ["/web.js", "/localization.js", "/platform/runtime.js", ...Object.values(PLATFORM_IMPORT_MAP)]) {
    await fetchOk(`${url}${p}`, "javascript");
  }
  assertExtensions(contributions.filter((i) => i.slot === "object-extension"));
  await assertJsItems(
    url,
    contributions.filter((i) => i.slot !== "object-extension"),
  );
  const match = /^const items = (\[.*\]);$/m.exec(await fetchOk(`${url}/workspace.js`, "javascript"));
  assert.ok(match?.[1], "workspace loader missing items array");
  assert.equal((JSON.parse(match[1]) as UiItem[]).length, contributions.length, "workspace loader dropped UI modules");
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
  const catalog = (await invokeOp(url, "marketplace.list", {})) as { templates: { id: string }[] };
  const ids = catalog.templates.map((t) => t.id);
  assert.ok(ids.includes("product-management") && ids.includes("dev-workspace"), ids.join(","));
  const created = (await invokeOp(url, "workspace.create", { name: "Smoke", template: "product-management" })) as {
    outcome: string;
  };
  assert.equal(created.outcome, "committed");
}

const CDP_ERRORS: Readonly<Record<string, (params: Record<string, unknown>) => string | undefined>> = {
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
  } finally {
    await page.close();
  }
}

serveTest("compiled madarch binary serves UI assets, catalog, and mounts in headless Chromium", async () => {
  await withCompiledServer(async (url) => {
    await assertAssets(url);
    await assertThemeAndCatalog(url);
    await assertBrowserMount(url);
  });
});
