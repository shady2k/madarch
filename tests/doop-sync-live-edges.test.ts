import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { buildDriftReport } from "../tools/doop-sync/drift.ts";
import {
  fetchLiveTokensCss,
  fetchLiveTokensSnapshot,
  parseTokensCssToSnapshotTokens,
} from "../tools/doop-sync/live.ts";
import { runCliAsync } from "../tools/doop-sync/run.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];
const servers: http.Server[] = [];

const mkDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-edge-"));
  tempDirs.push(dir);
  return dir;
};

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

async function runAsync(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCliAsync(
    argv,
    (line) => out.push(line),
    (line) => err.push(line),
    {},
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function expectRejects<T>(promise: Promise<T>, pattern: RegExp): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error instanceof Error ? error.message : String(error)).toMatch(pattern);
    return;
  }
  throw new Error("Expected promise to reject");
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  }
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("stops streaming oversized body without Content-Length", async () => {
  let pulledBytes = 0;
  let cancelled = false;
  const chunk = new Uint8Array(256 * 1024).fill(0x20);
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulledBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const fakeFetch = Object.assign(
    () => Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/css" } })),
    { preconnect: globalThis.fetch.preconnect.bind(globalThis.fetch) },
  );

  await expectRejects(
    fetchLiveTokensCss({ baseUrl: "http://127.0.0.1:1", canvasId: CANVAS, fetchImpl: fakeFetch }),
    /exceeds/,
  );
  expect(cancelled).toBe(true);
  expect(pulledBytes).toBeLessThanOrEqual(2 * 1024 * 1024 + chunk.byteLength);
});

test("rejects oversized chunked and gzip-compressed HTTP responses", async () => {
  const hugeCss = `:root { --a: #fff; }\n${"/* padding */\n".repeat(200_000)}`;
  const gzipped = zlib.gzipSync(Buffer.from(hugeCss, "utf8"));
  expect(gzipped.byteLength).toBeLessThan(2 * 1024 * 1024);
  const srv = await startServer((req, res) => {
    if (req.url?.includes("chunked")) {
      res.writeHead(200, { "content-type": "text/css", "transfer-encoding": "chunked" });
      for (let i = 0; i < 10; i += 1) res.write(Buffer.alloc(256 * 1024, 0x20));
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": "text/css",
      "content-encoding": "gzip",
      "content-length": String(gzipped.byteLength),
    });
    res.end(gzipped);
  });
  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: "chunked" }), /exceeds/);
  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: "gzip" }), /exceeds/);
});

test("rejects missing Content-Type and validates CSS for both plain and --json fetch-tokens", async () => {
  const conflict = `:root { --a: #fff; }\n@media (prefers-color-scheme: dark) { :root { --a: #111; } }\n:root[data-theme="dark"] { --a: #222; }`;
  const valid = `:root { --a: #fff; }\n:root[data-theme="dark"] { --a: #111; }\n`;
  const srv = await startServer((req, res) => {
    if (req.url?.includes("noct")) {
      res.writeHead(200);
      res.end(valid);
      return;
    }
    if (req.url?.includes("conflict")) {
      res.writeHead(200, { "content-type": "text/css" });
      res.end(conflict);
      return;
    }
    res.writeHead(200, { "content-type": "text/css" });
    res.end(valid);
  });

  await expectRejects(fetchLiveTokensCss({ baseUrl: srv.url, canvasId: "noct" }), /Content-Type/);
  const plainConflict = await runAsync(["fetch-tokens", "--url", srv.url, "--canvas", "conflict"]);
  const jsonConflict = await runAsync(["fetch-tokens", "--url", srv.url, "--canvas", "conflict", "--json"]);
  expect([plainConflict.code, plainConflict.out]).toEqual([1, ""]);
  expect([jsonConflict.code, jsonConflict.out]).toEqual([1, ""]);
  expect(plainConflict.err).toMatch(/Conflicting dark token/);
  expect(jsonConflict.err).toMatch(/Conflicting dark token/);

  const plainOk = await runAsync(["fetch-tokens", "--url", srv.url, "--canvas", CANVAS]);
  expect([plainOk.code, plainOk.out]).toEqual([0, valid]);
});

test("resolves dark var() references to :root tokens for self-drift and sync-tokens", async () => {
  const inheritedCss = `:root { --brand: #0177d3; --text: #181614; }\n:root[data-theme="dark"] { --accent: var(--brand); --text: #f5f2ec; }\n`;
  const tokens = parseTokensCssToSnapshotTokens(inheritedCss);
  expect(tokens).toEqual([
    { name: "--accent", light: undefined, dark: "#0177d3" },
    { name: "--brand", light: "#0177d3", dark: undefined },
    { name: "--text", light: "#181614", dark: "#f5f2ec" },
  ]);
  const manifest = { schemaVersion: 1, canvasId: CANVAS, components: [] };
  expect(buildDriftReport(inheritedCss, { canvasId: CANVAS, tokens, components: [] }, manifest, mkDir()).hasDrift).toBe(
    false,
  );
  const srv = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
    res.end(inheritedCss);
  });
  const liveSnap = await fetchLiveTokensSnapshot({ baseUrl: srv.url, canvasId: CANVAS });
  expect(buildDriftReport(inheritedCss, liveSnap, manifest, mkDir()).hasDrift).toBe(false);
  const targetPath = path.join(mkDir(), "tokens.css");
  const initialCss = `:root { --brand: #000000; --text: #181614; }\n:root[data-theme="dark"] { --accent: #000000; --text: #f5f2ec; }\n`;
  fs.writeFileSync(targetPath, initialCss, "utf8");
  const args = ["sync-tokens", "--url", srv.url, "--canvas", CANVAS, "--tokens", targetPath, "--write"];
  expect((await runAsync(args)).code).toBe(0);
  const updated = fs.readFileSync(targetPath, "utf8");
  expect([updated.includes("--brand: #0177d3;"), updated.includes("--accent: #0177d3;")]).toEqual([true, true]);
});
