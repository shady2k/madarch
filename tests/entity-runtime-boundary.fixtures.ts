import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkEntityRuntimeBoundary } from "../gates/entity-runtime-boundary.ts";

const write = (root: string, file: string, content: string): void => {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

function seedWidget(root: string): void {
  write(
    root,
    "plugins/entity/widget/src/schema.ts",
    `export const schema = {
      prefix: "widget",
      catalogId: "acme.widget",
      kind: "acme.widget",
      relations: {
        out: ["linksTo", "acme.widget-slot"],
        in: ["attached_to"],
        keyOnly: ["acme.widget-slot"],
        endpoints: { "acme.widget-slot": [["widget"], ["slot", "pin"]] },
      },
    } as const;`,
  );
}

function seedFourPluginLayout(root: string): void {
  // Real 4-plugin structure: RELATION_RULES & computed RELATION_TYPES in store.ts, imported by spec.ts.
  write(
    root,
    "plugins/entity/task/src/store.ts",
    `export const RELATION_RULES = Object.freeze({
      out: Object.freeze(["implements", "blocks", "depends_on"] as const),
      in: Object.freeze(["blocks", "decides", "depends_on"] as const),
    });
    export const RELATION_TYPES = Object.freeze([...new Set([...RELATION_RULES.out, ...RELATION_RULES.in])]);`,
  );
  write(
    root,
    "plugins/entity/task/src/spec.ts",
    `import { RELATION_RULES, RELATION_TYPES } from "./store.ts";
    export const TASK_TYPE_RULE = Object.freeze({
      prefix: "task",
      entityType: "task",
      kind: "work.task",
      relationTypes: RELATION_TYPES,
      relations: RELATION_RULES,
    });`,
  );
}

function seedAdrLayout(root: string): void {
  write(
    root,
    "plugins/entity/adr/src/store.ts",
    `export const RELATION_RULES = Object.freeze({ out: Object.freeze(["decides"] as const), in: Object.freeze(["describes"] as const) });
    export const RELATION_TYPES = Object.freeze([...new Set([...RELATION_RULES.out, ...RELATION_RULES.in])]);`,
  );
  write(
    root,
    "plugins/entity/adr/src/spec.ts",
    `import { RELATION_RULES as ADR_REL, RELATION_TYPES as ADR_TYPES } from "./store.ts";
    export const ADR_TYPE_RULE = Object.freeze({
      prefix: "adr",
      entityType: "adr",
      kind: "doc.adr",
      relationTypes: ADR_TYPES,
      relations: ADR_REL,
    });`,
  );
}

function checkPositive(root: string): void {
  write(
    root,
    "packages/entity-runtime/src/relations.ts",
    `import type { Graph } from "@madarch/contract-graph";
    export function validate(schema: { prefix: string; relations: { out: readonly string[]; in: readonly string[] } }, type: string, from: string, to: string, g: Graph) {
      if (!g || from === to || !/^[a-z0-9][a-z0-9._:-]*$/.test(from) || !/^[a-z][a-z0-9-]*$/.test(schema.prefix)) {
        throw new Error("Invalid relation endpoints");
      }
      const ok = from === schema.prefix && schema.relations.out.includes(type);
      const token = \`entity.\${schema.prefix}\`;
      const pluginId = \`system.entity.\${schema.prefix}\`;
      return { ok, token, pluginId, op: "relation.link", message: "Missing graph" };
    }`,
  );
  assert.deepEqual(checkEntityRuntimeBoundary(root), []);
}

const PREFIX = "Domain-specific rule literal in shared runtime: ";
const NEGATIVE_CASES: ReadonlyArray<readonly [name: string, code: string, expected: readonly string[]]> = [
  ["imported store.ts depends_on", `export const x = "depends_on";`, ["1:depends_on"]],
  ["computed Set spread implements", `export const x = "implements";`, ["1:implements"]],
  ["aliased import decides", `export const x = "decides";`, ["1:decides"]],
  ["aliased import describes", `export const x = "describes";`, ["1:describes"]],
  ["schema out linksTo", `export const x = "linksTo";`, ["1:linksTo"]],
  ["schema in attached_to", `export const x = "attached_to";`, ["1:attached_to"]],
  ["endpoint key acme.widget-slot", `export const t = { "acme.widget-slot": true };`, ["1:acme.widget-slot"]],
  ["endpoint target pin", `export const x = "pin";`, ["1:pin"]],
  ["entity object key task", `export const t = { task: true };`, ["1:task"]],
  ["string concat domain ns", `export const x = "code" + ".contains";`, ["1:code.contains"]],
  ["array join domain ns", `export const x = ["work", "task"].join(".");`, ["1:work.task", "1:task"]],
  ["object prop fold", `const o = { ref: "widget" };\nexport const x = o.ref;`, ["1:widget", "2:widget"]],
  ["template constant folding", `const p = "acme.";\nexport const x = \`\${p}widget\`;`, ["2:acme.widget"]],
  ["template domain ns prefix", `export const f = (x: string) => \`code.\${x}\`;`, ["1:code...."]],
  ["undeclared domain ns", `export const x = "container.contains-component";`, ["1:container.contains-component"]],
  ["regex domain ns", `export const re = /^code\\.reads-table$/;`, ["1:/^code\\.reads-table$/"]],
  ["regex known entity term", `export const re = /^task$/;`, ["1:/^task$/ (task)"]],
  ["regex word-bounded relation term", `export const re = /\\bdepends_on\\b/;`, ["1:/\\bdepends_on\\b/ (depends_on)"]],
  ["regex alternation of entity terms", `export const re = /^(adr|task)$/;`, ["1:/^(adr|task)$/ (adr)"]],
  ["RegExp constructor known term", `const p = "^task$";\nexport const re = new RegExp(p);`, ["2:^task$ (task)"]],
];

function checkNegativeCases(root: string): void {
  const target = "packages/entity-runtime/src/relations.ts";
  for (const [name, code, expected] of NEGATIVE_CASES) {
    write(root, target, code);
    const violations = checkEntityRuntimeBoundary(root);
    for (const v of violations) {
      assert.equal(v.rule, "G2/entity-runtime-no-domain-rule", `[${name}] wrong rule`);
      assert.notEqual(v.severity, "warn", `[${name}] must not be warn`);
    }
    const actual = violations.map((v) => `${String(v.line)}:${v.message.replace(PREFIX, "")}`);
    assert.deepEqual(actual, expected, `[${name}] unexpected violations`);
  }
}

const SCOPED_VALID: Readonly<Record<string, string>> = {
  "packages/entity-runtime/src/relation-inputs.ts": `export function relationInputs(closed: (v: unknown) => unknown, text: unknown) {
  const link = closed({ note: text });
  return { link };
}`,
  "packages/entity-runtime/src/relations.ts": `function relTarget(fields: Record<string, unknown>) {
  return fields["note"];
}
const mergeData = (prev?: Record<string, unknown>) => prev?.["note"];
export { relTarget, mergeData };`,
  "packages/entity-runtime/src/schema.ts": `export function describeDependencies(edge: { role: string }) {
  const dependencies: Array<{ role: string }> = [];
  dependencies.push({ role: edge.role });
  return dependencies;
}`,
};

const SCOPED_NEGATIVE: ReadonlyArray<readonly [name: string, file: string, code: string, expected: readonly string[]]> =
  [
    [
      "schema.ts domain literal role",
      "packages/entity-runtime/src/schema.ts",
      `export function describeDependencies(t: string, edge: { role: string }) {
  const dependencies: Array<{ role: string }> = [];
  dependencies.push({ role: edge.role });
  if (t === "role") return dependencies;
  return dependencies;
}`,
      ["4:role"],
    ],
    [
      "schema.ts non-dep role property",
      "packages/entity-runtime/src/schema.ts",
      `export const meta = { role: true };`,
      ["1:role"],
    ],
    [
      "relation-inputs.ts domain literal note",
      "packages/entity-runtime/src/relation-inputs.ts",
      `export function relationInputs(closed: (v: unknown) => unknown, text: unknown, t: string) {
  const link = closed({ note: text });
  if (t === "note") return null;
  return { link };
}`,
      ["3:note"],
    ],
    [
      "relations.ts domain literal note",
      "packages/entity-runtime/src/relations.ts",
      `function relTarget(fields: Record<string, unknown>) {
  return fields["note"];
}
export const isNote = (t: string) => t === "note";
export { relTarget };`,
      ["4:note"],
    ],
    [
      "relations.ts non-fields note access",
      "packages/entity-runtime/src/relations.ts",
      `function relTarget(other: Record<string, unknown>) {
  return other["note"];
}
export { relTarget };`,
      ["2:note"],
    ],
  ];

function checkGenericRuntimeKeyScopes(root: string): void {
  write(
    root,
    "plugins/entity/note/src/schema.ts",
    `export const schema = { prefix: "note", catalogId: "doc.note", kind: "doc.note", relations: { out: [], in: [] } } as const;`,
  );
  write(
    root,
    "plugins/entity/role/src/schema.ts",
    `export const schema = { prefix: "role", catalogId: "org.role", kind: "org.role", relations: { out: [], in: [] } } as const;`,
  );
  for (const [file, code] of Object.entries(SCOPED_VALID)) write(root, file, code);
  assert.deepEqual(checkEntityRuntimeBoundary(root), [], "legitimate generic runtime keys must pass");
  for (const [name, file, code, expected] of SCOPED_NEGATIVE) {
    write(root, file, code);
    const actual = checkEntityRuntimeBoundary(root).map((v) => `${String(v.line)}:${v.message.replace(PREFIX, "")}`);
    assert.deepEqual(actual, expected, `[${name}] unexpected violations`);
    write(root, file, SCOPED_VALID[file] ?? "");
  }
}

export function runEntityRuntimeBoundaryFixtures(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-entity-runtime-boundary-"));
  try {
    seedWidget(root);
    seedFourPluginLayout(root);
    seedAdrLayout(root);
    checkPositive(root);
    checkNegativeCases(root);
    checkGenericRuntimeKeyScopes(root);
    console.log(
      `Entity runtime boundary fixtures passed (${String(NEGATIVE_CASES.length)} negative cases + scoped key checks)`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
