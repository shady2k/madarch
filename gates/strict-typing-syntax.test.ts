import { expect, test } from "bun:test";
import path from "node:path";
import ts from "typescript";
import { loadTsOptions } from "./scan.ts";
import { strictTypingRule } from "./strict-typing-syntax.ts";
import type { StrictTypingRule } from "./strict-typing-syntax.ts";

function findings(text: string): StrictTypingRule[] {
  const root = path.resolve(import.meta.dirname, "..");
  const file = path.join(root, "plugins/data/graph-operations/src/strict-typing-fixture.ts");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const options = loadTsOptions(root);
  const host = ts.createCompilerHost(options, true);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (...args) => (args[0] === file ? source : original(...args));
  const checker = ts.createProgram([file], options, host).getTypeChecker();
  const out: StrictTypingRule[] = [];
  const visit = (node: ts.Node): void => {
    const rule = strictTypingRule(node, checker);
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
    `),
  ).toEqual(["strict-typing/unknown", "strict-typing/double-cast", "strict-typing/unknown"]);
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
