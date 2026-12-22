import assert from "node:assert/strict";
import ts from "typescript";
import { resolveComponentIds } from "../gates/ui-component-ids.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";

export type FileMap = Record<string, string>;
export type ExpectHit = {
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
  readonly match?: string;
};
export type FixturePair = {
  readonly name: string;
  readonly neg: FileMap;
  readonly pos: FileMap;
  readonly expect: readonly ExpectHit[];
  readonly negDirs?: readonly string[];
  readonly posDirs?: readonly string[];
};

function runOnFiles(files: FileMap, emptyDirs: readonly string[] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-visual-"));
  try {
    for (const dir of emptyDirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
    }
    return runUiKitReuse(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function assertPairs(pairs: readonly FixturePair[]): number {
  for (const pair of pairs) {
    const negHits = runOnFiles(pair.neg, pair.negDirs);
    assert.equal(negHits.length, pair.expect.length, `${pair.name} (neg count): ${JSON.stringify(negHits)}`);
    for (const exp of pair.expect) {
      assert.ok(
        negHits.some(
          (h) =>
            h.rule === exp.rule &&
            h.file === exp.file &&
            (exp.line === undefined || h.line === exp.line) &&
            (exp.match === undefined || h.message.includes(exp.match)),
        ),
        `${pair.name}: missing ${JSON.stringify(exp)} in ${JSON.stringify(negHits)}`,
      );
    }
    const posHits = runOnFiles(pair.pos);
    assert.equal(posHits.length, 0, `${pair.name} (pos): ${JSON.stringify(posHits)}`);
  }
  return pairs.length;
}

const U = "ui-arch/unapproved-ui-plugin";
const REG = "ui-arch/ui-plugin-registry";
const H = "plugins/view/home/src/index.ts";
const L = "plugins/view/logs/src/index.ts";
const WEB = "plugins/interface/web/src/ui-assets.ts";
const IMP = 'import { uiPlugin, type UiToken } from "@madarch/contract-ui";\n';
const HOME_TOK = `${IMP}export const homeUi: UiToken = { name: "view.home", version: "1.0.0" };\n`;
const HOME_OK = `${HOME_TOK}export const createHome = () => uiPlugin(homeUi, { slot: "component", componentId: "view.home" });`;
const CARD_OK = {
  "plugins/ui/card/src/index.ts": `${IMP}const cardUi: UiToken = { name: "ui.card", version: "1.0.0" }; export const p = uiPlugin(cardUi, { slot: "component", componentId: "ui.card" });`,
  "plugins/view/home/src/browser.tsx": 'const Card = context.component("ui.card");',
};
const SER_HEAD = 'import type { UiContribution, UiModule } from "@madarch/contract-ui";\n';
const SER_POS = `${SER_HEAD}function serializeItem(mod: Extract<UiModule, { slot: "component" | "page" }>, url: string): UiContribution[] {
  const id = mod.slot === "component" ? mod.componentId : mod.pageId;
  const fw = mod.framework ? { framework: mod.framework } : {};
  return mod.slot === "component" ? [{ slot: "component", version: mod.version, url, componentId: id, ...fw }] : [];
}`;
const SER_NEG = `${SER_HEAD}function serializeItem(mod: Extract<UiModule, { slot: "component" | "page" }>, url: string): UiContribution[] {
  return mod.slot === "component" ? [{ slot: "component", version: mod.version, url, componentId: "view.extra" }] : [];
}`;
const LOGS_TOK = `${IMP}export const logsUi: UiToken = { name: "view.logs", version: "1.0.0" };\n`;
const LOGS_POS = `${LOGS_TOK}export const p = uiPlugin(logsUi, [
  { slot: "component", componentId: "view.logs" },
  { slot: "component", componentId: "view.events" },
]);`;
const LOGS_HELPER = `${LOGS_TOK}const pair = (id: string) => ({ slot: "component", componentId: \`view.\${id}\` });
export const p = uiPlugin(logsUi, [pair("logs"), pair("secret")]);`;
const LOGS_DUP = `${LOGS_TOK}export const p = uiPlugin(logsUi, [
  { slot: "component", componentId: "view.logs" },
  { slot: "component", componentId: "view.logs" },
]);`;
const LOGS_CONST_POS = `${LOGS_TOK}const P = "view";
export const p = uiPlugin(logsUi, [
  { slot: "component", componentId: \`\${P}.logs\` },
  { slot: "component", componentId: \`\${P}.events\` },
]);`;

const PAIRS: readonly FixturePair[] = [
  {
    name: "unapproved plugins/ui dir",
    neg: { "plugins/ui/custom-chip/package.json": "{}" },
    pos: CARD_OK,
    expect: [{ rule: U, file: "plugins/ui/custom-chip", line: 1 }],
  },
  {
    name: "unapproved empty plugins/ui dir",
    neg: {},
    negDirs: ["plugins/ui/empty-widget"],
    pos: {},
    expect: [{ rule: U, file: "plugins/ui/empty-widget", line: 1 }],
  },
  {
    name: "unapproved plugins/ui theme dir",
    neg: { "plugins/ui/theme-extra/src/index.ts": 'export const t = { slot: "theme" };' },
    pos: { "plugins/ui/theme-default/src/index.ts": 'export const t = { slot: "theme", themeId: "default" };' },
    expect: [{ rule: U, file: "plugins/ui/theme-extra", line: 1 }],
  },
  {
    name: "unapproved plugins/ui component checks dir and registration",
    neg: {
      "plugins/ui/new-chip/src/index.ts": `${IMP}const chipUi: UiToken = { name: "ui.new-chip", version: "1.0.0" }; export const p = uiPlugin(chipUi, { slot: "component", componentId: "ui.new-chip" });`,
      "plugins/view/home/src/browser.tsx": 'const Chip = context.component("ui.new-chip");',
    },
    pos: CARD_OK,
    expect: [
      { rule: U, file: "plugins/ui/new-chip", line: 1 },
      { rule: U, file: "plugins/ui/new-chip/src/index.ts", line: 2, match: "ui.new-chip" },
    ],
  },
  {
    name: "unapproved componentId in view via uiPlugin",
    neg: { [H]: `${HOME_TOK}export const p = uiPlugin(homeUi, { slot: "component", componentId: "view.extra" });` },
    pos: { [H]: HOME_OK },
    expect: [{ rule: U, file: H, line: 3, match: "view.extra" }],
  },
  {
    name: "computed slot key in uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const k = "slot"; export const p = uiPlugin(homeUi, { [k]: "component", componentId: "view.extra" });`,
    },
    pos: { [H]: HOME_OK },
    expect: [{ rule: U, file: H, line: 3, match: "view.extra" }],
  },
  {
    name: "dynamic computed key in uiPlugin",
    neg: {
      [H]: `${HOME_TOK}export const make = (k: string) => uiPlugin(homeUi, { [k]: "component", componentId: "view.home" });`,
    },
    pos: { [H]: HOME_OK },
    expect: [{ rule: U, file: H, line: 3, match: "unresolved slot" }],
  },
  {
    name: "spread registration in uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const b = { slot: "component" }; export const p = uiPlugin(homeUi, { ...b, componentId: "view.extra" });`,
    },
    pos: { [H]: HOME_OK },
    expect: [{ rule: U, file: H, line: 3, match: "view.extra" }],
  },
  {
    name: "unresolved spread in uiPlugin",
    neg: {
      [H]: `${HOME_TOK}export const make = (b: Record<string, unknown>) => uiPlugin(homeUi, { slot: "component", componentId: "view.home", ...b });`,
    },
    pos: { [H]: HOME_OK },
    expect: [{ rule: U, file: H, line: 3, match: "unresolved slot" }],
  },
  {
    name: "aliased uiPlugin unresolved call",
    neg: {
      [H]: 'import { uiPlugin as reg, type UiToken } from "@madarch/contract-ui";\nconst t: UiToken = { name: "view.home", version: "1.0.0" };\nexport const p = (m: unknown) => reg(t, m);',
    },
    pos: {
      [H]: 'import { uiPlugin as reg, type UiToken } from "@madarch/contract-ui";\nconst t: UiToken = { name: "view.home", version: "1.0.0" };\nexport const p = reg(t, { slot: "component", componentId: "view.home" });',
    },
    expect: [{ rule: U, file: H, line: 3, match: "not statically resolvable" }],
  },
  {
    name: "direct context.provide of UiToken vs non-UI token",
    neg: {
      [H]: `${HOME_TOK}export const p = { setup(context: { provide: (t: unknown, v: unknown) => void }) { context.provide(homeUi, { slot: "component", componentId: "view.extra" }); } };`,
    },
    pos: {
      [H]: "export const p = { setup(context: { provide: (t: unknown, v: unknown) => void }, tok: unknown, val: unknown) { context.provide(tok, val); } };",
    },
    expect: [{ rule: U, file: H, line: 3, match: "view.extra" }],
  },
  {
    name: "serializer inventing ID vs pure forwarder",
    neg: { [WEB]: SER_NEG },
    pos: { [WEB]: SER_POS },
    expect: [{ rule: U, file: WEB, line: 3, match: "view.extra" }],
  },
  {
    name: "logs helper call vs explicit registrations",
    neg: { [L]: LOGS_HELPER },
    pos: { [L]: LOGS_POS },
    expect: [
      { rule: U, file: L, line: 4, match: "not statically resolvable" },
      { rule: U, file: L, line: 3, match: "unresolved componentId" },
    ],
  },
  {
    name: "duplicate explicit logs id vs reused constant prefix",
    neg: { [L]: LOGS_DUP },
    pos: { [L]: LOGS_CONST_POS },
    expect: [{ rule: REG, file: L, line: 5, match: "duplicate provider for view.logs" }],
  },
  {
    name: "slot component inside apps vs rootComponentId",
    neg: {
      "apps/madarch/src/extra.ts": `${IMP}const t: UiToken = { name: "ui.card", version: "1.0.0" }; export const c = uiPlugin(t, { slot: "component", componentId: "ui.card" });`,
    },
    pos: {
      "plugins/ui/shell/src/index.ts": `${IMP}const s: UiToken = { name: "ui.shell", version: "1.0.0" }; export const p = uiPlugin(s, { slot: "component", componentId: "ui.shell" });`,
      "apps/madarch/src/web.ts": 'export const cfg = { rootComponentId: "ui.shell" };',
    },
    expect: [{ rule: U, file: "apps/madarch/src/extra.ts", line: 2, match: "ui.card" }],
  },
];

function checkRepeatedConstNoCycle(): void {
  const sf = ts.createSourceFile("x.ts", 'const P = "ui"; const id = `${P}.${P}`;', ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost({ noLib: true, noResolve: true });
  const prog = ts.createProgram(
    ["x.ts"],
    { noLib: true, noResolve: true },
    { ...host, getSourceFile: (f) => (f === "x.ts" ? sf : undefined) },
  );
  const second = sf.statements[1];
  const init =
    second && ts.isVariableStatement(second) ? second.declarationList.declarations[0]?.initializer : undefined;
  assert.deepEqual(resolveComponentIds(init, prog.getTypeChecker()), ["ui.ui"]);
}

export const runUiKitRegistryGuardFixtures = (): number => (checkRepeatedConstNoCycle(), assertPairs(PAIRS) + 1);
