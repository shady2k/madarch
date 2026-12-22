import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkG5Integrity } from "../gates/g5.ts";
import { runUiOwnership } from "../gates/ui-ownership.ts";
import { enumerationNegatives, enumerationPositives } from "./ui-ownership-enumeration.cases.ts";
const provider =
  'export const schema = {prefix:"glossary-term", kind:"knowledge.term", fields:{term:{},status:{},componentKind:{}, text:{}, type:{}, actors:{}, participants:{}, steps:{}, body:{}, kind:{}, order:{}, path:{}, description:{}, content:{}, title:{}, summary:{}, code:{}, options:{}, format:{}, name:{}, class:{}, role:{}}, relations:{out:["custom.matches","partOf"]}} as const; export const second = {prefix:"milestone", kind:"work.milestone", statuses:["done","blocked"]} as const; export const third = {prefix:"nebulon"} as const; export const task = {prefix:"task"} as const; export const diagram = {prefix:"diagram"} as const; export const component = {prefix:"component"} as const; export const operations = [{name:"nebulon.curate"}];';
const structuralRecord =
  "declare const raw: Record<string, unknown>; const input: {title?: unknown; path?: unknown; type?: unknown; name?: unknown} = raw; input.title; input.path; input.type; input.name;";
const invoke = "declare function invoke(name: string): void; ";
const row = "declare const row: Record<string, unknown>; ";
const query = "declare const query: string; declare const text: string; ";
const extension = 'import type { UiObjectExtension as Extension } from "@madarch/contract-ui"; ';
const negatives = [
  ["ui/a/fake-tab.ts", 'declare const entity: string; entity === "diagram";', "entity", "diagram"],
  ["ui/a/fake-badge.ts", 'type Local = "code"; new Set<Local>(["code"]);', "field", "code"],
  ["ui/a/tagged.ts", "declare const e: {entityType?: string; summary?: string}; e.summary;", "field", "summary"],
  ...enumerationNegatives,
  [
    "view/object-page/map.ts",
    extension + "type Local = Extension; const store = new Map<string, Local>();",
    "tracker-registry",
    "Use @madarch/contract-ui slots",
  ],
  [
    "view/tracker/record.ts",
    extension + "const store: Record<string, Extension> = {};",
    "tracker-registry",
    "Use @madarch/contract-ui slots",
  ],
  [
    "view/catalog/object.ts",
    'const labels = {milestone:"Planning"}; declare const entry: {prefix: keyof typeof labels}; labels[entry.prefix];',
    "dictionary",
    "milestone",
  ],
  [
    "view/catalog/alias.ts",
    'const pairs = [["milestone", "Planning"]] as const; const labels = new Map(pairs);',
    "dictionary",
    "milestone",
  ],
  ["view/object/result.ts", row + "const result = row; result.term;", "field", "term"],
  ["view/object/relation.ts", 'declare const relationType: string; relationType === "partOf";', "relation", "partOf"],
  [
    "view/object/where.ts",
    'const filter = {status:"done"}; const where = filter; const query = {where};',
    "field",
    "status",
  ],
  [
    "interface/cli/src/graph.ts",
    "function formatGraph(row: Record<string, unknown>){ row.status; row.text; row.term; }",
    "field",
    "term",
  ],
  ["entity/thing/dep.ts", 'import "@madarch/plugin-tracker";', "tracker-dependency", "@madarch/plugin-tracker"],
  ["view/object-page/dep.ts", 'export * from "../tracker/index.ts";', "tracker-dependency", "../tracker/index.ts"],
  [
    "entity/manifest/package.json",
    '{"dependencies":{"@madarch/plugin-tracker":"workspace:*"}}',
    "tracker-dependency",
    "@madarch/plugin-tracker",
  ],
  ["view/tracker/dep.ts", 'import "@madarch/plugin-object-page";', "tracker-dependency", "@madarch/plugin-object-page"],
  ["view/catalog/meta.ts", "const ENTITY_META = {}; const FIELD_LABELS = {};", "dictionary", "ENTITY_META"],
  ["view/catalog/labels.ts", 'const lookup = new Map([["milestone", "Planning"]]);', "dictionary", "milestone"],
  ["ui/a/en.json", '{"x":{"field-componentKind":"Kind"}}', "locale", "field-componentKind"],
  ["ui/a/ru.json", '{"nested":{"rel-code.calls":"Calls"}}', "locale", "rel-code.calls"],
  ["view/object/page.tsx", 'declare const p: { prefix: string }; p.prefix === "milestone";', "entity", "milestone"],
  ["view/object/summary.ts", invoke + 'const op = "task." + "list"; invoke(op);', "operation", "task.list"],
  ["view/automations/page.tsx", '<X operation="automation.rule.list" />;', "operation", "automation.rule.list"],
  ["ui/search/search.ts", 'item.entityType === "glossary-term";', "entity", "glossary-term"],
  ["ui/search/op.ts", "/glossary/i.test(opName);", "entity-pattern", "/glossary/i"],
  ["ui/a/item.ts", "declare const item: Record<string, unknown>; item.term;", "field", "term"],
  ["ui/a/row.ts", row + 'row["term"];', "field", "term"],
  ["ui/a/bind.ts", row + "const { term: alias } = row;", "field", "term"],
  ["view/s/file.tsx", invoke + 'invoke("repository.list");', "operation", "repository.list"],
  ["view/h/data.ts", invoke + 'invoke("milestone.list");', "operation", "milestone.list"],
  [
    "ui/theme/theme.css",
    '@media screen { :is([data-route="collection/mile\\73 tone.list"]) { color: red; } }',
    "selector",
    "collection/milestone.list",
  ],
  [
    "view/object/edges.ts",
    '["work.*", "code.contains", "custom.matches"].includes(relationType);',
    "relation",
    "work.*",
  ],
  ["view/object/filter.ts", 'const query = { where: { status: "done" } };', "field", "status"],
  ["interface/web/query.ts", 'invoke("unregistered.list"); invoke("nebulon.curate");', "operation", "nebulon.curate"],
] as const;
const platformTokenCases = [
  [
    "interface/web/src/platform-assets.ts",
    'const RESERVED = new Set(["class"]); function collectObjectKeys(key: string) { return !RESERVED.has(key); }',
    "class",
  ],
  ["interface/webhooks/src/inbound-rules.ts", 'export const FORBIDDEN_KEYS = new Set(["role"]);', "role"],
] as const;
const positives = [
  ...platformTokenCases,
  [
    "interface/webhooks/src/inbound-validate.ts",
    'import { FORBIDDEN_KEYS } from "./inbound-rules.ts"; declare const key: string; FORBIDDEN_KEYS.has(key.toLowerCase());',
  ],
  ["ui/a/wire.ts", structuralRecord],
  [
    "view/logs/src/event.ts",
    "declare const e: {entityType?: string; entityId?: string; topic: string; payload?: unknown; summary?: string}; e.summary;",
  ],
  ["ui/a/badges.ts", 'import type { UiBadgeVariant } from "@madarch/contract-ui"; new Set<UiBadgeVariant>(["code"]);'],
  [
    "ui/a/tabs.tsx",
    'import type { UiTabsProps } from "@madarch/contract-ui"; declare const Tabs: (props: UiTabsProps) => unknown; declare function state(): readonly [string, (value: string) => void]; const [tab, select] = state(); <Tabs activeId={tab} onSelect={select} items={[{id:"diagram"}]} />; tab === "diagram";',
  ],
  ...enumerationPositives,
  ["view/catalog/src/model.ts", "function kindLabel(row: Record<string, unknown>){ return row.type; }"],
  [
    "view/tracker/src/index.ts",
    'import type { UiModule } from "@madarch/contract-ui"; export const slot: UiModule = {slot:"object-extension", version:"1", extensionId:"fixture:example", extension:{kind:"tab", entityKind:"sample", label:"Details", requiresAll:[], node:{componentId:"demo", instanceId:"demo"}}};',
  ],
  [
    "interface/web/slots.ts",
    'import type { UiModule } from "@madarch/contract-ui"; route.prefix === prefix; declare const item: UiModule; item.slot === "component"; const {slot} = item; slot === "component";',
  ],
  [
    "view/object/dynamic.ts",
    'declare const relationType: string; declare const projection: {id:string}; relationType === projection.id; const label = "partOf";',
  ],
  ["view/object/main.ts", invoke + "invoke(descriptor.name); nav.anyOperation.includes(descriptor.name);"],
  [
    "view/object/runtime.ts",
    row + "declare const projection: {field:string}; row[projection.field]; new Error().name;",
  ],
  ["ui/search/main.ts", query + "new RegExp(query).test(text);"],
  ["ui/theme/neutral.css", '/* [data-route="collection/milestone.list"] */ .heading[data-size="l"] {}'],
  ["ui/table/locales/main.json", '{"filter-placeholder":"Search for a file","form-submit":"Save"}'],
  ["entity/provider/locales/en.json", '{"field-term":"Term","rel-custom.matches":"Matches"}'],
] as const;
function write(root: string, file: string, contents: string): void {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}
export async function runUiOwnershipFixtures(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-ownership-"));
  try {
    write(
      root,
      "tsconfig.json",
      '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","paths":{"@madarch/contract-ui":["./packages/contracts/ui/src/index.ts"]}}}',
    );
    write(
      root,
      "packages/contracts/ui/src/index.ts",
      'export interface UiObjectExtension {kind:"tab"|"block"|"action"; entityKind:string; label:string; requiresAll:readonly string[]; node:{componentId:string;instanceId:string}}; export type UiBadgeVariant = "code" | "neutral"; export interface UiTabsProps {items: readonly {id:string}[]; activeId:string; onSelect:(value:string)=>void}; export interface UiComponentContext {props?: Readonly<Record<string, unknown>>; data?: unknown}; export function record(value: unknown): Readonly<Record<string, unknown>> | undefined { return undefined; }; export type UiModule = {slot:"component"} | {slot:"object-extension"; version:string; extensionId:string; extension:UiObjectExtension};',
    );
    write(root, "plugins/entity/provider/src/schema.ts", provider);
    write(
      root,
      "plugins/entity/broad/src/schema.ts",
      'declare const fields: Record<string, unknown>; export const schema = {prefix:"broad", fields};',
    );
    write(root, "plugins/entity/empty/src/schema.ts", 'export const schema = {prefix:"empty", fields:{}};');
    for (const [file, contents] of [...negatives, ...positives])
      write(root, "plugins/" + file, /\.tsx?$/.test(file) ? contents + "\nexport {};" : contents);
    const violations = await runUiOwnership(root);
    assertFindings(violations);
    await checkPlatformTokenBoundaries(root);
    checkProtection(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
async function checkPlatformTokenBoundaries(root: string): Promise<void> {
  for (const [file, source, token] of platformTokenCases)
    write(root, "plugins/" + file, source + `\nconst adjacent = new Set(["${token}"]);\n${row} row.${token};\n`);
  const findings = await runUiOwnership(root);
  for (const [file, , token] of platformTokenCases) {
    const hits = findings.filter((v) => v.file === "plugins/" + file);
    assert.deepEqual(
      hits.map(({ line, rule, message }) => [line, rule, message]),
      [
        [2, "ui-ownership/field", token],
        [3, "ui-ownership/field", token],
      ],
    );
  }
}
function assertFindings(violations: Awaited<ReturnType<typeof runUiOwnership>>): void {
  for (const [file, , rule, token] of negatives) {
    const hits = violations.filter((v) => v.file === "plugins/" + file);
    assert.ok(
      hits.some((v) => v.rule === "ui-ownership/" + rule && v.message === token),
      JSON.stringify({ file, rule, token, hits }),
    );
  }
  for (const [file] of positives)
    assert.deepEqual(
      violations.filter((v) => v.file === "plugins/" + file),
      [],
    );
  assert.ok(
    violations.some(
      (v) =>
        v.file === "plugins/view/catalog/meta.ts" &&
        v.rule === "ui-ownership/dictionary" &&
        v.message === "FIELD_LABELS",
    ),
  );
  assert.deepEqual(
    violations.filter((v) => v.rule === "ui-ownership/provider").map((v) => v.file),
    ["plugins/entity/broad/src/schema.ts"],
  );
  assert.ok(violations.some((v) => v.message === "unregistered.list"));
  assert.ok(!violations.some((v) => v.file.endsWith("/graph.ts") && v.message !== "term"));
  assert.ok(violations.some((v) => v.message === "code.contains"));
  assert.ok(violations.some((v) => v.message === "custom.matches"));
}
function checkProtection(root: string): void {
  const base = path.join(root, "base");
  const head = path.join(root, "head");
  const protectedFiles = ["gates/run.ts", "gates/ui-ownership.ts", "tests/ui-ownership.fixtures.ts"];
  for (const dir of [base, head]) {
    write(dir, "gates/g5.ts", "");
    write(dir, "gates/limits.json", "{}");
    for (const file of protectedFiles) write(dir, file, "");
  }
  write(head, "plugins/ui/random/src/index.ts", 'export const label = "Details";');
  assert.deepEqual(checkG5Integrity(base, head), []);
  for (const file of protectedFiles) {
    fs.rmSync(path.join(head, file));
    assert.ok(checkG5Integrity(base, head).some((v) => v.file === file));
  }
}
