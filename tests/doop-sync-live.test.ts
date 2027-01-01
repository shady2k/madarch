import { graphValue } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fetchLiveTokensCss, parseTokensCssToSnapshotTokens } from "../tools/doop-sync/live.ts";
import { runCli, runCliAsync } from "../tools/doop-sync/run.ts";
import type { DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];
const servers: http.Server[] = [];
const LIVE_CSS = `:root { --text: #181614; --surface-page: #faf9f7; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --text: #f5f2ec; --surface-page: #181614; } }
:root[data-theme="dark"] { --text: #f5f2ec; --surface-page: #181614; }
`;
const mc = (plugin: string, id: string, status: ManifestComponent["status"], rev: string | null) =>
  ({
    plugin,
    doopComponentId: id,
    approvedRevision: rev,
    sourcePath: `plugins/ui/${plugin}`,
    status,
  }) satisfies ManifestComponent;
const mkDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-live-"));
  tempDirs.push(dir);
  return dir;
};
const wJson = (
  p: string,
  data: DoopManifest | { canvasId: string; frames: { id: string; name: string; revision: number }[] },
): void => {
  fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
};
const mkManifest = (components: ManifestComponent[]): DoopManifest => ({
  schemaVersion: 1,
  canvasId: CANVAS,
  components,
});
async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind test server");
  return { url: `http://127.0.0.1:${String(addr.port)}` };
}
async function runAsync(argv: string[], token?: string): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const code = await runCliAsync(
    argv,
    (l) => out.push(l),
    () => undefined,
    { token },
  );
  return { code, out: out.join("\n") };
}
async function expectRejects<T>(promise: Promise<T>, pattern?: RegExp): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (pattern) expect(msg).toMatch(pattern);
    return;
  }
  throw new Error("Expected promise to reject");
}
afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) {
      await new Promise<void>((resolve) => {
        s.close(() => {
          resolve();
        });
      });
    }
  }
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("fetches live tokens over HTTP without leaking bearer token", async () => {
  const seen: Array<{ url: string; auth: string | undefined }> = [];
  const srv = await startServer((req, res) => {
    seen.push({ url: req.url ?? "", auth: req.headers.authorization });
    res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
    res.end(LIVE_CSS);
  });
  const fetched = await runAsync(["fetch-tokens", "--url", srv.url, "--canvas", CANVAS, "--json"], "secret-tok");
  expect([fetched.code, fetched.out.includes("secret-tok")]).toEqual([0, false]);
  expect(seen[0]).toEqual({ url: `/api/canvases/${CANVAS}/tokens?format=css`, auth: "Bearer secret-tok" });
  const parsed = JSON.parse(fetched.out) as { tokens: DoopSnapshot["tokens"] };
  expect(parsed.tokens).toEqual([
    { name: "--surface-page", light: "#faf9f7", dark: "#181614" },
    { name: "--text", light: "#181614", dark: "#f5f2ec" },
  ]);
});

function setupLiveFixture() {
  const dir = mkDir();
  const tokensPath = path.join(dir, "t.css");
  const manifestPath = path.join(dir, "m.json");
  const pullPath = path.join(dir, "p.json");
  const pluginsDir = path.join(dir, "plugins/ui");
  fs.mkdirSync(path.join(pluginsDir, "type-catalog"), { recursive: true });
  fs.writeFileSync(tokensPath, LIVE_CSS.replace("#181614", "#202020"), "utf8");
  wJson(manifestPath, mkManifest([mc("type-catalog", "cjhi7ga605", "synced", "7")]));
  wJson(pullPath, { canvasId: CANVAS, frames: [{ id: "cjhi7ga605", name: "TypeCatalog", revision: 8 }] });
  return { tokensPath, manifestPath, pullPath, pluginsDir };
}

test("drives live drift and sync-tokens against loopback HTTP server", async () => {
  const srv = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/css" });
    res.end(LIVE_CSS);
  });
  const f = setupLiveFixture();
  const args = ["--url", srv.url, "--canvas", CANVAS, "--pull", f.pullPath, "--tokens", f.tokensPath];
  const drift = await runAsync([
    "drift",
    ...args,
    "--manifest",
    f.manifestPath,
    "--plugins-dir",
    f.pluginsDir,
    "--json",
  ]);
  const r = z
    .object({
      hasDrift: z.boolean(),
      tokens: z.object({ changed: graphValue.array() }),
      components: z.object({ revisionMismatches: z.array(z.object({ snapshotRevision: z.string() })) }),
    })
    .parse(JSON.parse(drift.out));
  expect([drift.code, r.hasDrift, r.tokens.changed.length]).toEqual([1, true, 1]);
  expect(r.components.revisionMismatches[0]?.snapshotRevision).toBe("8");
  const synced = await runAsync([
    "sync-tokens",
    "--url",
    srv.url,
    "--canvas",
    CANVAS,
    "--tokens",
    f.tokensPath,
    "--write",
  ]);
  expect(synced.code).toBe(0);
  expect(fs.readFileSync(f.tokensPath, "utf8")).toContain("--text: #181614;");
});

test("rejects redirects, bad content-types, oversized bodies, conflicting dark CSS, and sync-CLI live mode", async () => {
  const srv = await startServer((req, res) => {
    if (req.url?.includes("redirect")) {
      res.writeHead(302, { location: "http://127.0.0.1:1/secret" });
      res.end();
      return;
    }
    if (req.url?.includes("huge")) {
      res.writeHead(200, { "content-type": "text/css", "content-length": "3000000" });
      res.end(":root { --a: #fff; }");
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>login</html>");
  });
  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: "redirect" }));
  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: "huge" }), /exceeds/);
  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: CANVAS }), /Content-Type/);
  const conflict = `:root { --a: #fff; }\n@media (prefers-color-scheme: dark) { :root { --a: #111; } }\n:root[data-theme="dark"] { --a: #222; }`;
  expect(() => parseTokensCssToSnapshotTokens(conflict)).toThrow(/Conflicting dark token/);
  const noop = (): void => undefined;
  expect(runCli(["fetch-tokens", "--url", srv.url, "--canvas", CANVAS], noop, noop)).toBe(1);
  expect(runCli(["drift", "--url", srv.url, "--canvas", CANVAS], noop, noop)).toBe(1);
});
