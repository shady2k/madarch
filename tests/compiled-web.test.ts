import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { PLATFORM_IMPORT_MAP } from "../plugins/interface/web/src/platform.ts";
import { serveTest, waitForServerUrl } from "./cli-timeout.ts";

interface UiItem {
  readonly slot: string;
  readonly url: string;
}

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (!address || typeof address === "string") reject(new Error("Missing ephemeral port"));
        else resolve(address.port);
      });
    });
  });
}

function ensureBinary(dir: string): string {
  const existing = path.resolve(".tmp/madarch");
  if (fs.existsSync(existing)) return existing;
  const target = path.join(dir, "madarch");
  const result = spawnSync(process.execPath, ["build", "--compile", "apps/madarch/src/main.ts", "--outfile", target], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return target;
}

async function withCompiledServer(run: (url: string) => Promise<void>): Promise<void> {
  const dir = makeTempDir("madarch-compiled-web-");
  const binary = ensureBinary(dir);
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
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
  };
  delete env.MADARCH_PG_URL;
  delete env.MADARCH_WEB_ORIGIN;
  const child = spawn(binary, ["serve", "--no-open"], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    assert.ok((await waitForServerUrl(child, url)).includes(url), stderr);
    assert.doesNotMatch(stderr, /ENOENT|\$bunfs/);
    await run(url);
  } finally {
    child.kill("SIGTERM");
    await exited;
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

async function assertAssets(url: string): Promise<void> {
  const health = JSON.parse(await fetchOk(`${url}/health`, "json")) as { live: boolean; ready: boolean };
  assert.deepEqual(health, { live: true, ready: true });
  await fetchOk(`${url}/`, "text/html");
  assert.deepEqual(JSON.parse(await fetchOk(`${url}/api/locales`, "json")), {});
  const ui = JSON.parse(await fetchOk(`${url}/api/ui`, "json")) as UiItem[];
  const jsItems = ui.filter((item) => item.slot !== "theme");
  assert.ok(jsItems.length > 10, "expected full workspace UI contributions");
  for (const pathName of [
    "/web.js",
    "/localization.js",
    "/platform/runtime.js",
    ...Object.values(PLATFORM_IMPORT_MAP),
  ]) {
    await fetchOk(`${url}${pathName}`, "javascript");
  }
  for (const item of jsItems) {
    const code = await fetchOk(`${url}${item.url}`, "javascript");
    assert.ok(code.length > 0, `empty bundle at ${item.url}`);
  }
  const loader = await fetchOk(`${url}/workspace.js`, "javascript");
  assert.match(loader, /bootLocalization/);
  const match = /^const items = (\[.*\]);$/m.exec(loader);
  assert.ok(match?.[1], "workspace loader missing items array");
  const loaded = JSON.parse(match[1]) as UiItem[];
  assert.equal(loaded.length, jsItems.length, "workspace loader dropped UI modules");
}

async function assertThemeAndCatalog(url: string): Promise<void> {
  const css = await fetchOk(`${url}/web.css`, "text/css");
  assert.match(css, /\.flex\s*\{/, "expected Tailwind utility classes in /web.css");
  const fonts = [...new Set([...css.matchAll(/\/ui\/theme\/[A-Za-z0-9._-]+\.woff2/g)].map((m) => m[0]))];
  assert.ok(fonts.length > 0, "expected embedded theme fonts in /web.css");
  for (const fontPath of fonts) {
    const res = await fetch(`${url}${fontPath}`);
    assert.equal(res.status, 200, `${fontPath} returned ${String(res.status)}`);
    assert.match(res.headers.get("content-type") ?? "", /font\/woff2/, fontPath);
  }
  const catalog = (await invokeOp(url, "marketplace.list", {})) as {
    readonly templates: readonly { readonly id: string }[];
  };
  const ids = catalog.templates.map((item) => item.id);
  assert.ok(ids.includes("product-management") && ids.includes("dev-workspace"), `templates: ${ids.join(",")}`);
  const created = (await invokeOp(url, "workspace.create", {
    name: "Smoke",
    template: "product-management",
  })) as { readonly outcome: string };
  assert.equal(created.outcome, "committed");
}

serveTest("compiled madarch binary serves UI assets, fonts, and builtin catalog from empty workspace", async () => {
  await withCompiledServer(async (url) => {
    await assertAssets(url);
    await assertThemeAndCatalog(url);
  });
});
