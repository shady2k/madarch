export type Expected = readonly [rule: string, file: string, line: number];
export interface Pair {
  readonly name: string;
  readonly file: string;
  readonly pass: string;
  readonly fail: string;
  readonly expect: readonly Expected[];
  readonly extra?: Readonly<Record<string, string>>;
}

const [EXT, GEN, PRIV, CSS, DOM] = [
  "sdk/no-contract-extension",
  "sdk/no-component-generic-ext",
  "sdk/no-private-contract-prop",
  "sdk/no-foreign-css-selector",
  "sdk/no-foreign-dom-query",
] as const;

const at = (r: string, f: string, ...ls: number[]): Expected[] => ls.map((l) => [r, f, l]);
const row = (
  name: string,
  file: string,
  pass: string,
  fail: string,
  expect: readonly Expected[],
  extra?: Pair["extra"],
): Pair => ({ name, file, pass, fail, expect, ...(extra ? { extra } : {}) });

const ARROW_COMP = {
  "plugins/ui/arrow-card/src/index.ts":
    'import { uiPlugin } from "@madarch/contract-ui";\nexport const p = uiPlugin("arrow-card", { slot: "component", componentId: "ui.arrow-card", entry: new URL("./browser.tsx", import.meta.url).pathname });',
  "plugins/ui/arrow-card/src/browser.tsx":
    'import type { UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";\nconst Card = (_p: UiReactComponentProps<UiPageHeaderProps>) => null;\nexport default Card;',
};

const BROKEN_COMP = {
  "plugins/ui/broken/src/index.ts":
    'import { uiPlugin } from "@madarch/contract-ui";\nexport const p = uiPlugin("broken", { slot: "component", componentId: "ui.broken", entry: new URL("./browser.tsx", import.meta.url).pathname });',
  "plugins/ui/broken/src/browser.tsx": "export default 123;",
};

export const EXTRA_PAIRS: readonly Pair[] = [
  row(
    "dom-root-provenance",
    "plugins/page/demo/src/dom.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const hit = e.currentTarget.closest("a"); if (hit && r.current?.contains(hit)) return hit; r.current?.querySelector("input"); }} />; };',
    'import { useRef } from "react";\nexport const f = (root: Element) => root.querySelector("input");\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={() => { r.current?.querySelector(".shell-scroll"); }} />; };',
    at(DOM, "plugins/page/demo/src/dom.tsx", 2, 3),
  ),
  row(
    "css-global-and-multiline-comment",
    "plugins/ui/demo/src/style.css",
    ".ui-demo button { color: red; }\n@keyframes fade { from { opacity: 0; } to { opacity: 1; } }",
    "/*\n * comment\n */\nbutton { color: red; }\n.ui-demo, .other { color: blue; }",
    at(CSS, "plugins/ui/demo/src/style.css", 4, 5),
  ),
  row(
    "sdk-factory-local-alias",
    "plugins/page/demo/src/alias.tsx",
    'import type { UiComponentContext, UiBadgeProps } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const make = c.component; const make2 = make; const B = make2<UiBadgeProps>("ui.badge"); return <B variant="ok" />; };',
    'import type { UiComponentContext } from "@madarch/contract-ui";\ntype Local = { readonly a: number };\nexport const f = (c: UiComponentContext) => {\n  const make = c.component;\n  const make2 = make;\n  const { component: get } = c;\n  return [make2<Local>("ui.badge"), get<Local>("ui.badge")];\n};',
    at(GEN, "plugins/page/demo/src/alias.tsx", 7, 7),
  ),
  row(
    "component-id-from-const",
    "plugins/page/demo/src/const-id.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nconst ID = "ui.page-header";\nexport const f = (c: UiComponentContext) => c.component<UiPageHeaderProps>(ID);',
    'import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";\nconst ID = "ui.page-header";\nexport const f = (c: UiComponentContext) => c.component<UiBadgeProps>(ID);',
    [[GEN, "plugins/page/demo/src/const-id.tsx", 3]],
  ),
  row(
    "default-arrow-var-component",
    "plugins/page/demo/src/arrow.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const H = c.component<UiPageHeaderProps>("ui.page-header"); return <H title="ok" />; };',
    'import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => {\n  const C = c.component<UiBadgeProps>("ui.arrow-card");\n  return <C title="ok" extra={1} />;\n};',
    [
      [GEN, "plugins/page/demo/src/arrow.tsx", 3],
      [PRIV, "plugins/page/demo/src/arrow.tsx", 4],
    ],
    ARROW_COMP,
  ),
  row(
    "jsx-spread-union-branch",
    "plugins/page/demo/src/union-spread.tsx",
    'import type { UiComponentContext } from "@madarch/contract-ui";\ntype Ok = { readonly title: string } | { readonly title: string; readonly variant: string };\nexport const f = (c: UiComponentContext, u: Ok) => { const H = c.component("ui.page-header"); return <H {...u} />; };',
    'import type { UiComponentContext } from "@madarch/contract-ui";\ntype Bad = { readonly title: string } | { readonly title: string; readonly extra: number };\nexport const f = (c: UiComponentContext, u: Bad) => {\n  const H = c.component("ui.page-header");\n  return <H {...u} />;\n};',
    [[PRIV, "plugins/page/demo/src/union-spread.tsx", 5]],
  ),
  row(
    "unresolved-public-contract",
    "plugins/page/demo/src/unresolved.tsx",
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => c.component("ui.badge");',
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext, id: string) => [\n  c.component("ui.broken"),\n  c.component(id),\n];',
    [
      [GEN, "plugins/page/demo/src/unresolved.tsx", 3],
      [GEN, "plugins/page/demo/src/unresolved.tsx", 4],
    ],
    BROKEN_COMP,
  ),
  row(
    "theme-mixed-slots-does-not-exempt",
    "plugins/ui/mixed-theme/src/global.css",
    ".ui-mixed-theme button { color: red; }",
    "button { color: red; }",
    [[CSS, "plugins/ui/mixed-theme/src/global.css", 1]],
    {
      "plugins/ui/mixed-theme/src/index.ts":
        'import { uiPlugin } from "@madarch/contract-ui";\nexport const t = uiPlugin("tok", [{ slot: "theme" }, { slot: "component", componentId: "ui.mixed-theme", entry: "./browser.tsx" }]);',
      "plugins/ui/mixed-theme/src/browser.tsx":
        'import type { UiHtmlProps, UiReactComponentProps } from "@madarch/contract-ui";\nexport default function M(_p: UiReactComponentProps<UiHtmlProps>) { return null; }',
    },
  ),
  row(
    "theme-unregistered-object-does-not-exempt",
    "plugins/ui/fake-theme/src/global.css",
    ".ui-fake-theme button { color: red; }",
    "button { color: red; }",
    [[CSS, "plugins/ui/fake-theme/src/global.css", 1]],
    { "plugins/ui/fake-theme/src/index.ts": 'export const t = { slot: "theme" };' },
  ),
  row(
    "css-sibling-and-nested-escape",
    "plugins/ui/demo/src/nested.css",
    ".ui-demo button { color: red; }\n.ui-demo > span { color: blue; }\n.ui-demo {\n  &:hover { color: green; }\n  & > div { & + span { color: black; } }\n}",
    ".ui-demo + button { color: red; }\n.ui-demo ~ div { color: blue; }\n.ui-demo {\n  & + button { color: green; }\n  .outer & { color: black; }\n}",
    at(CSS, "plugins/ui/demo/src/nested.css", 1, 2, 4, 5),
  ),
  row(
    "tailwind-non-leading-nesting-variant",
    "plugins/ui/demo/src/tw.tsx",
    'export const C = () => <div className="[&:hover]:underline max-h-[72vh] bg-[#fff]" />;',
    'export const C = () => <div className="[.dark_&]:text-white [div_&]:p-2 [&+button]:ml-2" />;',
    at(CSS, "plugins/ui/demo/src/tw.tsx", 1, 1, 1),
  ),
  row(
    "indexed-dom-method-query",
    "plugins/page/demo/src/indexed.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={() => { r.current?.["querySelector"]("input"); }} />; };',
    'const m = "querySelector";\nexport const a = () => document["querySelector"](".shell-scroll");\nexport const b = () => document[m](".shell-scroll");\nexport const c = () => globalThis["document"]["getElementById"]("x");',
    at(DOM, "plugins/page/demo/src/indexed.tsx", 2, 3, 4),
  ),
  row(
    "closest-containment-boundary",
    "plugins/page/demo/src/closest.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (h && r.current?.contains(h)) return h; const h2 = r.current?.closest("button"); if (!h2 || !r.current?.contains(h2)) return null; return h2; }} />; };',
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { e.currentTarget.closest("a"); r.current?.closest("button"); }} />; };',
    at(DOM, "plugins/page/demo/src/closest.tsx", 2, 2),
  ),
  row(
    "local-ref-helper-and-hook-provenance",
    "plugins/ui/demo/src/helper.tsx",
    'import { useRef } from "react";\nfunction measure(box: HTMLElement | null) { return box?.querySelector("svg"); }\nfunction useBox() { const root = useRef<HTMLDivElement>(null); const focus = () => root.current?.querySelector("input"); return { root, focus }; }\nexport const C = () => { const { root } = useBox(); return <div ref={root} onClick={() => measure(root.current)} />; };',
    'import { useRef } from "react";\nfunction measure(box: HTMLElement | null) { return box?.querySelector("svg"); }\nexport function exported(box: HTMLElement | null) { return box?.querySelector("svg"); }\nexport const C = ({ ext }: { ext: HTMLElement }) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={() => { measure(r.current); measure(ext); }} />; };',
    at(DOM, "plugins/ui/demo/src/helper.tsx", 2, 3),
  ),
  row(
    "ui-plugin-helper-call-pair",
    "plugins/page/home/src/browser.tsx",
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const Events = c.component("page.events"); return <Events embedded />; };',
    'import type { UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => {\n  const Events = c.component<{ readonly embedded?: boolean }>("page.events");\n  return <Events embedded extra={1} />;\n};',
    [
      [GEN, "plugins/page/home/src/browser.tsx", 3],
      [PRIV, "plugins/page/home/src/browser.tsx", 4],
    ],
    {
      "plugins/page/logs/src/index.ts":
        'import { uiPlugin } from "@madarch/contract-ui";\nfunction pair(id: "logs" | "events", entry: string) {\n  const componentId = `page.${id}`;\n  return [{ slot: "component", componentId, entry }, { slot: "page", pageId: id }];\n}\nexport const p = uiPlugin("logs", [...pair("logs", new URL("./events.tsx", import.meta.url).pathname), ...pair("events", new URL("./events.tsx", import.meta.url).pathname)]);',
      "plugins/page/logs/src/events.tsx":
        'import type { UiReactComponentProps } from "@madarch/contract-ui";\ntype Props = { readonly embedded?: boolean };\nexport default function EventsView(_p: UiReactComponentProps<Props>) { return null; }',
    },
  ),
  row(
    "closest-guard-controls-use",
    "plugins/page/demo/src/closest-order.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (!h) return null; if (!r.current?.contains(h)) return null; return h; }} />; };',
    'import { useRef } from "react";\nexport const A = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); h?.remove(); r.current?.contains(h); }} />; };\nexport const B = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("button"); if (r.current?.contains(h)) return; return h; }} />; };\nexport const D = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("span"); if (!r.current?.contains(h)) { void 0; } return h; }} />; };',
    at(DOM, "plugins/page/demo/src/closest-order.tsx", 2, 3, 4),
  ),
  row(
    "host-registry-node-delegation",
    "plugins/interface/web/src/dispatcher.tsx",
    'import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";\nexport const D = ({ ctx, node }: { ctx: UiComponentContext; node: UiComponentNode }) => { const View = ctx.component(node.componentId); return <View {...node.props} />; };',
    'import type { UiBadgeProps, UiComponentContext, UiComponentNode } from "@madarch/contract-ui";\nexport const A = (ctx: UiComponentContext, id: string) => ctx.component(id);\nexport const B = ({ ctx, node }: { ctx: UiComponentContext; node: UiComponentNode }) => { const V = ctx.component(node.componentId); return <V {...node.props} extra={1} />; };\nexport const C = ({ ctx, node }: { ctx: UiComponentContext; node: UiComponentNode }) => { const V = ctx.component<UiBadgeProps>(node.componentId); return <V {...node.props} />; };\nexport const E = ({ ctx, node, other }: { ctx: UiComponentContext; node: UiComponentNode; other: Record<string, unknown> }) => { const V = ctx.component(node.componentId); return <V {...other} />; };',
    [
      [GEN, "plugins/interface/web/src/dispatcher.tsx", 2],
      [GEN, "plugins/interface/web/src/dispatcher.tsx", 3],
      [GEN, "plugins/interface/web/src/dispatcher.tsx", 4],
      [PRIV, "plugins/interface/web/src/dispatcher.tsx", 4],
      [GEN, "plugins/interface/web/src/dispatcher.tsx", 5],
    ],
  ),
  row(
    "closest-multi-declarator",
    "plugins/page/demo/src/closest-decl.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"), label = "ok"; if (!h || !r.current?.contains(h)) return null; return [h, label]; }} />; };',
    'import { useRef } from "react";\nexport const A = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"), leaked = h?.remove(); if (h && r.current?.contains(h)) return [h, leaked]; }} />; };\nexport const B = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("button"), leaked = h?.textContent; if (!h || !r.current?.contains(h)) return null; return [h, leaked]; }} />; };\nexport const D = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("span"), { [h?.id ?? ""]: v } = { x: 1 }; if (!h || !r.current?.contains(h)) return null; return [h, v]; }} />; };',
    at(DOM, "plugins/page/demo/src/closest-decl.tsx", 2, 3, 4),
  ),
  row(
    "dom-root-mutable-binding",
    "plugins/page/demo/src/mutable-root.tsx",
    'import { useRef } from "react";\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const root = r.current; const target = e.currentTarget; root?.querySelector("input"); target.querySelector("span"); }} />; };',
    'import { useRef } from "react";\nexport const A = ({ ext }: { ext: HTMLElement }) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={() => { let root = r.current; root = ext; root?.querySelector("input"); }} />; };\nexport const B = ({ ext }: { ext: HTMLElement }) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { let target: EventTarget & Element = e.currentTarget; target = ext; target.querySelector("span"); }} />; };\nexport const D = ({ extRef }: { extRef: { current: HTMLElement | null } }) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={() => { let ref: { current: HTMLElement | null } = r; ref = extRef; ref.current?.querySelector("a"); }} />; };',
    at(DOM, "plugins/page/demo/src/mutable-root.tsx", 2, 3, 4),
  ),
  row(
    "component-const-alias-props",
    "plugins/page/demo/src/comp-alias.tsx",
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext) => { const H = c.component<UiPageHeaderProps>("ui.page-header"); const Alias = H; const Alias2 = Alias; return <Alias2 title="ok" />; };',
    'import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";\nexport const a = (c: UiComponentContext) => { const H = c.component<UiPageHeaderProps>("ui.page-header"); const Alias = H; return <Alias title="ok" extra={1} />; };\nexport const b = (c: UiComponentContext) => { const H = c.component("ui.page-header"); const A1 = H; const A2 = (A1); return <A2 title="ok" hiddenProp={2} />; };',
    at(PRIV, "plugins/page/demo/src/comp-alias.tsx", 2, 3),
  ),
  row(
    "conditional-spread-false-branch",
    "plugins/page/demo/src/cond-spread.tsx",
    'import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";\nexport const f = (c: UiComponentContext, active: boolean) => { const B = c.component<UiBadgeProps>("ui.badge"); return <B {...(active && { className: "on" })} {...(active ? { variant: "ok" } : false)} />; };',
    'import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";\nexport const a = (c: UiComponentContext, active: boolean) => { const B = c.component<UiBadgeProps>("ui.badge"); return <B {...(active && { secret: 1 })} />; };\nexport const b = (c: UiComponentContext, active: boolean, open: Record<string, unknown>) => { const B = c.component<UiBadgeProps>("ui.badge"); return <B {...(active && open)} />; };\nexport const d = (c: UiComponentContext, flag: boolean) => { const B = c.component<UiBadgeProps>("ui.badge"); return <B {...flag} />; };',
    at(PRIV, "plugins/page/demo/src/cond-spread.tsx", 2, 3, 4),
  ),
  row(
    "closest-branch-merge",
    "plugins/page/demo/src/closest-merge.tsx",
    'import { useRef } from "react";\nexport const A = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { if (!r.current?.contains(h)) return null; } else { if (!r.current?.contains(h)) return null; } return h; }} />; };\nexport const B = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { return null; } else { if (!r.current?.contains(h)) return null; } return h; }} />; };\nexport const C = () => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (r.current?.contains(h)) { void 0; } else { return null; } return h; }} />; };',
    'import { useRef } from "react";\nexport const A = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { void 0; } else { if (!r.current?.contains(h)) return null; } return h; }} />; };\nexport const B = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { if (!r.current?.contains(h)) return null; } else { void 0; } return h; }} />; };\nexport const C = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { if (!r.current?.contains(h)) return null; } return h; }} />; };\nexport const D = (cond: boolean) => { const r = useRef<HTMLDivElement>(null); return <div ref={r} onClick={(e) => { const h = e.currentTarget.closest("a"); if (cond) { if (r.current?.contains(h)) return h; } else { return null; } return h; }} />; };',
    at(DOM, "plugins/page/demo/src/closest-merge.tsx", 2, 3, 4, 5),
  ),
  row(
    "renderer-contribution-composition",
    "plugins/interface/web/src/renderer-entry.ts",
    'import type { UiContribution, UiSlots } from "@madarch/contract-ui";\nexport interface RendererContribution {\n  readonly slot: "renderer";\n  readonly declaration: Extract<UiContribution, { readonly slot: "renderer" }>;\n  readonly handler: { readonly render?: UiSlots["renderer"]; readonly load?: () => Promise<UiSlots["renderer"] | undefined> };\n}\nexport const getLoad = (item: RendererContribution) => item.handler.load;',
    'import type { UiContribution, UiSlots } from "@madarch/contract-ui";\ntype RendererContribution = UiContribution & { readonly load?: () => Promise<UiSlots["renderer"] | undefined> };\nexport const getLoad = (item: RendererContribution, raw: UiContribution) => [item.load, raw.load];',
    [
      [EXT, "plugins/interface/web/src/renderer-entry.ts", 2],
      [PRIV, "plugins/interface/web/src/renderer-entry.ts", 3],
    ],
  ),
];
