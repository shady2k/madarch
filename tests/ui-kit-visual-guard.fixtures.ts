import { assertPairs, runUiKitRegistryGuardFixtures, type FixturePair } from "./ui-kit-registry-guard.fixtures.ts";
import { runUiKitSymbolGuardFixtures } from "./ui-kit-symbol-guard.fixtures.ts";

const V = "ui-arch/no-handrolled-visual";
const H = "plugins/page/home/src/";
const S = "plugins/nav/sidebar/src/";

const STAGE_LIST_NEG = [
  "function StageList({ stages }: { stages: readonly { id: string; title?: string }[] }) {",
  '  return (<section aria-label="stages" className="flex flex-wrap gap-2 text-small text-secondary">',
  '    {stages.map((stage) => (<span key={String(stage.id)} className="rounded border border-line px-2 py-0.5 text-ink">{stage.title ?? String(stage.id)}</span>))}',
  "  </section>);",
  "}",
].join("\n");
const STAGE_LIST_POS = STAGE_LIST_NEG.replace("rounded border border-line px-2 py-0.5 text-ink", "text-ink");

const CRITERIA_NEG = [
  "function Criteria({ items, Disclosure }: { items: readonly string[]; Disclosure: (p: { label: string; children: unknown }) => unknown }) {",
  '  return (<Disclosure label="criteria"><ol className="m-0 flex list-none flex-col gap-1.5 p-0">',
  '    {items.map((item, index) => (<li key={index} className="flex items-baseline gap-2 whitespace-pre-wrap text-small text-ink">',
  '      <span className="shrink-0 font-mono text-meta tabular-nums text-muted">{String(index + 1)}.</span>',
  '      <span className="min-w-0 flex-1">{item}</span></li>))}',
  "  </ol></Disclosure>);",
  "}",
].join("\n");
const CRITERIA_POS = CRITERIA_NEG.replace("<ol ", "<ul ")
  .replace("</ol>", "</ul>")
  .replace("{String(index + 1)}.", "{item}");

const LINKS_NEG = [
  "function MilestoneLinks({ milestones }: { milestones: readonly { id: string; title: string }[] }) {",
  '  return (<section aria-label="milestones" className="flex flex-col gap-2"><h2 className="m-0 text-h2 font-semibold">Milestones</h2>',
  '    <ul className="m-0 flex list-none flex-wrap gap-2 p-0">{milestones.map((row) => (<li key={row.id}>',
  '      <a href={"#collection/milestone.list/" + row.id} className="inline-flex items-center rounded border border-line bg-[var(--surface-soft)] px-3 py-1.5 text-small text-ink no-underline hover:bg-[var(--surface-hover)]">{row.title}</a>',
  "    </li>))}</ul></section>);",
  "}",
].join("\n");
const LINKS_POS = LINKS_NEG.replace(
  "inline-flex items-center rounded border border-line bg-[var(--surface-soft)] px-3 py-1.5 text-small text-ink no-underline hover:bg-[var(--surface-hover)]",
  "text-small text-ink underline underline-offset-2",
);

const p1 = (name: string, file: string, neg: string, pos: string, line = 1, match?: string): FixturePair => ({
  name,
  neg: { [file]: neg },
  pos: { [file]: pos },
  expect: [{ rule: V, file, line, ...(match ? { match } : {}) }],
});

const PAIRS: readonly FixturePair[] = [
  p1("PR #865 StageList chips", `${H}work.tsx`, STAGE_LIST_NEG, STAGE_LIST_POS, 3, "rounded"),
  {
    name: "PR #865 Criteria ol",
    neg: { [`${H}progress.tsx`]: CRITERIA_NEG },
    pos: { [`${H}progress.tsx`]: CRITERIA_POS },
    expect: [
      { rule: V, file: `${H}progress.tsx`, line: 2, match: "list-none" },
      { rule: V, file: `${H}progress.tsx`, line: 3, match: "manual numbered <li> counter" },
    ],
  },
  p1("PR #865 MilestoneLinks nav", `${H}browser.tsx`, LINKS_NEG, LINKS_POS, 4, "rounded"),
  p1(
    "bordered rounded panel",
    `${H}a.tsx`,
    '<div className="rounded-md border border-line p-4" />;',
    '<div className="flex flex-col gap-3 p-4" />;',
    1,
    "rounded-md",
  ),
  p1(
    "surface panel without border",
    `${H}a.tsx`,
    '<section className="rounded-[var(--radius-panel)] bg-[var(--surface-soft)] p-3" />;',
    '<section className="flex flex-col gap-2 p-3" />;',
    1,
    "bg-[var(--surface-soft)]",
  ),
  p1(
    "scale bar track",
    `${H}a.tsx`,
    '<div className="h-2 w-full bg-[var(--surface-soft)]" />;',
    '<div className="h-2 w-full" />;',
    1,
    "bg-[var(--surface-soft)]",
  ),
  p1(
    "four side borders box",
    `${H}a.tsx`,
    '<div className="border-t border-b border-l border-r" />;',
    '<div className="border-b border-line" />;',
    1,
    "box border",
  ),
  p1(
    "simultaneous variant box border",
    `${H}a.tsx`,
    '<div className="border-x md:border-y" />;',
    '<div className="max-md:border-x md:border-y" />;',
    1,
    "box border",
  ),
  p1(
    "same variant box border",
    `${H}a.tsx`,
    '<div className="md:border-x md:border-y" />;',
    '<div className="max-md:border-x md:border-y" />;',
    1,
    "box border",
  ),
  p1(
    "hover row div",
    `${H}a.tsx`,
    '<div className="border-b border-line hover:bg-[var(--surface-hover)]" />;',
    '<div className="border-b border-line" />;',
    1,
    "hover:bg-",
  ),
  p1(
    "bordered ul",
    `${H}a.tsx`,
    '<ul className="border-b border-line" />;',
    '<ul className="flex flex-col gap-1" />;',
    1,
    "border-b",
  ),
  p1(
    "bordered li",
    `${H}a.tsx`,
    '<li className="border-b border-[var(--border)] py-4" />;',
    '<li className="flex gap-2 py-4" />;',
    1,
    "border-b",
  ),
  p1(
    "padded span chip",
    `${H}a.tsx`,
    '<span className="px-2 py-0.5" />;',
    '<span className="tabular-nums text-small" />;',
    1,
    "px-2",
  ),
  p1(
    "anchor role=button",
    `${H}a.tsx`,
    '<a href="#x" role="button">Go</a>;',
    '<a href="#x">Go</a>;',
    1,
    'role="button" on <a>',
  ),
  p1(
    "heading role=button",
    `${H}a.tsx`,
    '<h2 role="button">Title</h2>;',
    "<h2>Title</h2>;",
    1,
    'role="button" on <h2>',
  ),
  p1(
    "manual counter vs handler arithmetic",
    `${H}a.tsx`,
    "<ol>{items.map((x, idx) => <li key={x}><span>{idx + 1}.</span>{x}</li>)}</ol>;",
    "<ol>{items.map((x, idx) => <li key={x}><Button onClick={() => onPick(idx + 1)}>{x}</Button></li>)}</ol>;",
    1,
    "manual numbered <li> counter",
  ),
  p1(
    "early-return helper chip vs layout",
    `${H}a.tsx`,
    'function cls(on: boolean) { if (on) return "rounded border"; return "text-ink"; }\n<span className={cls(true)} />;',
    'function cls(on: boolean) { if (on) return "flex gap-2"; return "flex gap-1"; }\n<span className={cls(true)} />;',
    2,
    "rounded",
  ),
  p1(
    "jsx spread className chip vs layout",
    `${H}a.tsx`,
    'const p = { className: "rounded border px-2" };\n<span {...p} />;',
    'const p = { className: "flex gap-2" };\n<span {...p} />;',
    2,
    "rounded",
  ),
  p1(
    "jsx spread role=button vs benign",
    `${H}a.tsx`,
    'const r = { role: "button" };\n<h3 {...r}>X</h3>;',
    'const r = { id: "h" };\n<h3 {...r}>X</h3>;',
    2,
    'role="button" on <h3>',
  ),
  p1(
    "nav sidebar styled anchor",
    `${S}link.tsx`,
    '<a href="#x" className="rounded-[var(--radius-row)] bg-[var(--surface-active)] hover:bg-[var(--surface-hover)]">Home</a>;',
    '<a href="#x" className="text-small text-ink">Home</a>;',
    1,
    "rounded-[var(--radius-row)]",
  ),
  p1(
    "three visible side borders vs three border-*-0 resets",
    `${H}a.tsx`,
    '<div className="border-t border-b border-l" />;',
    '<div className="border-t-0 border-b-0 border-l-0" />;',
    1,
    "box border",
  ),
  p1(
    "rendered index+1 in ternary branch vs index+1 only in condition",
    `${H}a.tsx`,
    "<ol>{items.map((x, idx) => <li key={x}>{idx + 1 > 1 ? <span>{idx + 1}</span> : null}</li>)}</ol>;",
    "<ol>{items.map((x, idx) => <li key={x}>{idx + 1 > 1 ? <span>{x}</span> : null}</li>)}</ol>;",
    1,
    "manual numbered <li> counter",
  ),
  p1(
    "rendered index+1 after && vs index+1 in && condition",
    `${H}a.tsx`,
    "<ol>{items.map((x, idx) => <li key={x}>{show && <span>{idx + 1}</span>}</li>)}</ol>;",
    "<ol>{items.map((x, idx) => <li key={x}>{(idx + 1 === 2) && <span>{x}</span>}</li>)}</ol>;",
    1,
    "manual numbered <li> counter",
  ),
  p1(
    "raw html role=status in page",
    `${H}a.tsx`,
    '<p role="status">Loading…</p>;',
    '<PageLoading label="Loading…" />;',
    1,
    'role="status" on <p>',
  ),
  p1(
    "raw html role=alert in page",
    `${H}a.tsx`,
    '<div role="alert">Failed</div>;',
    '<Alert variant="problem">Failed</Alert>;',
    1,
    'role="alert" on <div>',
  ),
  p1(
    "raw html aria-live in page",
    `${H}a.tsx`,
    '<span aria-live="polite">Saved</span>;',
    "<ToastMessage>Saved</ToastMessage>;",
    1,
    "aria-live on <span>",
  ),
  p1(
    "raw html role=status in view",
    "plugins/view/sample/src/a.tsx",
    '<p role="status">Empty</p>;',
    '<CollectionMessage kind="empty" text="Empty" />;',
    1,
    'role="status" on <p>',
  ),
  p1(
    "jsx spread role=alert in page",
    `${H}a.tsx`,
    'const r = { role: "alert" };\n<p {...r}>Error</p>;',
    'const r = { id: "err" };\n<p {...r}>Error</p>;',
    2,
    'role="alert" on <p>',
  ),
  p1(
    "dynamic aria-live in page",
    `${H}a.tsx`,
    "const mode = getMode();\n<div aria-live={mode}>Updated</div>;",
    "<div>Updated</div>;",
    2,
    "aria-live on <div>",
  ),
];

export function runUiKitVisualGuardFixtures(): number {
  return assertPairs(PAIRS) + runUiKitRegistryGuardFixtures() + runUiKitSymbolGuardFixtures();
}
