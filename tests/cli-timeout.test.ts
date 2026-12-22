import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import ts from "typescript";
import {
  CLI_PROCESS_TIMEOUT_MS,
  CLI_TEST_TIMEOUT_MS,
  SERVE_READY_TIMEOUT_MS,
  SERVE_TEST_TIMEOUT_MS,
  waitForServerUrl,
} from "./cli-timeout.ts";

const UNIT_DEFAULT_TIMEOUT_MS = 5_000;
const MAX_PROCESS_TIMEOUT_MS = 30_000;
const MAX_TEST_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_IDS = new Set(["CLI_TEST_TIMEOUT_MS", "SERVE_TEST_TIMEOUT_MS"]);
const PROCESS_TIMEOUT_IDS = new Set(["CLI_PROCESS_TIMEOUT_MS"]);
const SYNC_SPAWNS = new Set(["spawnSync", "execFileSync"]);
const SPAWN_TARGETS = ["apps/madarch/src/main.ts", "gates/run.ts"];
const mentionsTarget = (text: string): boolean => SPAWN_TARGETS.some((target) => text.includes(target));

function isFiniteBounded(ms: number, maxMs: number): boolean {
  return Number.isInteger(ms) && ms > UNIT_DEFAULT_TIMEOUT_MS && ms <= maxMs;
}

function collectSpawningHelpers(sf: ts.SourceFile): Set<string> {
  const helpers = new Set<string>();
  const record = (name: string, node: ts.Node): void => {
    if (mentionsTarget(node.getText(sf))) helpers.add(name);
  };
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) record(stmt.name.text, stmt);
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) record(decl.name.text, decl.initializer);
    }
  }
  return helpers;
}

function callsHelper(node: ts.Node, helpers: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (cur: ts.Node): void => {
    if (found) return;
    if (ts.isStringLiteral(cur) && mentionsTarget(cur.text)) found = true;
    if (ts.isCallExpression(cur) && ts.isIdentifier(cur.expression) && helpers.has(cur.expression.text)) found = true;
    ts.forEachChild(cur, visit);
  };
  visit(node);
  return found;
}

function validTimeoutExpr(expr: ts.Expression | undefined, ids: ReadonlySet<string>, maxMs: number): boolean {
  if (!expr) return false;
  if (ts.isIdentifier(expr)) return ids.has(expr.text);
  if (!ts.isNumericLiteral(expr)) return false;
  return isFiniteBounded(Number(expr.text.replaceAll("_", "")), maxMs);
}

const propKey = (name: ts.PropertyName): string => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : "");

function hasTimeoutOption(arg: ts.Expression | undefined, ids: ReadonlySet<string>, maxMs: number): boolean {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return false;
  for (const prop of arg.properties) {
    if (ts.isPropertyAssignment(prop) && propKey(prop.name) === "timeout") {
      return validTimeoutExpr(prop.initializer, ids, maxMs);
    }
  }
  return false;
}

function nodeLoc(fileName: string, sf: ts.SourceFile, node: ts.Node): string {
  return `${fileName}:${String(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1)}`;
}

function testBody(args: ts.NodeArray<ts.Expression>): ts.Expression | undefined {
  const [, second, third] = args;
  if (!third) return second;
  return second && !ts.isObjectLiteralExpression(second) ? second : third;
}

function hasBoundedTestTimeout(args: ts.NodeArray<ts.Expression>, body: ts.Expression): boolean {
  const [, second, third] = args;
  if (!third) return false;
  if (second === body) return validTimeoutExpr(third, TEST_TIMEOUT_IDS, MAX_TEST_TIMEOUT_MS);
  return hasTimeoutOption(second, TEST_TIMEOUT_IDS, MAX_TEST_TIMEOUT_MS);
}

function checkTestCall(
  node: ts.CallExpression,
  fileName: string,
  sf: ts.SourceFile,
  helpers: ReadonlySet<string>,
): string | undefined {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "test") return undefined;
  const body = testBody(node.arguments);
  if (!body || !callsHelper(body, helpers) || hasBoundedTestTimeout(node.arguments, body)) return undefined;
  const label = node.arguments[0]?.getText(sf) ?? "<test>";
  return `${nodeLoc(fileName, sf, node)} ${label}`;
}

function checkSyncSpawn(node: ts.CallExpression, fileName: string, sf: ts.SourceFile): string | undefined {
  if (!ts.isIdentifier(node.expression) || !SYNC_SPAWNS.has(node.expression.text)) return undefined;
  const first = node.arguments[0];
  if (first && ts.isStringLiteral(first) && first.text === "git") return undefined;
  if (hasTimeoutOption(node.arguments[2], PROCESS_TIMEOUT_IDS, MAX_PROCESS_TIMEOUT_MS)) return undefined;
  return `${nodeLoc(fileName, sf, node)} ${node.expression.text}`;
}

function findTimeoutViolations(fileName: string, source: string): string[] {
  if (!mentionsTarget(source)) return [];
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const helpers = collectSpawningHelpers(sf);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const hit = checkTestCall(node, fileName, sf, helpers) ?? checkSyncSpawn(node, fileName, sf);
      if (hit) violations.push(hit);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

class FakeServer extends EventEmitter {
  readonly stdout = new PassThrough();
  exitCode: number | null = null;
}

function makeFakeTimer() {
  let cb: (() => void) | undefined;
  let ms: number | undefined;
  let cancelled = false;
  const schedule = (fn: () => void, delay: number) => {
    cb = fn;
    ms = delay;
    return () => {
      cancelled = true;
    };
  };
  return { schedule, delay: () => ms, cancelled: () => cancelled, fire: () => cb?.() };
}

void test("CLI/serve timeout constants, wrappers, and default 5s unit limit remain intact", () => {
  assert.ok(isFiniteBounded(CLI_PROCESS_TIMEOUT_MS, MAX_PROCESS_TIMEOUT_MS));
  assert.ok(isFiniteBounded(SERVE_READY_TIMEOUT_MS, MAX_PROCESS_TIMEOUT_MS));
  assert.ok(isFiniteBounded(CLI_TEST_TIMEOUT_MS, MAX_TEST_TIMEOUT_MS));
  assert.ok(isFiniteBounded(SERVE_TEST_TIMEOUT_MS, MAX_TEST_TIMEOUT_MS));
  assert.equal(Math.min(CLI_TEST_TIMEOUT_MS, CLI_PROCESS_TIMEOUT_MS), CLI_PROCESS_TIMEOUT_MS);
  assert.equal(Math.min(SERVE_TEST_TIMEOUT_MS, SERVE_READY_TIMEOUT_MS), SERVE_READY_TIMEOUT_MS);
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as { scripts?: { test?: string } };
  assert.equal(pkg.scripts?.test, "bun test tests/*.test.ts");
  assert.equal(fs.existsSync(path.resolve("bunfig.toml")), false);
  const helper = fs.readFileSync(path.resolve("tests/cli-timeout.ts"), "utf8");
  assert.match(helper, /test\(name,\s*\{\s*timeout:\s*CLI_TEST_TIMEOUT_MS\s*\},\s*fn\)/);
  assert.match(helper, /test\(name,\s*\{\s*timeout:\s*SERVE_TEST_TIMEOUT_MS\s*\},\s*fn\)/);
});

void test("every main.ts- or gates/run.ts-spawning test and sync spawn in tests/*.test.ts is bounded", () => {
  const dir = path.resolve("tests");
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".test.ts") && name !== "cli-timeout.test.ts")
    .sort();
  const violations = files.flatMap((name) =>
    findTimeoutViolations(`tests/${name}`, fs.readFileSync(path.join(dir, name), "utf8")),
  );
  assert.deepEqual(violations, []);
});

void test("timeout checker catches missing or unbounded test and spawnSync timeouts", () => {
  const wrap = (testLine: string, spawnOpts = ", { timeout: CLI_PROCESS_TIMEOUT_MS }") => `
    function runApp(args: string[], compiled = false) {
      const argv = compiled ? args : ["apps/madarch/src/main.ts", ...args];
      return spawnSync(process.execPath, argv${spawnOpts});
    }
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
    ${testLine}
  `;
  const ok = `void test("cli", { timeout: CLI_TEST_TIMEOUT_MS }, () => { runApp(["status"]); });`;
  const badTests = [
    `void test("cli", () => { runApp([]); });`,
    `void test("cli", { timeout: 5_000 }, () => { runApp([]); });`,
    `void test("cli", { timeout: Infinity }, () => { runApp([]); });`,
    `void test("cli", { timeout: 999_999 }, () => { runApp([]); });`,
    `void test("cli", () => { runApp([]); }, 5_000);`,
  ];
  for (const line of badTests) assert.equal(findTimeoutViolations("a.test.ts", wrap(line)).length, 1, line);
  for (const opts of ["", ", { timeout: 5_000 }", ", { timeout: CLI_TEST_TIMEOUT_MS }", ", { timeout: Infinity }"]) {
    assert.equal(findTimeoutViolations("a.test.ts", wrap(ok, opts)).length, 1, opts);
  }
  const execBad = `${wrap(ok)}execFileSync(process.execPath, ["apps/madarch/src/main.ts"]);`;
  assert.equal(findTimeoutViolations("a.test.ts", execBad).length, 1);
  assert.deepEqual(findTimeoutViolations("a.test.ts", wrap(`void test("cli", () => { runApp([]); }, 20_000);`)), []);
  assert.deepEqual(findTimeoutViolations("a.test.ts", wrap(ok)), []);
  const g6 = (line: string, opts = ", timeout: CLI_PROCESS_TIMEOUT_MS") =>
    `function runGates(d: string) { return spawnSync(process.execPath, ["gates/run.ts"], { cwd: d${opts} }); }\n${line}`;
  const g6Ok = `cliTest("g6", () => { runGates("."); });`;
  assert.equal(findTimeoutViolations("g6.test.ts", g6(`void test("g6", () => { runGates("."); });`)).length, 1);
  assert.equal(findTimeoutViolations("g6.test.ts", g6(g6Ok, "")).length, 1);
  assert.deepEqual(findTimeoutViolations("g6.test.ts", g6(g6Ok)), []);
});

void test("waitForServerUrl handles URL match, early exit, and expiry with a controllable timer", async () => {
  const t1 = makeFakeTimer();
  const ready = new FakeServer();
  const p1 = waitForServerUrl(ready, "http://127.0.0.1:1234", 5_000, t1.schedule);
  ready.stdout.write("madarch listening at http://127.0.0.1:1234\n");
  assert.match(await p1, /127\.0\.0\.1:1234/);
  assert.equal(t1.delay(), 5_000);
  assert.equal(t1.cancelled(), true);

  const t2 = makeFakeTimer();
  const crashed = new FakeServer();
  const p2 = waitForServerUrl(crashed, "http://127.0.0.1:1234", 5_000, t2.schedule);
  crashed.exitCode = 1;
  crashed.emit("exit");
  assert.equal(await p2, "");
  assert.equal(t2.cancelled(), true);

  const t3 = makeFakeTimer();
  const silent = new FakeServer();
  let settled = false;
  const p3 = waitForServerUrl(silent, "http://127.0.0.1:1234", 40, t3.schedule).then((out) => {
    settled = true;
    return out;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(t3.delay(), 40);
  t3.fire();
  assert.equal(await p3, "");
  assert.equal(t3.cancelled(), true);
});
