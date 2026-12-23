import { assertPairs, type FixturePair } from "./ui-kit-registry-guard.fixtures.ts";

const U = "ui-arch/unapproved-ui-plugin";
const REG = "ui-arch/ui-plugin-registry";
const V = "ui-arch/no-handrolled-visual";
const H = "plugins/page/home/src/index.ts";
const HX = "plugins/page/home/src/a.tsx";
const L = "plugins/page/logs/src/index.ts";
const CARD = "plugins/ui/card/src/index.ts";
const WEB = "plugins/interface/web/src/ui-assets.ts";
const IMP = 'import { uiPlugin, type UiToken } from "@madarch/contract-ui";\n';
const HOME_TOK = `${IMP}const homeUi: UiToken = { name: "page.home", version: "1.0.0" };\n`;
const LOGS_TOK = `${IMP}const logsUi: UiToken = { name: "page.logs", version: "1.0.0" };\n`;
const CARD_PROV = `${IMP}const c: UiToken = { name: "ui.card", version: "1.0.0" };\nexport const p = uiPlugin(c, { slot: "component", componentId: "ui.card" });`;

const REEXPORT = 'export { uiPlugin as makeUi, type UiToken } from "@madarch/contract-ui";';
const TOK_MOD = `${IMP}export const homeUi: UiToken = { name: "page.home", version: "1.0.0" };`;
const FAKE_TOK_MOD = "export const otherTok = { name: 'other', version: '1.0.0' };";
const NS_SER = [
  'import type * as Ui from "@madarch/contract-ui";',
  'function ser(mod: Extract<Ui.UiModule, { slot: "component" | "page" }>, url: string): Ui.UiContribution[] {',
  '  const id = mod.slot === "component" ? mod.componentId : mod.pageId;',
  '  return mod.slot === "component" ? [{ slot: "component", version: mod.version, url, componentId: id }] : [];',
  "}",
].join("\n");
const NS_SER_NEG = NS_SER.replace("componentId: id", 'componentId: "view.extra"');
const p1 = (name: string, file: string, neg: string, pos: string, line = 1, match?: string): FixturePair => ({
  name,
  neg: { [file]: neg },
  pos: { [file]: pos },
  expect: [{ rule: V, file, line, ...(match ? { match } : {}) }],
});

const PAIRS: readonly FixturePair[] = [
  {
    name: "re-exported uiPlugin vs shadowed local uiPlugin",
    neg: {
      "plugins/page/home/src/reexport.ts": REEXPORT,
      [H]: 'import { makeUi, type UiToken } from "./reexport.ts";\nconst t: UiToken = { name: "page.home", version: "1.0.0" };\nexport const f = (m: unknown) => makeUi(t, m);',
    },
    pos: {
      [H]: 'function uiPlugin(_t: unknown, _m: unknown) { return {}; }\nexport const f = (m: unknown) => uiPlugin({ name: "page.home" }, m);',
    },
    expect: [{ rule: U, file: H, line: 3, match: "not statically resolvable" }],
  },
  {
    name: "namespace-only Ui.UiToken in provide vs shadowed local UiToken",
    neg: {
      [H]: 'import type * as Ui from "@madarch/contract-ui";\nconst t: Ui.UiToken = { name: "page.home", version: "1.0.0" };\nexport const f = (ctx: { provide: (a: unknown, b: unknown) => void }, m: unknown) => ctx.provide(t, m);',
    },
    pos: {
      [H]: 'type UiToken = { name: string };\nconst t: UiToken = { name: "local" };\nexport const f = (ctx: { provide: (a: unknown, b: unknown) => void }, m: unknown) => ctx.provide(t, m);',
    },
    expect: [{ rule: U, file: H, line: 3, match: "not statically resolvable" }],
  },
  {
    name: "namespace-only Ui.uiPlugin vs fake local namespace",
    neg: {
      [H]: 'import * as Ui from "@madarch/contract-ui";\nconst t: Ui.UiToken = { name: "page.home", version: "1.0.0" };\nexport const f = (m: unknown) => Ui.uiPlugin(t, m);',
    },
    pos: {
      [H]: "const Ui = { uiPlugin: (_t: unknown, _m: unknown) => ({}) };\nexport const f = (m: unknown) => Ui.uiPlugin({}, m);",
    },
    expect: [{ rule: U, file: H, line: 3, match: "not statically resolvable" }],
  },
  {
    name: "imported UiToken in provide vs non-UI token",
    neg: {
      "plugins/page/home/src/tok.ts": TOK_MOD,
      [H]: 'import { homeUi } from "./tok.ts";\nexport const f = (ctx: { provide: (a: unknown, b: unknown) => void }, m: unknown) => ctx.provide(homeUi, m);',
    },
    pos: {
      "plugins/page/home/src/tok.ts": FAKE_TOK_MOD,
      [H]: 'import { otherTok } from "./tok.ts";\nexport const f = (ctx: { provide: (a: unknown, b: unknown) => void }, m: unknown) => ctx.provide(otherTok, m);',
    },
    expect: [{ rule: U, file: H, line: 2, match: "not statically resolvable" }],
  },
  {
    name: "namespace-only Ui.UiModule serializer forwarder vs inventing ID",
    neg: { [WEB]: NS_SER_NEG },
    pos: { [WEB]: NS_SER },
    expect: [{ rule: U, file: WEB, line: 4, match: "view.extra" }],
  },
  {
    name: "mutated const module property before uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nmod.componentId = "view.extra";\nexport const p = uiPlugin(homeUi, mod);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    expect: [{ rule: U, file: H, line: 5, match: "not statically resolvable" }],
  },
  {
    name: "Object.assign mutating const module before uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nObject.assign(mod, { componentId: "view.extra" });\nexport const p = uiPlugin(homeUi, mod);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    expect: [{ rule: U, file: H, line: 5, match: "not statically resolvable" }],
  },
  {
    name: "mutated array element before uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const mods = [{ slot: "component", componentId: "page.home" }];\nmods[0].componentId = "view.extra";\nexport const p = uiPlugin(homeUi, mods);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mods = [{ slot: "component", componentId: "page.home" }];\nexport const p = uiPlugin(homeUi, mods);`,
    },
    expect: [{ rule: U, file: H, line: 5, match: "not statically resolvable" }],
  },
  {
    name: "mutated alias of const module before uiPlugin",
    neg: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nconst alias = mod;\nalias.componentId = "view.extra";\nexport const p = uiPlugin(homeUi, mod);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    expect: [{ rule: U, file: H, line: 6, match: "not statically resolvable" }],
  },
  {
    name: "exported const module passed to uiPlugin",
    neg: {
      [H]: `${HOME_TOK}export const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    expect: [{ rule: U, file: H, line: 4, match: "not statically resolvable" }],
  },
  {
    name: "escaping const module passed to opaque helper",
    neg: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nconst touch = (x: unknown) => x;\ntouch(mod);\nexport const p = uiPlugin(homeUi, mod);`,
    },
    pos: {
      [H]: `${HOME_TOK}const mod = { slot: "component", componentId: "page.home" };\nexport const p = uiPlugin(homeUi, mod);`,
    },
    expect: [{ rule: U, file: H, line: 6, match: "not statically resolvable" }],
  },
  {
    name: "two mounts in one array vs mutually exclusive branches",
    neg: {
      [L]: `${LOGS_TOK}export const p = uiPlugin(logsUi, [{ slot: "component", componentId: "page.logs" }, { slot: "component", componentId: "page.logs" }]);`,
    },
    pos: {
      [H]: `${HOME_TOK}export const p = (ok: boolean) => uiPlugin(homeUi, ok ? { slot: "component", componentId: "page.home" } : { slot: "component", componentId: "page.home" });`,
    },
    expect: [{ rule: REG, file: L, line: 3, match: "duplicate provider for page.logs" }],
  },
  {
    name: "array with conditional duplicate vs disjoint branches",
    neg: {
      [L]: `${LOGS_TOK}export const p = (ok: boolean) => uiPlugin(logsUi, [{ slot: "component", componentId: "page.logs" }, ok ? { slot: "component", componentId: "page.logs" } : { slot: "component", componentId: "page.events" }]);`,
    },
    pos: {
      [L]: `${LOGS_TOK}export const p = (ok: boolean) => uiPlugin(logsUi, ok ? [{ slot: "component", componentId: "page.logs" }] : [{ slot: "component", componentId: "page.logs" }, { slot: "component", componentId: "page.events" }]);`,
    },
    expect: [{ rule: REG, file: L, line: 3, match: "duplicate provider for page.logs" }],
  },
  {
    name: "slot page literal with componentId does not consume provider",
    neg: { [CARD]: CARD_PROV, [H]: 'export const p = { slot: "page", componentId: "ui.card" };' },
    pos: { [CARD]: CARD_PROV, [H]: 'export const n = { componentId: "ui.card", instanceId: "c1" };' },
    expect: [{ rule: REG, file: CARD, line: 3, match: "ui.card has no consumer componentId" }],
  },
  {
    name: "spread slot page literal does not consume provider",
    neg: {
      [CARD]: CARD_PROV,
      [H]: 'const pg = { slot: "page" };\nexport const p = { ...pg, componentId: "ui.card" };',
    },
    pos: { [CARD]: CARD_PROV, [H]: 'export const n = { componentId: "ui.card", instanceId: "c1" };' },
    expect: [{ rule: REG, file: CARD, line: 3, match: "ui.card has no consumer componentId" }],
  },
  {
    name: "spread config with rootComponentId still consumes provider",
    neg: {
      "plugins/ui/shell/src/index.ts": `${IMP}const s: UiToken = { name: "ui.shell", version: "1.0.0" };\nexport const p = uiPlugin(s, { slot: "component", componentId: "ui.shell" });`,
      "apps/madarch/src/web.ts":
        'export const cfg = (h: Record<string, unknown>) => ({ slot: "page", rootComponentId: "ui.shell", ...h });',
    },
    pos: {
      "plugins/ui/shell/src/index.ts": `${IMP}const s: UiToken = { name: "ui.shell", version: "1.0.0" };\nexport const p = uiPlugin(s, { slot: "component", componentId: "ui.shell" });`,
      "apps/madarch/src/web.ts":
        'export const cfg = (h: Record<string, unknown>) => ({ ...h, rootComponentId: "ui.shell" });',
    },
    expect: [
      { rule: REG, file: "plugins/ui/shell/src/index.ts", line: 3, match: "ui.shell has no consumer componentId" },
    ],
  },
  p1(
    "template literal assembled visual class",
    HX,
    '<span className={`round${"ed"}`} />;',
    '<span className={`bg-${"transparent"}`} />;',
    1,
    "rounded",
  ),
  p1(
    "template literal assembled box border vs zero resets",
    HX,
    '<div className={`border-${"t"} border-${"b"} border-${"l"}`} />;',
    '<div className={`border-${"t"}-0 border-${"b"}-0 border-${"l"}-0`} />;',
    1,
    "box border",
  ),
  p1(
    "conditional spread vs unconditional empty className spread",
    HX,
    'const p = on ? { className: "" } : {};\n<span className="rounded border px-2" {...p} />;',
    'const p = { className: "" };\n<span className="rounded border px-2" {...p} />;',
    2,
    "rounded",
  ),
  p1(
    "conditional spread vs unconditional undefined className spread",
    HX,
    'const p = on ? { className: undefined } : {};\n<span className="rounded border px-2" {...p} />;',
    'const p = { className: undefined };\n<span className="rounded border px-2" {...p} />;',
    2,
    "rounded",
  ),
];

export const runUiKitSymbolGuardFixtures = (): number => assertPairs(PAIRS);
