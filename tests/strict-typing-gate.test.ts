import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { loadTsOptions } from "../gates/scan.ts";
import { operationFragments, operationRule } from "../gates/strict-operation-syntax.ts";
import { BASELINE } from "../gates/strict-typing-baseline.ts";
import { strictTypingRule } from "../gates/strict-typing-syntax.ts";
import { checkStrictTyping, scanStrictTyping } from "../gates/strict-typing.ts";

function findings(text: string): string[] {
  const root = path.resolve(import.meta.dirname, "..");
  const file = path.join(root, "plugins/data/graph-operations/src/strict-typing-fixture.ts");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const options = loadTsOptions(root);
  const host = ts.createCompilerHost(options, true);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (...args) => (args[0] === file ? source : original(...args));
  const checker = ts.createProgram([file], options, host).getTypeChecker();
  const out: string[] = [];
  const fragments = new Set<string>();
  operationFragments(source, fragments);
  const visit = (node: ts.Node): void => {
    const rule = strictTypingRule(node, checker) ?? operationRule(node, checker, fragments);
    if (rule) out.push(rule);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const zod = 'import { z } from "zod"; const schema = z.object({ id: z.string() });';

test("reports unsafe keywords, maps and parenthesized double assertions", () => {
  expect(
    findings(`
      type Loose = any;
      type LooseMap = Record<string, unknown>;
      const coerced = (42 as (unknown))! as string;
      const unrelated = obj.any + obj.unknown + "any unknown";
    `),
  ).toEqual(["strict-typing/any", "strict-typing/unknown", "strict-typing/double-cast"]);
});

test("allows raw JSON only when immediately consumed by a strict schema", () => {
  expect(
    findings(`${zod}
      function inline(input: string) { return schema.parse(JSON.parse(input) as unknown); }
      function separate(input: string) { const raw: unknown = JSON.parse(input); return schema.parse(raw); }
      function premature(input: string) { const raw: unknown = JSON.parse(input); consume(raw); return schema.parse(raw); }
      function cast(input: string) { return schema.parse(JSON.parse(input) as unknown as Record<string, string>); }
      function passthrough(input: string) { return z.unknown().parse(JSON.parse(input) as unknown); }
      function nested(input: string) { return z.object({ value: z.unknown() }).parse(JSON.parse(input) as unknown); }
      async function http(request: Request) { const raw: unknown = await request.json(); return schema.safeParse(raw); }
    `),
  ).toEqual(["strict-typing/unknown", "strict-typing/double-cast", "strict-typing/unknown", "strict-typing/unknown"]);
});

test("a shadowed JSON reader and a duck-typed parse method do not qualify", () => {
  expect(
    findings(`${zod}
      function spoof(JSON: { parse(): number }) { return schema.parse(JSON.parse() as unknown); }
      const fake = { parse: (input: number) => input };
      fake.parse(JSON.parse("42") as unknown);
    `),
  ).toEqual(["strict-typing/unknown", "strict-typing/unknown"]);
});

test("detects raw invoke forms and operation filters, not protocol names or file extensions", () => {
  expect(
    findings(
      [
        'invoke("task.list", {});',
        'context?.["invoke"]?.(`task.${action}`, {});',
        'const { invoke: call } = context; call("task." + action, {});',
        'const named = context.invoke; named(("task.list"), {});',
        "context.invoke(descriptor, {});",
        'const request = { name: "task.list" };',
        'names.filter((name) => name.endsWith(".list"));',
        'op.name["startsWith"](`task.`);',
        'operationName.includes(".translation.");',
        'operation.name === "custom.retry";',
        "/\\.list$/.test(operation.name);",
        'file.name.endsWith(".ts");',
      ].join("\n"),
    ),
  ).toEqual([
    ...Array<string>(4).fill("strict-typing/string-invoke"),
    ...Array<string>(5).fill("strict-typing/string-operation-filter"),
  ]);
});

test("recognizes operation names declared only in typed descriptors", () => {
  expect(
    findings(`
      const descriptor = defineOperation("task.inspect", decoder);
      const found = names.filter((name) => name === "task.inspect");
    `),
  ).toEqual(["strict-typing/string-operation-filter"]);
});

function withRepo(fn: (root: string, git: (...args: string[]) => void) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-strict-typing-"));
  const git = (...args: string[]): void => {
    execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
  };
  try {
    git("init", "-q");
    fs.mkdirSync(path.join(root, "gates"));
    fn(root, git);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("scan includes non-package code and ratchet rejects added, replaced and stale entries", () => {
  withRepo((root, git) => {
    const write = (file: string, text: string): void => {
      fs.writeFileSync(path.join(root, file), text);
    };
    const debt = (): string =>
      scanStrictTyping(root)
        .map((v) => v.key)
        .sort()
        .join("\n") + "\n";
    const codes = (): string[] => checkStrictTyping(root, "HEAD").map((v) => v.rule);
    write("legacy.mts", "type Existing = unknown;");
    write(BASELINE, debt());
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    write("legacy.mts", "\n\n type Existing=unknown;");
    expect(codes()).toEqual([]);
    write("outside.cjs", 'context["invoke"]("task.list", {});');
    expect(codes()).toEqual(["strict-typing/string-invoke"]);
    write("legacy.mts", "type New = unknown;");
    write(BASELINE, debt());
    expect(codes()).toEqual(["strict-typing/baseline", "strict-typing/baseline"]);
    write("legacy.mts", "type New = string;");
    write("outside.cjs", "/** @type {any} */ const loose = 0;");
    write(BASELINE, "");
    expect(codes()).toEqual(["strict-typing/any"]);
    write("outside.cjs", "");
    expect(codes()).toEqual([]);
  });
});

test("rejects top-type union aliases and arbitrary double casts", () => {
  expect(
    findings(`
      type FakeUnknown = object | string | number | boolean | bigint | symbol | null | undefined;
      type EmptyTop = {} | null | undefined;
      const widened = (42 as number) as string;
      const viaObj = ({} as object) as { id: string };
    `),
  ).toEqual([
    "strict-typing/unknown",
    "strict-typing/unknown",
    "strict-typing/double-cast",
    "strict-typing/double-cast",
  ]);
});

test("rejects unvalidated parse* functions and fake catch callbacks", () => {
  expect(
    findings(`
      function parseLabel(value: unknown) { return value; }
      function parseStrict(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
      const fake = { catch(cb: (value: string) => void) { cb("x"); } };
      fake.catch((error: unknown) => String(error));
      void Promise.resolve().catch((error: unknown) => String(error));
    `),
  ).toEqual(["strict-typing/unknown", "strict-typing/unknown", "strict-typing/unknown"]);
});

test("rejects parse* functions with cast return types and Invoke outside SDK transport", () => {
  expect(
    findings(`
      function parseLabel(value: unknown): string { return value as string; }
      type Invoke = (value: unknown) => number;
      const isString = (value: unknown): value is string => typeof value === "string";
    `),
  ).toEqual(["strict-typing/unknown", "strict-typing/unknown"]);
});
