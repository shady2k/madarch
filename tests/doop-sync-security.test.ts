import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTokensUrl } from "../tools/doop-sync/live.ts";
import { parsePullOutput } from "../tools/doop-sync/pull-parser.ts";
import { runCli } from "../tools/doop-sync/run.ts";
import { loadSnapshot } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];
const mkDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-sec-"));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("parsePullOutput reads declarative HTML and JSON metadata without executing scripts", () => {
  const pullDir = mkDir();
  fs.writeFileSync(path.join(pullDir, "evil.js"), "throw new Error('must never execute');", "utf8");
  fs.writeFileSync(
    path.join(pullDir, "type-catalog.html"),
    `<!doctype html><html><head><meta name="doop:id" content="cjhi7ga605"><meta name="doop:name" content="TypeCatalog"><meta name="doop:revision" content="8"><script>throw new Error("boom")</script></head><body data-doop-source-path="src/components/type-catalog.tsx"></body></html>`,
    "utf8",
  );
  const parsed = parsePullOutput(pullDir);
  expect(parsed.components).toEqual([
    {
      id: "cjhi7ga605",
      name: "TypeCatalog",
      description: null,
      sourcePath: "src/components/type-catalog.tsx",
      revision: "8",
    },
  ]);
  expect(() => parsePullOutput(path.join(pullDir, "evil.js"))).toThrow(/script file/i);

  const jsonPath = path.join(mkDir(), "pull.json");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({
      canvasId: CANVAS,
      components: [{ id: "c1", name: "Button", rev: 4, file: "src/components/button.tsx" }],
    }),
    "utf8",
  );
  const lines: string[] = [];
  const code = runCli(["parse-pull", "--pull", jsonPath, "--canvas", CANVAS, "--json"], (l) => lines.push(l));
  expect(code).toBe(0);
  const out = JSON.parse(lines.join("\n")) as { components: Array<{ revision: number; sourcePath: string }> };
  expect(out.components[0]?.revision).toBe(4);
  expect(out.components[0]?.sourcePath).toBe("src/components/button.tsx");
});

test("parsePullOutput rejects symlinks escaping the pull directory", () => {
  const outside = path.join(mkDir(), "secret.html");
  fs.writeFileSync(outside, `<meta name="doop:id" content="x"><meta name="doop:name" content="X">`, "utf8");
  const pullDir = mkDir();
  fs.symlinkSync(outside, path.join(pullDir, "escape.html"));
  expect(() => parsePullOutput(pullDir)).toThrow(/Symlink rejected/);

  const manifestDir = mkDir();
  fs.symlinkSync(outside, path.join(manifestDir, "manifest.json"));
  expect(() => parsePullOutput(manifestDir)).toThrow(/Symlink rejected/);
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
