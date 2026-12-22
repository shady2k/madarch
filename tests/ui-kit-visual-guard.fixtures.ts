import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";

function runOnFiles(files: Record<string, string>, emptyDirs: readonly string[] = []) {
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

const STAGE_LIST = `function StageList({ stages }: { stages: readonly { id: string; title?: string }[] }) {
  return (
    <section aria-label="stages" className="flex flex-wrap gap-2 text-small text-secondary">
      {stages.map((stage) => (
        <span key={String(stage.id)} className="rounded border border-line px-2 py-0.5 text-ink">
          {stage.title ?? String(stage.id)}
        </span>
      ))}
    </section>
  );
}`;

const CRITERIA_LIST = `function Criteria({ items, Disclosure }: { items: readonly string[]; Disclosure: (p: { label: string; children: unknown }) => unknown }) {
  return (
    <Disclosure label="criteria">
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {items.map((item, index) => (
          <li key={index} className="flex items-baseline gap-2 whitespace-pre-wrap text-small text-ink">
            <span className="shrink-0 font-mono text-meta tabular-nums text-muted">{String(index + 1)}.</span>
            <span className="min-w-0 flex-1">{item}</span>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}`;

const MILESTONE_LINKS = `function MilestoneLinks({ milestones }: { milestones: readonly { id: string; title: string }[] }) {
  return (
    <section aria-label="milestones" className="flex flex-col gap-2">
      <h2 className="m-0 text-h2 font-semibold">Milestones</h2>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {milestones.map((row) => (
          <li key={row.id}>
            <a href={"#collection/milestone.list/" + row.id} className="inline-flex items-center rounded border border-line bg-[var(--surface-soft)] px-3 py-1.5 text-small text-ink no-underline hover:bg-[var(--surface-hover)]">{row.title}</a>
          </li>
        ))}
      </ul>
    </section>
  );
}`;

const VALID_VIEW = `export function View({ context }: { context: { component: (id: string) => (p: Record<string, unknown>) => unknown } }) {
  const Card = context.component("ui.card");
  const Badge = context.component("ui.badge");
  const Button = context.component("ui.button");
  const Disclosure = context.component("ui.disclosure");
  const Charts = context.component("ui.charts");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section aria-label="summary" className="flex flex-col gap-2 border-b border-line pb-3">
        <Charts kind="stacked" rows={[]} />
        <a href="#home" className="text-small text-ink underline underline-offset-2">Home</a>
        <span className="tabular-nums text-small text-secondary">4</span>
      </section>
      <Disclosure label="items"><ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small"><li className="flex flex-wrap items-center gap-2"><Badge>Active</Badge><Button variant="ghost" size="sm">Open</Button></li></ul></Disclosure>
      <Card title="Panel" className="shadow-none" />
      <div className="rounded-none border-transparent bg-transparent p-0" />
    </div>
  );
}`;

const V = "ui-arch/no-handrolled-visual";
const U = "ui-arch/unapproved-ui-plugin";
const H = "plugins/view/home/src/";
const LOGS_SRC =
  'function pair(id: string) { const componentId = `view.${id}`; return { slot: "component", componentId }; } ';

type FixtureCase =
  | readonly [string, string, Record<string, string>]
  | readonly [string, string, Record<string, string>, readonly string[]];
const NEGATIVE_CASES: readonly FixtureCase[] = [
  ["PR #865 StageList chips", V, { [`${H}work.tsx`]: STAGE_LIST }],
  ["PR #865 Criteria ol", V, { [`${H}progress.tsx`]: CRITERIA_LIST }],
  ["PR #865 MilestoneLinks nav", V, { [`${H}browser.tsx`]: MILESTONE_LINKS }],
  ["bordered rounded panel", V, { [`${H}a.tsx`]: '<div className="rounded-md border border-line p-4" />;' }],
  [
    "surface panel without border",
    V,
    { [`${H}a.tsx`]: '<section className="rounded-[var(--radius-panel)] bg-[var(--surface-soft)] p-3" />;' },
  ],
  ["scale bar track", V, { [`${H}a.tsx`]: '<div className="h-2 w-full bg-[var(--surface-soft)]" />;' }],
  ["four side borders box", V, { [`${H}a.tsx`]: '<div className="border-t border-b border-l border-r" />;' }],
  ["hover row div", V, { [`${H}a.tsx`]: '<div className="border-b border-line hover:bg-[var(--surface-hover)]" />;' }],
  ["bordered ul", V, { [`${H}a.tsx`]: '<ul className="border-b border-line" />;' }],
  ["bordered li", V, { [`${H}a.tsx`]: '<li className="border-b border-[var(--border)] py-4" />;' }],
  ["padded span chip", V, { [`${H}a.tsx`]: '<span className="px-2 py-0.5" />;' }],
  ["anchor role=button", V, { [`${H}a.tsx`]: '<a href="#x" role="button">Go</a>;' }],
  [
    "ol manual counter",
    V,
    { [`${H}a.tsx`]: "<ol>{items.map((x, idx) => <li key={x}><span>{idx + 1}.</span>{x}</li>)}</ol>;" },
  ],
  [
    "helper fn chip class",
    V,
    {
      [`${H}a.tsx`]:
        'const cls = (on: boolean) => (on ? "rounded border" : "rounded"); <span className={cls(true)} />;',
    },
  ],
  [
    "nav sidebar styled anchor",
    V,
    {
      "plugins/nav/sidebar/src/link.tsx":
        '<a href="#x" className="rounded-[var(--radius-row)] bg-[var(--surface-active)] hover:bg-[var(--surface-hover)]">Home</a>;',
    },
  ],
  ["unapproved plugins/ui dir", U, { "plugins/ui/custom-chip/package.json": "{}" }],
  ["unapproved empty plugins/ui dir", U, {}, ["plugins/ui/empty-widget"]],
  [
    "unapproved plugins/ui theme dir",
    U,
    { "plugins/ui/theme-extra/src/index.ts": 'export const t = { slot: "theme" };' },
  ],
  [
    "unapproved plugins/ui component",
    U,
    { "plugins/ui/new-chip/src/index.ts": 'export const c = { slot: "component", componentId: "ui.new-chip" };' },
  ],
  [
    "unapproved componentId in view",
    U,
    { [`${H}index.ts`]: 'export const c = { slot: "component", componentId: "view.extra" };' },
  ],
  [
    "unapproved pair arg in logs",
    U,
    { "plugins/view/logs/src/index.ts": `${LOGS_SRC}export const all = [pair("logs"), pair("secret")];` },
  ],
  [
    "unresolved dynamic componentId",
    U,
    { [`${H}index.ts`]: 'export const make = (id: string) => ({ slot: "component", componentId: id });' },
  ],
  [
    "slot component inside apps",
    U,
    { "apps/madarch/src/extra.ts": 'export const c = { slot: "component", componentId: "ui.card" };' },
  ],
];

const POSITIVE_FILES: Record<string, string> = {
  "plugins/ui/card/src/index.ts": 'export const c = { slot: "component", componentId: "ui.card" };',
  "plugins/ui/badge/src/index.ts": 'export const c = { slot: "component", componentId: "ui.badge" };',
  "plugins/ui/button/src/index.ts": 'export const c = { slot: "component", componentId: "ui.button" };',
  "plugins/ui/disclosure/src/index.ts": 'export const c = { slot: "component", componentId: "ui.disclosure" };',
  "plugins/ui/charts/src/index.ts": 'export const c = { slot: "component", componentId: "ui.charts" };',
  "plugins/ui/theme-default/src/index.ts": 'export const t = { slot: "theme", themeId: "default" };',
  "plugins/view/logs/src/index.ts": `${LOGS_SRC}export const all = [pair("logs"), pair("events")];`,
  [`${H}browser.tsx`]: VALID_VIEW,
};

export function runUiKitVisualGuardFixtures(): number {
  for (const [name, rule, files, emptyDirs] of NEGATIVE_CASES) {
    const hits = runOnFiles(files, emptyDirs);
    assert.ok(
      hits.some((v) => v.rule === rule),
      `${name}: expected ${rule}, got ${JSON.stringify(hits)}`,
    );
  }
  const passHits = runOnFiles(POSITIVE_FILES);
  assert.equal(passHits.length, 0, `valid UI Kit composition failed: ${JSON.stringify(passHits)}`);
  return NEGATIVE_CASES.length + 1;
}
