import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSdkBoundary } from "../gates/sdk-boundary.ts";
import { EXTRA_PAIRS, type Pair } from "./sdk-boundary-extra.fixtures.ts";

const CONTRACT_UI = [
  "export interface UiHtmlProps { readonly id?: string; readonly className?: string; readonly role?: string; }",
  "export interface UiPageHeaderProps extends UiHtmlProps { readonly title: string; readonly variant?: string; }",
  "export interface UiBadgeProps extends UiHtmlProps { readonly variant?: string; }",
  "export interface UiComponentNode { readonly componentId: string; readonly instanceId: string; readonly props?: Readonly<Record<string, unknown>>; }",
  "export interface UiReactComponentProps<P = Readonly<Record<string, unknown>>> { readonly context: UiComponentContext; readonly props?: P; }",
  "export interface UiReactComponent<P = Readonly<Record<string, unknown>>> { (p: UiReactComponentProps<P>): unknown; }",
  "export interface UiComponentContext { readonly instanceId: string; readonly component: <P = Readonly<Record<string, unknown>>>(id: string) => (props: P) => unknown; }",
  "export interface UiSlots { readonly renderer: (format: string, source: string) => unknown; }",
  'export type UiContribution = { readonly slot: "renderer"; readonly version: string; readonly url: string; readonly formats?: readonly string[] } | { readonly slot: "component"; readonly componentId: string; readonly url: string };',
  "export function uiPlugin(_token: unknown, mod: unknown): unknown { return mod; }",
].join("\n");

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    moduleResolution: "Bundler",
    jsx: "react-jsx",
    paths: {
      "@madarch/contract-ui": ["./packages/contracts/ui/src/index.ts"],
      "@madarch/contract-other": ["./packages/contracts/other/src/index.ts"],
      "@madarch/plugin-api": ["./packages/plugin-api/src/index.ts"],
    },
  },
});

const uiPlug = (id: string, prop: string): Record<string, string> => ({
  [`plugins/ui/${id}/src/index.ts`]: `import { uiPlugin } from "@madarch/contract-ui";\nexport const p = uiPlugin("${id}", { slot: "component", componentId: "ui.${id}", entry: new URL("./browser.tsx", import.meta.url).pathname });`,
  [`plugins/ui/${id}/src/browser.tsx`]: `import type { ${prop}, UiReactComponentProps } from "@madarch/contract-ui";\nexport default function C(_p: UiReactComponentProps<${prop}>) { return null; }`,
});
const UI_PLUGINS: Readonly<Record<string, string>> = Object.assign(
  {},
  uiPlug("page-header", "UiPageHeaderProps"),
  uiPlug("badge", "UiBadgeProps"),
  uiPlug("card", "UiHtmlProps"),
);

function writeFile(dir: string, rel: string, body: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

function seed(dir: string): void {
  writeFile(dir, "tsconfig.json", TSCONFIG);
  const pkgs: ReadonlyArray<readonly [string, string]> = [
    ["packages/contracts/ui", "@madarch/contract-ui"],
    ["packages/contracts/other", "@madarch/contract-other"],
    ["packages/plugin-api", "@madarch/plugin-api"],
  ];
  for (const [p, n] of pkgs) writeFile(dir, `${p}/package.json`, JSON.stringify({ name: n }));
  writeFile(dir, "packages/contracts/ui/src/index.ts", CONTRACT_UI);
  writeFile(
    dir,
    "packages/contracts/other/src/index.ts",
    "export interface UiBadgeProps { readonly foreign?: string; }",
  );
  writeFile(dir, "packages/plugin-api/src/index.ts", "export interface PluginContext { readonly get: unknown; }");
  for (const [rel, body] of Object.entries(UI_PLUGINS)) writeFile(dir, rel, body);
}

function runOne(file: string, body: string, extra?: Readonly<Record<string, string>>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-sdk-boundary-"));
  try {
    seed(dir);
    for (const [rel, text] of Object.entries(extra ?? {})) writeFile(dir, rel, text);
    writeFile(dir, file, body);
    return runSdkBoundary(dir).map((v) => [v.rule, v.file, v.line] as const);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const [EXT, GEN, PRIV, CAST, CSS, DOM] = [
  "sdk/no-contract-extension",
  "sdk/no-component-generic-ext",
  "sdk/no-private-contract-prop",
  "sdk/no-unsafe-cast",
  "sdk/no-foreign-css-selector",
  "sdk/no-foreign-dom-query",
] as const;
const row = (
  name: string,
  file: string,
  pass: string,
  fail: string,
  expect: Pair["expect"],
  extra?: Pair["extra"],
): Pair => ({ name, file, pass, fail, expect, ...(extra ? { extra } : {}) });

const BASE_PAIRS: readonly Pair[] = [
  row(
    "sections-badgePosition-extension",
    "plugins/page/object-page/src/sections.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<UiPageHeaderProps>("ui.page-header"); return <PageHeader variant="entity" title="x" />; };',
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\ntype PageHeaderExt = UiPageHeaderProps & { readonly badgePosition?: "above" | "inline" };\nexport const H = ({ context }: { context: UiComponentContext }) => {\n  const PageHeader = context.component<PageHeaderExt>("ui.page-header");\n  return <PageHeader variant="entity" title="x" badgePosition="above" />;\n};',
    [
      [EXT, "plugins/page/object-page/src/sections.tsx", 2],
      [GEN, "plugins/page/object-page/src/sections.tsx", 4],
      [PRIV, "plugins/page/object-page/src/sections.tsx", 5],
    ],
  ),
  row(
    "interface-extends-and-omit-intersection",
    "plugins/page/demo/src/ext.ts",
    'import type { UiBadgeProps } from "@madarch/contract-ui";\nexport type B = UiBadgeProps;',
    'import type { UiPageHeaderProps } from "@madarch/contract-ui";\nexport interface Bad extends UiPageHeaderProps { readonly extra?: string; }\nexport type H = Omit<UiPageHeaderProps, "title"> & { readonly secret?: boolean };',
    [
      [EXT, "plugins/page/demo/src/ext.ts", 2],
      [EXT, "plugins/page/demo/src/ext.ts", 3],
    ],
  ),
  row(
    "module-augmentation",
    "plugins/page/demo/src/aug.ts",
    'import type { UiBadgeProps } from "@madarch/contract-ui";\nexport const ok = (b: UiBadgeProps) => b.variant;',
    'declare module "@madarch/contract-ui" { interface UiPageHeaderProps { x?: number } }',
    [[EXT, "plugins/page/demo/src/aug.ts", 1]],
  ),
  row(
    "component-generic-id-mismatch",
    "plugins/page/demo/src/mismatch.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const H = c.component<UiPageHeaderProps>("ui.page-header"); return <H title="ok" />; };',
    'import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => {\n  const H = c.component<UiBadgeProps>("ui.page-header");\n  return <H title="ok" badgePosition="above" />;\n};',
    [
      [GEN, "plugins/page/demo/src/mismatch.tsx", 3],
      [PRIV, "plugins/page/demo/src/mismatch.tsx", 4],
    ],
  ),
  row(
    "jsx-spread-contract-prop",
    "plugins/page/demo/src/spread.tsx",
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const H = c.component("ui.page-header"); const ok = { title: "Hi" }; return <H {...ok} />; };',
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext, dyn: Record<string, unknown>) => {\n  const H = c.component("ui.page-header");\n  const bad = { title: "Hi", extra: 1 };\n  return <><H {...bad} /><H {...dyn} /></>;\n};',
    [
      [PRIV, "plugins/page/demo/src/spread.tsx", 5],
      [PRIV, "plugins/page/demo/src/spread.tsx", 5],
    ],
  ),
  row(
    "non-sdk-component-method",
    "plugins/page/demo/src/plain.ts",
    'type Local = { readonly a: number };\nconst logger = { component: <T,>(id: string): T => ({ id } as T) };\nexport const x = logger.component<Local>("foo");',
    'import type { UiComponentContext } from "@madarch/contract-ui";\ntype Local = { readonly a: number };\nexport const x = (c: UiComponentContext) => c.component<Local>("ui.badge");',
    [[GEN, "plugins/page/demo/src/plain.ts", 3]],
  ),
  row(
    "homonymous-exports",
    "plugins/page/demo/src/homonym.tsx",
    'import type { UiBadgeProps } from "@madarch/contract-other";\nexport const f = (b: UiBadgeProps) => b.foreign;',
    'import type { UiBadgeProps } from "@madarch/contract-other";\nimport type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext, b: UiBadgeProps) => {\n  const B = c.component<UiBadgeProps>("ui.badge");\n  return [B, b.variant];\n};',
    [
      [GEN, "plugins/page/demo/src/homonym.tsx", 4],
      [PRIV, "plugins/page/demo/src/homonym.tsx", 5],
    ],
  ),
  row(
    "pick-omit-member-semantics",
    "plugins/page/demo/src/pick-omit.ts",
    'import type { UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (a: Pick<UiPageHeaderProps, "title">, b: Omit<UiPageHeaderProps, "title">) => [a.title, b.variant];',
    'import type { UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (a: Pick<UiPageHeaderProps, "title">, b: Omit<UiPageHeaderProps, "title">) => [\n  a.variant,\n  b.title,\n];',
    [
      [PRIV, "plugins/page/demo/src/pick-omit.ts", 3],
      [PRIV, "plugins/page/demo/src/pick-omit.ts", 4],
    ],
  ),
  row(
    "private-contract-member",
    "plugins/page/demo/src/priv.ts",
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (context: UiComponentContext) => context.instanceId;',
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (context: UiComponentContext) => context._internal;',
    [[PRIV, "plugins/page/demo/src/priv.ts", 2]],
  ),
  row(
    "unsafe-casts",
    "plugins/page/demo/src/cast.ts",
    "export const f = (raw: string): unknown => JSON.parse(raw) as unknown;",
    "export const a = (x: object) => x as unknown as { secret: string };\nexport const b = (x: object) => (x as any).secret;",
    [
      [CAST, "plugins/page/demo/src/cast.ts", 1],
      [CAST, "plugins/page/demo/src/cast.ts", 2],
    ],
  ),
  row(
    "collection-header-foreign-selectors",
    "plugins/page/collection/src/collection-header.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<UiPageHeaderProps>("ui.page-header"); return <PageHeader title="T" className="ui-collection-view" />; };',
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => {\n  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");\n  return <PageHeader title="T" className="[&_.page-headline]:gap-1 [&_.page-heading]:gap-1 [&_h1]:sr-only" />;\n};',
    [
      [CSS, "plugins/page/collection/src/collection-header.tsx", 4],
      [CSS, "plugins/page/collection/src/collection-header.tsx", 4],
      [CSS, "plugins/page/collection/src/collection-header.tsx", 4],
    ],
  ),
  row(
    "projection-board-text-meta-selector",
    "plugins/page/collection/src/projection-board.tsx",
    'export const CardBox = () => <div className="text-meta text-muted">ok</div>;',
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const B = ({ context }: { context: UiComponentContext }) => {\n  const Card = context.component("ui.card");\n  return <Card className="min-h-28 [&_.text-meta]:font-mono" />;\n};',
    [[CSS, "plugins/page/collection/src/projection-board.tsx", 4]],
  ),
  row(
    "record-navigation-shell-scroll-query",
    "plugins/page/collection/src/record-navigation.ts",
    "export const readScroll = (saved: number | null) => saved ?? 0;",
    'export const scroll = () => document.querySelector(".shell-scroll")?.scrollTop ?? 0;',
    [[DOM, "plugins/page/collection/src/record-navigation.ts", 1]],
  ),
];

const ALL_PAIRS: readonly Pair[] = [...BASE_PAIRS, ...EXTRA_PAIRS];

function checkSpecialCases(): number {
  const uiMixin =
    'import type { UiHtmlProps } from "@madarch/contract-ui";\nexport interface C extends UiHtmlProps { readonly label: string; }';
  assert.deepEqual(runOne("plugins/ui/custom/src/browser.tsx", uiMixin), []);
  const validSdkImport =
    'import type { PluginContext } from "@madarch/plugin-api";\nimport type { UiBadgeProps } from "@madarch/contract-ui";\nexport type Pair = [PluginContext, UiBadgeProps];';
  assert.deepEqual(runOne("plugins/page/demo/src/sdk-ok.ts", validSdkImport), []);
  const themeReal = {
    "plugins/ui/custom-theme/src/index.ts":
      'import { uiPlugin } from "@madarch/contract-ui";\nexport const t = uiPlugin("tok", { slot: "theme" });',
  };
  assert.deepEqual(runOne("plugins/ui/custom-theme/src/global.css", "button { color: red; }", themeReal), []);
  return 3;
}

export function runSdkBoundaryFixtures(): { readonly pairs: number; readonly special: number } {
  for (const pair of ALL_PAIRS) {
    assert.deepEqual(runOne(pair.file, pair.pass, pair.extra), [], `${pair.name} pass failed`);
    assert.deepEqual(runOne(pair.file, pair.fail, pair.extra), pair.expect, `${pair.name} fail mismatch`);
  }
  return { pairs: ALL_PAIRS.length, special: checkSpecialCases() };
}
