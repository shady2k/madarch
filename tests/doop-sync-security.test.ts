import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTokensUrl } from "../tools/doop-sync/live.ts";
import { parsePullHtmlMetadata } from "../tools/doop-sync/pull-html.ts";
import { parsePullOutput } from "../tools/doop-sync/pull-parser.ts";
import { runCli } from "../tools/doop-sync/run.ts";
import { loadSnapshot } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const FIXTURE_DIR = path.join(import.meta.dir, "fixtures/doop-pull-cli");
const tempDirs: string[] = [];
const mkDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-sec-"));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("parsePullOutput reads real @doop-design/cli pull --ready --expand fixture", () => {
  const fromDir = parsePullOutput(FIXTURE_DIR);
  expect(fromDir.canvasId).toBe(CANVAS);
  expect(fromDir.components).toEqual([
    {
      id: "cbtn000001",
      name: "Button",
      description: "Primary button",
      sourcePath: "designs/components/button.html",
      revision: 4,
    },
    {
      id: "cjhi7ga605",
      name: "TypeCatalog",
      description: "Type catalog component",
      sourcePath: "designs/components/typecatalog.html",
      revision: 8,
    },
  ]);

  const fromStateFile = parsePullOutput(path.join(FIXTURE_DIR, ".doop/state.json"));
  expect(fromStateFile.canvasId).toBe(CANVAS);
  expect(fromStateFile.components.map((c) => [c.id, c.revision])).toEqual([
    ["cbtn000001", 4],
    ["cjhi7ga605", 8],
  ]);

  const lines: string[] = [];
  const jsonFixture = path.join(FIXTURE_DIR, "pull-output.json");
  const code = runCli(["parse-pull", "--pull", jsonFixture, "--canvas", CANVAS, "--json"], (l) => lines.push(l));
  expect(code).toBe(0);
  const parsed = JSON.parse(lines.join("\n")) as { components: Array<{ id: string; revision: number }> };
  expect(parsed.components.map((c) => [c.id, c.revision])).toEqual([
    ["cjhi7ga605", 8],
    ["cbtn000001", 4],
  ]);
});

test("parsePullHtmlMetadata ignores comments, inert elements, and attribute text", () => {
  const html = `<!doctype html><html><head>
<meta name="doop:id" content="cjhi7ga605">
<meta name="doop:name" content="TypeCatalog">
<meta name="doop:revision" content="8">
<script>const decoy = '<meta name="doop:revision" content="6">';</script>
<style>/* <meta name="doop:revision" content="5"> */</style>
<title><meta name="doop:revision" content="4"></title>
<template><meta name="doop:revision" content="3"></template>
<noscript><meta name="doop:revision" content="2"></noscript>
</head><body data-doop-source-path="src/components/type-catalog.tsx" title='a>b <meta name="doop:revision" content="1">'>
<textarea><meta name="doop:revision" content="0"></textarea>
<!-- <meta name="doop:revision" content="7"> -->
<div data-doop-revision="9"></div>
</body></html>`;
  expect(parsePullHtmlMetadata(html, "type-catalog.html")).toEqual({
    id: "cjhi7ga605",
    name: "TypeCatalog",
    description: null,
    sourcePath: "src/components/type-catalog.tsx",
    revision: "8",
  });
  const conflict = `<meta name="doop:id" content="a"><meta name="doop:name" content="A"><meta name="doop:revision" content="8"><meta name="doop:revision" content="7">`;
  expect(() => parsePullHtmlMetadata(conflict, "dup.html")).toThrow(/Conflicting meta/);
});

test("parsePullOutput rejects scripts, failed CLI envelopes, and symlinks", () => {
  const pullDir = mkDir();
  fs.writeFileSync(path.join(pullDir, "evil.js"), "throw new Error('must never execute');", "utf8");
  expect(() => parsePullOutput(path.join(pullDir, "evil.js"))).toThrow(/script file/i);

  const failedJson = path.join(pullDir, "failed.json");
  fs.writeFileSync(failedJson, JSON.stringify({ ok: false, data: { components: [] } }), "utf8");
  expect(() => parsePullOutput(failedJson)).toThrow(/failure or conflict/);

  const outside = path.join(mkDir(), "secret.html");
  fs.writeFileSync(outside, `<meta name="doop:id" content="x"><meta name="doop:name" content="X">`, "utf8");
  const escapeDir = mkDir();
  fs.symlinkSync(outside, path.join(escapeDir, "escape.html"));
  expect(() => parsePullOutput(escapeDir)).toThrow(/Symlink rejected/);

  const stateDir = mkDir();
  fs.mkdirSync(path.join(stateDir, ".doop"));
  fs.symlinkSync(outside, path.join(stateDir, ".doop/state.json"));
  expect(() => parsePullOutput(stateDir)).toThrow(/Symlink rejected/);
});

test("rejects unsafe canvasIds, URLs, paths, token names, revisions, and prototype keys", () => {
  expect(() => buildTokensUrl("https://doop.design", "../admin")).toThrow(/Unsafe canvasId/);
  expect(() => buildTokensUrl("https://doop.design", "a?b=c")).toThrow(/Unsafe canvasId/);
  expect(() => buildTokensUrl("file:///etc/passwd", CANVAS)).toThrow(/protocol/);
  expect(() => buildTokensUrl("https://user:pass@doop.design", CANVAS)).toThrow(/credentials/);
  expect(() => buildTokensUrl("https://doop.design?x=1", CANVAS)).toThrow(/query/);

  const dir = mkDir();
  const badSamples: string[] = [
    JSON.stringify({ canvasId: CANVAS, tokens: [{ name: "--a; } body {", light: "#fff" }], components: [] }),
    JSON.stringify({ canvasId: CANVAS, tokens: [], components: [{ id: "1", name: "A", sourcePath: "../secret.tsx" }] }),
    JSON.stringify({ canvasId: CANVAS, tokens: [], components: [{ id: "1", name: "A", sourcePath: "/etc/passwd" }] }),
    JSON.stringify({
      canvasId: CANVAS,
      tokens: [],
      components: [{ id: "1", name: "A", sourcePath: "javascript:alert(1)" }],
    }),
    JSON.stringify({ canvasId: CANVAS, tokens: [], components: [{ id: "1", name: "A", revision: -1 }] }),
    JSON.stringify({ canvasId: CANVAS, tokens: [], components: [{ id: "1", name: "A", revision: 1.5 }] }),
    JSON.stringify({ canvasId: CANVAS, tokens: [], components: [{ id: "1", name: "A", revision: "8\n9" }] }),
    `{"canvasId":"${CANVAS}","tokens":[],"components":[],"__proto__":{"polluted":true}}`,
  ];
  for (const [idx, raw] of badSamples.entries()) {
    const file = path.join(dir, `bad-${String(idx)}.json`);
    fs.writeFileSync(file, raw, "utf8");
    expect(() => loadSnapshot(file, { requireTokens: false, requireComponents: false })).toThrow();
  }
});
