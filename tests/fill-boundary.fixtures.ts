import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runFillBoundary } from "../gates/fill-boundary.ts";
import { violatesFillImport } from "../gates/fill-dependencies.ts";

const repo = "plugins/fill/repo/src";
const platform = "plugins/platform/fill/src";
const entity = "plugins/entity/repository/src";
const graph = "packages/contracts/graph/src/index.ts";
const runtime = "packages/entity-runtime/src/index.ts";
const hashing = `
import { createHash } from "../../../../types/@types/node/crypto.ts";
function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}`;
const idBody =
  "(prefix: string, key: readonly unknown[]): string { return `${prefix}-${sha256Hex(JSON.stringify(key))}`; }";

const negative = {
  // ID shape, produces lists and graph-token access from 86b6d7c26, plus alias variants.
  [`${repo}/ids.ts`]: [
    `${hashing}
    export function entityId${idBody}
    export function makeKeyId${idBody}`,
    [
      [6, "owning entity plugin"],
      [6, "owning entity plugin"],
      [7, "owning entity plugin"],
    ],
  ],
  [`${repo}/index.ts`]: [
    'const names: readonly string[] = ["file"]; export const producer = { produces: Object.freeze(["repository", ...names, "code.unknown"]) };',
    [
      [1, "repository"],
      [1, "file"],
      [1, "code.unknown"],
      [1, "public entity metadata"],
    ],
  ],
  "plugins/fill/markdown/src/index.ts": [
    'export const producer = { produces: ["document", "adr"] };',
    [
      [1, "document"],
      [1, "adr"],
      [1, "public entity metadata"],
    ],
  ],
  "plugins/fill/db-schema/src/index.ts": [
    'export const producer = { produces: ["database", "table"] };',
    [
      [1, "database"],
      [1, "table"],
      [1, "public entity metadata"],
    ],
  ],
  [`${repo}/builder.ts`]: [
    'const key = "kind", node = "node"; export const fact = { [key]: { node }.node, value: {} };',
    [[1, "raw graph fact"]],
  ],
  [`${platform}/index.ts`]: [
    `import { graph as service } from "../../../../${graph}";
    const { name: capability } = service;
    const needs = [capability];
    export const manifest = { requires: [service.name], optional: needs };
    declare const ctx: { get(token: typeof service): typeof backend };
    declare const backend: { write: typeof import("../../../../${graph}").write };
    const read = ctx.get;
    const token = service;
    const { write: apply } = read(token);
    apply();`,
    [
      [4, "manifest cannot request graph"],
      [4, "manifest cannot request graph"],
      [9, "direct graph method"],
      [9, "graph access"],
    ],
  ],
  [`${repo}/unknown.ts`]: [
    "declare const kinds: string[]; const runner = { run() {} }; export const producer = { produces: kinds, ...runner };",
    [[1, "public entity metadata"]],
  ],
  [`${repo}/copied.ts`]: ['export const producer = { produces: ["code.file"] };', [[1, "public entity metadata"]]],
  [`${repo}/relations.ts`]: [
    'export const record = { relationType: "code.file-repository" };',
    [
      [1, "relationType must use public entity metadata: code.file-repository"],
      [1, "relation must use public entity metadata: code.file-repository"],
    ],
  ],
  [`${repo}/non-namespaced-rel.ts`]: [
    'const rel = "contains"; export const record = { relationType: rel };',
    [[1, "relationType must use public entity metadata: contains"]],
  ],
  [`${repo}/cast-rel.ts`]: [
    'export const record = { relationType: "contains" as string };',
    [[1, "relationType must use public entity metadata: contains"]],
  ],
  [`${repo}/add-rel-call.ts`]: [
    'declare function addRelation(ctx: unknown, rel: string, from: string): void; addRelation({}, "contains", "a");',
    [[1, "relationType must use public entity metadata: contains"]],
  ],
  [`${repo}/entity-fields-hardcode.ts`]: [
    'export const item = { intent: "entity", fields: { tags: ["adr"], status: "proposed", name: "ok" } };',
    [
      [1, "entity fields.tags must not hardcode values: adr"],
      [1, "entity fields.status must not hardcode values: proposed"],
      [1, "entity fields.name must use public entity field metadata"],
    ],
  ],
  "plugins/fill/db-schema/src/db-name-hardcode.ts": [
    'export const item = { intent: "entity", fields: { name: "mydb" } };',
    [[1, "entity fields.name must use public entity field metadata"]],
  ],
  [`${repo}/entity-fields-alias-spread.ts`]: [
    `const extra = { status: "proposed", context: "ctx" };
const fields = { ...extra, schema: "public", constraint: ["pk"] };
export const item = { intent: "entity", fields };`,
    [
      [1, "entity fields.status must not hardcode values: proposed"],
      [1, "entity fields.context must use public entity field metadata"],
      [2, "entity fields.schema must use public entity field metadata"],
      [2, "entity fields.constraint must use public entity field metadata"],
    ],
  ],
  "plugins/fill/markdown/src/local-adr-rules.ts": [
    `export function localRules() {
  return {
    pathPattern: /adrs?\\//i,
    statusAliases: { accepted: "accepted" },
    sectionPatterns: { context: /^context/i },
  };
}`,
    [
      [3, "domain rule pathPattern must use public entity metadata"],
      [4, "domain rule statusAliases must use public entity metadata"],
      [5, "domain rule sectionPatterns must use public entity metadata"],
    ],
  ],
  "plugins/platform/operations/src/rel-hardcode.ts": [
    'export const record = { relationType: "contains" };',
    [[1, "relationType must use public entity metadata: contains"]],
  ],
  "plugins/preset/demo/src/rel-hardcode.ts": [
    'export const record = { relationType: "contains" };',
    [[1, "relationType must use public entity metadata: contains"]],
  ],
  "plugins/preset/demo/src/index.ts": ["function entityId(key: string) { return key; }", [[1, "owning entity plugin"]]],
  [`${repo}/computed.ts`]: [
    `let text = "graph" + "";
const raw = { name: text };
const { name: cap = "operations" } = raw;
export const plugin = { manifest: { requires: [cap] } };
let kind = "no" + "de";
export const fact = { kind };`,
    [
      [4, "manifest cannot request graph"],
      [6, "raw graph fact"],
    ],
  ],
  [`${repo}/bun.ts`]: ["export const id = (key: string) => `prefix-${Bun.hash(key)}`;", [[1, "owning entity plugin"]]],
  [`${repo}/id-forms.ts`]: [
    `${hashing}
export const join = (p: string, k: string) => [p, sha256Hex(k)].join("-");
export const concat = (p: string, k: string) => p.concat("-", sha256Hex(k));
export const node = (k: string) => ["node", k].join(":");
export const bunHasher = (k: string) => \`key-\${new Bun.CryptoHasher("sha256").update(k).digest("hex")}\`;
export function mutable(k: string) { let h = sha256Hex(k); return \`key-\${h}\`; }`,
    [6, 7, 8, 9, 10].map((line): [number, string] => [line, "owning entity plugin"]),
  ],
  "apps/madarch/src/ids.ts": ["export const build = (key: string) => `edge:${key}`;", [[1, "owning entity plugin"]]],
  "packages/operation-scope/src/entity-whitelist.ts": [
    "export const TYPES = /^(adr|diagram|rule|document|statement|requirement|use-case|milestone|open-question|component|glossary-term|person|task)$/;",
    [[1, "entity type regex must use public entity metadata: adr"]],
  ],
} satisfies Record<string, [string, [number, string][]]>;

const positive = {
  "plugins/entity/adr/src/spec.ts": 'export const adr = Object.freeze({ kind: "doc.adr" });',
  "plugins/entity/adr/src/index.ts": 'export { adr } from "./spec.ts";',
  "plugins/entity/file/src/schema.ts":
    'export const schema = { kind: "code.file", keyRelation: { relationType: "code.file-repository" } } as const;',
  "apps/madarch/src/local-bun.ts": 'const Bun = (n: string) => n; export const label = `text-${Bun("ordinary")}`;',
  "plugins/fill/repo/src/di.ts": `interface Kinds { readonly repository: string }
    interface Relations { readonly contains: string }
    export function makePlugin(options: { readonly kinds: Kinds; readonly relations: Relations }) {
      const kinds = Object.freeze({ ...options.kinds });
      const relations = Object.freeze({ ...options.relations });
      const record = { relationType: relations.contains, fields: { name: "ok" } };
      return { manifest: { id: "fill.di" }, run() {}, produces: Object.freeze([kinds.repository]), record };
    }`,
  "apps/madarch/src/di.ts": `import { repository } from "../../../plugins/entity/repository/src/index.ts";
    import { makePlugin } from "../../../plugins/fill/repo/src/di.ts";
    export const plugin = makePlugin({ kinds: { repository: repository.kind }, relations: { contains: "contains" } });`,

  "apps/madarch/src/seed.ts":
    'export const seed = (value: { id: string }) => ({ id: `node:${value.id}`, fact: { kind: "node", value } });',
  "types/@types/node/crypto.ts":
    "export declare function createHash(algorithm: string): { update(data: string): { digest(format: string): string } };",
  [`${entity}/schema.ts`]: 'export const schema = { kind: "code.repository" } as const;',
  [`${entity}/index.ts`]: 'export { schema as repository } from "./schema.ts";',
  [graph]: 'export const graph: { name: string } = { name: "graph" }; export function write(): void {}',
  [runtime]: "export const entityId = (key: string) => `node:${key}`;",
  [`${entity}/identity.ts`]: "export const entityId = (key: string) => `node:${key}`;",
  "packages/operation-scope/src/generic.ts": "export const operationName = /^([a-z][a-z0-9-]*)\\.(.+)$/;",
  [`${repo}/positive.ts`]: `import { repository } from "../../../entity/repository/src/index.ts";
    import { adr } from "../../../entity/adr/src/index.ts";
    export const producer = { produces: [repository.kind, adr.kind] };
    ${hashing}
    const digest = sha256Hex("content");
    export const ref = \`sha256:\${digest}\`;
    export const detail = \`File input (\${digest})\`;`,
  [`${platform}/positive.ts`]: `const operations = { name: "operations" };
    declare const ctx: { get(token: typeof operations): { invoke(): void } };
    export const plugin = { manifest: { requires: [operations.name] }, setup: () => ctx.get(operations).invoke() };`,
  [`${repo}/positive-fields.ts`]: `export const plain = { name: "ordinary", context: "ok", status: "ready" };
    export function build(fields: { readonly name: string; readonly context: string; readonly schema: string }) {
      return { intent: "entity", fields: { [fields.name]: "ok", [fields.context]: "x", [fields.schema]: "y" } };
    }`,
};

function writeFixture(root: string, file: string, source: string): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, source);
}

function assertDiagnostics(
  file: string,
  expected: [number, string][],
  result: ReturnType<typeof runFillBoundary>,
): void {
  const actual = result.filter((item) => item.file === file && item.rule === "G2/no-foreign-entity-hardcode");
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  for (const [index, item] of actual.entries()) {
    const diagnostic = expected[index];
    assert.ok(diagnostic);
    assert.equal(item.line, diagnostic[0], JSON.stringify(actual));
    assert.ok(item.message.includes(diagnostic[1]), JSON.stringify(actual));
  }
}

export function runFillBoundaryFixtures(): number {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fill-boundary-"));
  try {
    for (const [file, source] of Object.entries(positive)) writeFixture(root, file, source);
    for (const [file, [source]] of Object.entries(negative)) writeFixture(root, file, source);
    const result = runFillBoundary(root, [...Object.keys(positive), ...Object.keys(negative)]);
    for (const [file, [, expected]] of Object.entries(negative)) {
      assertDiagnostics(file, expected, result);
    }
    assert.deepEqual(
      result.filter((item) => Object.hasOwn(positive, item.file)),
      [],
    );
    assert.deepEqual(
      result.filter((item) => item.rule === "G2/fill-dependency"),
      [1, 6].map((line) => ({
        rule: "G2/fill-dependency",
        file: `${platform}/index.ts`,
        line,
        message: `../../../../${graph}`,
      })),
    );
    assert.ok(violatesFillImport("apps/madarch/src/main.ts", "@madarch/plugin-file/src/schema", null));
    assert.ok(violatesFillImport(`${repo}/index.ts`, "@madarch/entity-runtime", null));
    assert.ok(violatesFillImport(`${platform}/index.ts`, "../../../../packages/contracts/graph/src/index.ts", graph));
    assert.ok(violatesFillImport("apps/madarch/src/main.ts", "alias", `${entity}/schema.ts`));
    assert.ok(violatesFillImport("plugins/preset/test/src/index.ts", "alias", `${entity}/schema.ts`));
    assert.ok(!violatesFillImport("apps/madarch/src/main.ts", "@madarch/plugin-repository", `${entity}/index.ts`));
    assert.ok(!violatesFillImport(`${entity}/index.ts`, "@madarch/contract-graph", graph));
    return Object.keys(negative).length;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
