import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSdkBoundary } from "../gates/sdk-boundary.ts";

interface Pair {
  readonly name: string;
  readonly rule: string;
  readonly file: string;
  readonly pass: string;
  readonly fail: string;
}

const CONTRACT_UI_INDEX = [
  "export interface UiHtmlProps { readonly id?: string; readonly className?: string; readonly role?: string; }",
  "export interface UiPageHeaderProps extends UiHtmlProps { readonly title: string; readonly variant?: string; }",
  "export interface UiBadgeProps extends UiHtmlProps { readonly variant?: string; }",
  "export interface UiSheetProps extends UiHtmlProps { readonly open?: boolean; readonly title?: string; }",
  "export interface UiComponentContext {",
  "  readonly instanceId: string;",
  "  readonly component: <P = Readonly<Record<string, unknown>>>(id: string) => (props: P) => unknown;",
  "}",
].join("\n");

function writeFile(dir: string, rel: string, body: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

function seedContracts(dir: string): void {
  writeFile(dir, "packages/contracts/ui/package.json", JSON.stringify({ name: "@madarch/contract-ui" }));
  writeFile(dir, "packages/contracts/ui/src/index.ts", CONTRACT_UI_INDEX);
  writeFile(dir, "packages/plugin-api/package.json", JSON.stringify({ name: "@madarch/plugin-api" }));
  writeFile(dir, "packages/plugin-api/src/index.ts", "export interface PluginContext { readonly get: unknown; }");
}

function runOne(file: string, body: string, extra?: Readonly<Record<string, string>>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-sdk-boundary-"));
  try {
    seedContracts(dir);
    for (const [rel, text] of Object.entries(extra ?? {})) writeFile(dir, rel, text);
    writeFile(dir, file, body);
    return runSdkBoundary(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PAIRS: readonly Pair[] = [
  {
    name: "sections-badgePosition-extension",
    rule: "sdk/no-contract-extension",
    file: "plugins/view/object-page/src/sections.tsx",
    pass: 'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<UiPageHeaderProps>("ui.page-header"); return <PageHeader variant="entity" title="x" />; };',
    fail: 'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\ntype PageHeaderExt = UiPageHeaderProps & { readonly badgePosition?: "above" | "inline" };\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<PageHeaderExt>("ui.page-header"); return <PageHeader variant="entity" title="x" badgePosition="above" />; };',
  },
  {
    name: "interface-extends-contract-props",
    rule: "sdk/no-contract-extension",
    file: "plugins/view/demo/src/browser.tsx",
    pass: 'import type { UiBadgeProps } from "@madarch/contract-ui";\nexport type B = UiBadgeProps;',
    fail: 'import type { UiPageHeaderProps } from "@madarch/contract-ui";\nexport interface BadProps extends UiPageHeaderProps { readonly extra?: string; }',
  },
  {
    name: "omit-intersection",
    rule: "sdk/no-contract-extension",
    file: "plugins/view/demo/src/bad.ts",
    pass: 'import type { UiBadgeProps } from "@madarch/contract-ui";\nexport type B = UiBadgeProps;',
    fail: 'import type { UiPageHeaderProps } from "@madarch/contract-ui";\nexport type H = Omit<UiPageHeaderProps, "title"> & { readonly secret?: boolean };',
  },
  {
    name: "module-augmentation",
    rule: "sdk/no-contract-extension",
    file: "plugins/view/demo/src/aug.ts",
    pass: "export const ok = 1;",
    fail: 'declare module "@madarch/contract-ui" { interface UiPageHeaderProps { x?: number } }',
  },
  {
    name: "component-generic-local-type",
    rule: "sdk/no-component-generic-ext",
    file: "plugins/view/demo/src/gen.tsx",
    pass: 'import type { UiBadgeProps as B, UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => c.component<B>("ui.badge");',
    fail: 'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => c.component<UiPageHeaderProps & { x?: 1 }>("ui.page-header");',
  },
  {
    name: "undeclared-jsx-prop",
    rule: "sdk/no-private-contract-prop",
    file: "plugins/view/demo/src/jsx.tsx",
    pass: 'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const PageHeader = c.component("ui.page-header"); return <PageHeader title="Hello" />; };',
    fail: 'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const PageHeader = c.component("ui.page-header"); return <PageHeader title="Hello" badgePosition="above" />; };',
  },
  {
    name: "private-contract-member",
    rule: "sdk/no-private-contract-prop",
    file: "plugins/view/demo/src/priv.ts",
    pass: 'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (context: UiComponentContext) => context.instanceId;',
    fail: 'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (context: UiComponentContext) => context._internal;',
  },
  {
    name: "unsafe-casts",
    rule: "sdk/no-unsafe-cast",
    file: "plugins/view/demo/src/cast.ts",
    pass: "export const f = (raw: string): unknown => JSON.parse(raw) as unknown;",
    fail: "export const a = (x: object) => x as unknown as { secret: string };\nexport const b = (x: object) => (x as any).secret;",
  },
  {
    name: "collection-header-foreign-selectors",
    rule: "sdk/no-foreign-css-selector",
    file: "plugins/view/collection/src/collection-header.tsx",
    pass: 'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<UiPageHeaderProps>("ui.page-header"); return <PageHeader title="T" className="ui-collection-view" />; };',
    fail: 'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const H = ({ context }: { context: UiComponentContext }) => { const PageHeader = context.component<UiPageHeaderProps>("ui.page-header"); return <PageHeader title="T" className="[&_.page-headline]:gap-1 [&_.page-heading]:gap-1 [&_h1]:sr-only" />; };',
  },
  {
    name: "projection-board-text-meta-selector",
    rule: "sdk/no-foreign-css-selector",
    file: "plugins/view/collection/src/projection-board.tsx",
    pass: 'export const CardBox = () => <div className="text-meta text-muted">ok</div>;',
    fail: 'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const B = ({ context }: { context: UiComponentContext }) => { const Card = context.component("ui.card"); return <Card className="min-h-28 [&_.text-meta]:font-mono" />; };',
  },
  {
    name: "record-navigation-shell-scroll-query",
    rule: "sdk/no-foreign-dom-query",
    file: "plugins/view/collection/src/record-navigation.ts",
    pass: 'export const f = (el: Element) => el.closest("a");\nexport const g = (r: Element) => r.querySelector("[data-testid=ok]");',
    fail: 'export const scroll = () => document.querySelector(".shell-scroll")?.scrollTop ?? 0;',
  },
  {
    name: "element-query-foreign-class",
    rule: "sdk/no-foreign-dom-query",
    file: "plugins/view/demo/src/dom.ts",
    pass: 'export const f = (root: Element) => root.querySelector("input");',
    fail: 'export const f = (root: Element) => root.querySelector(".shell-scroll");',
  },
];

function checkUiHtmlMixin(): void {
  const file = "plugins/ui/custom/src/browser.tsx";
  const body =
    'import type { UiHtmlProps } from "@madarch/contract-ui";\nexport interface C extends UiHtmlProps { readonly label: string; }';
  assert.deepEqual(runOne(file, body), []);
}

function checkCrossCategoryImport(): void {
  const extra = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "Bundler" } }),
    "packages/kernel/src/bootstrap.ts": "export const createKernel = () => ({});",
    "plugins/entity/task/src/index.ts": "export const createEntityTask = () => ({});",
  };
  const bad =
    'import { createEntityTask } from "../../entity/task/src/index.ts";\nimport { createKernel } from "../../../../packages/kernel/src/bootstrap.ts";\nvoid createEntityTask;\nvoid createKernel;';
  const vs = runOne("plugins/view/demo/src/bad.ts", bad, extra);
  assert.deepEqual(
    vs.map((v) => v.rule),
    ["sdk/no-cross-plugin-import", "sdk/no-cross-plugin-import"],
  );
  assert.deepEqual(runOne("plugins/view/demo/src/ok.ts", "export const ok = 1;", extra), []);
}

export function runSdkBoundaryFixtures(): number {
  for (const pair of PAIRS) {
    assert.deepEqual(runOne(pair.file, pair.pass), [], `${pair.name} pass failed`);
    const fail = runOne(pair.file, pair.fail);
    assert.ok(
      fail.some((v) => v.rule === pair.rule),
      `${pair.name} expected ${pair.rule}, got ${JSON.stringify(fail)}`,
    );
  }
  checkUiHtmlMixin();
  checkCrossCategoryImport();
  return PAIRS.length + 2;
}
