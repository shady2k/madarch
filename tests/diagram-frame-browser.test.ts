import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const PIPELINE =
  "flowchart LR\n  A[Source Repository] --> B[Scanner Service] --> C[AST Analyzer] --> D[Graph Writer]\n" +
  "  D --> E[Projection Builder] --> F[Search Indexer] --> G[HTTP API Gateway] --> H[Browser Workspace]";
const SEQUENCE =
  "sequenceDiagram\n  participant User as Product Owner\n  participant Web as Web Shell\n" +
  "  participant Ops as Operations Registry\n  participant Graph as TypeGraph Engine\n" +
  "  participant Pg as PostgreSQL Store\n  User->>Web: Open diagram collection\n  Web->>Ops: Invoke diagram.get\n" +
  "  Ops->>Graph: Query visible nodes\n  Graph->>Pg: Execute indexed read\n  Pg-->>User: Render Mermaid SVG";
const TALL =
  "flowchart TD\n  S1[Ingest Request] --> S2[Validate Schema] --> S3[Authenticate Actor] --> S4[Authorize Scope]\n" +
  "  S4 --> S5[Begin Transaction] --> S6[Load Snapshot] --> S7[Evaluate Rules] --> S8[Apply Mutations]\n" +
  "  S8 --> S9[Emit Events] --> S10[Update Projections] --> S11[Commit Storage] --> S12[Return Response]";

interface DiagramCase {
  readonly id: string;
  readonly targets: readonly string[];
  readonly vertical?: boolean;
}

const CASES: readonly DiagramCase[] = [
  { id: "dgm-pipe", targets: ["Source Repository", "AST Analyzer", "Search Indexer", "Browser Workspace"] },
  { id: "dgm-seq", targets: ["Product Owner", "Web Shell", "TypeGraph Engine", "PostgreSQL Store"] },
  { id: "dgm-tall", targets: ["Ingest Request", "Load Snapshot", "Emit Events", "Return Response"], vertical: true },
];

interface Metrics {
  readonly mode: string;
  readonly output: string;
  readonly natW: number;
  readonly natH: number;
  readonly svgW: number;
  readonly svgH: number;
  readonly boxW: number;
  readonly boxScrollW: number;
  readonly boxH: number;
  readonly boxScrollH: number;
  readonly nodeCount: number;
  readonly bottomNodeOverflow: number | null;
  readonly targetHeights: Readonly<Record<string, number>>;
  readonly docScrollW: number;
  readonly textFill: string;
}

async function readMetrics(page: CdpPage, scopeSelector: string, targets: readonly string[]): Promise<Metrics> {
  return page.evalJs<Metrics>(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    const box = scope?.querySelector(".dg-zoom-box");
    const svg = box?.querySelector(".diagram-mermaid-browser > svg");
    const output = scope?.querySelector(".dg-zoom-bar output");
    if (!box || !svg) throw new Error("diagram elements missing");
    const texts = [...svg.querySelectorAll("text")].map((el) => {
      const spans = [...el.querySelectorAll("tspan")].filter((s) => (s.textContent || "").trim().length > 0);
      const text = (spans.length ? spans.map((s) => (s.textContent || "").trim()).join(" ") : (el.textContent || "").trim()).replace(/\\s+/g, " ");
      const hs = (spans.length ? spans : [el]).map((n) => n.getBoundingClientRect().height).filter((h) => h > 0);
      return { text, h: Math.round((hs.length ? Math.min(...hs) : 0) * 10) / 10 };
    });
    const targetHeights = Object.fromEntries(${JSON.stringify(targets)}.map((label) => {
      const ms = texts.filter((t) => t.text.includes(label) && t.h > 0);
      return [label, ms.length ? Math.min(...ms.map((m) => m.h)) : 0];
    }));
    const r = svg.getBoundingClientRect();
    const nodeBottoms = [...svg.querySelectorAll("g.node")].map((n) => n.getBoundingClientRect().bottom);
    const t0 = svg.querySelector("text");
    return {
      mode: box.getAttribute("data-diagram-mode") || "",
      output: (output?.textContent || "").trim(),
      natW: Number(svg.getAttribute("width") || 0),
      natH: Number(svg.getAttribute("height") || 0),
      svgW: Math.round(r.width),
      svgH: Math.round(r.height),
      boxW: Math.round(box.clientWidth),
      boxScrollW: Math.round(box.scrollWidth),
      boxH: Math.round(box.clientHeight),
      boxScrollH: Math.round(box.scrollHeight),
      nodeCount: nodeBottoms.length,
      bottomNodeOverflow: nodeBottoms.length ? Math.round(Math.max(...nodeBottoms) - box.getBoundingClientRect().bottom) : null,
      targetHeights,
      docScrollW: Math.round(document.documentElement.scrollWidth),
      textFill: t0 ? getComputedStyle(t0).fill : "",
    };
  })()`);
}

async function clickScopeButton(page: CdpPage, scopeSelector: string, ariaLabel: string): Promise<void> {
  const sel = `button[aria-label=${JSON.stringify(ariaLabel)}]`;
  const ok = await page.evalJs<boolean>(
    `(() => { const b = document.querySelector(${JSON.stringify(scopeSelector)})?.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true; })()`,
  );
  assert.ok(ok, `button "${ariaLabel}" not found in ${scopeSelector}`);
}

function assertLabelsReadable(m: Metrics, targets: readonly string[], tag: string): void {
  for (const t of targets) {
    assert.ok((m.targetHeights[t] ?? 0) >= 10, `${tag}: "${t}" < 10px (${String(m.targetHeights[t] ?? 0)})`);
  }
}

async function assertZoomFromFit(page: CdpPage, scope: string, item: DiagramCase, fit: Metrics): Promise<void> {
  const fitPct = Math.min((fit.svgW / fit.natW) * 100, (fit.svgH / fit.natH) * 100);
  await clickScopeButton(page, scope, "Zoom out");
  const out = await readMetrics(page, scope, item.targets);
  assert.equal(out.mode, "actual");
  assert.ok(Number.parseInt(out.output, 10) < fitPct && out.svgW <= fit.svgW + 2, `Zoom out grew: ${out.output}`);

  await clickScopeButton(page, scope, "Fit");
  await clickScopeButton(page, scope, "Zoom in");
  const inc = await readMetrics(page, scope, item.targets);
  assert.equal(inc.mode, "actual");
  assert.ok(Number.parseInt(inc.output, 10) > fitPct && inc.svgW >= fit.svgW - 2, `Zoom in shrank: ${inc.output}`);
}

function assertActualMetrics(actual: Metrics, viewportW: number, item: DiagramCase): void {
  assert.equal(actual.mode, "actual");
  assert.equal(actual.output, "100%");
  assertLabelsReadable(actual, item.targets, `${item.id} 100%`);
  assert.ok(actual.natW > 0 && actual.natH > 0);
  assert.ok(Math.abs(actual.svgW - actual.natW) <= 2 && Math.abs(actual.svgH - actual.natH) <= 2);
  if (actual.natW > actual.boxW) assert.ok(actual.boxScrollW > actual.boxW);
  if (item.vertical) assert.ok(actual.boxScrollH > actual.boxH);
  assert.ok(actual.docScrollW <= viewportW + 2 && actual.textFill && actual.textFill !== "none");
}

function assertFitMetrics(fit: Metrics): void {
  assert.equal(fit.mode, "fit");
  assert.equal(fit.output, "");
  assert.ok(fit.svgW <= fit.boxW + 2 && fit.svgH <= fit.boxH + 2, `fit exceeded box: ${JSON.stringify(fit)}`);
  assert.ok(fit.boxScrollW <= fit.boxW + 2 && fit.boxScrollH <= fit.boxH + 2, `scroll in fit: ${JSON.stringify(fit)}`);
  assert.ok(fit.nodeCount > 0 && fit.bottomNodeOverflow !== null, `no g.node found in fit: ${JSON.stringify(fit)}`);
  assert.ok(fit.bottomNodeOverflow <= 2, `bottom node clipped in fit: ${JSON.stringify(fit)}`);
  const ratioDiff = Math.abs(fit.svgW / fit.svgH - fit.natW / fit.natH) / (fit.natW / fit.natH);
  assert.ok(ratioDiff <= 0.05, `aspect ratio distorted: ${JSON.stringify(fit)}`);
}

async function assertActualAndFit(page: CdpPage, scope: string, viewportW: number, item: DiagramCase): Promise<void> {
  const fit = await readMetrics(page, scope, item.targets);
  assertFitMetrics(fit);
  assert.ok(fit.docScrollW <= viewportW + 2, `fit overflowed viewport: ${JSON.stringify(fit)}`);
  if (viewportW <= 420 && fit.svgW < fit.natW - 10) await assertZoomFromFit(page, scope, item, fit);
  await clickScopeButton(page, scope, "Actual size");
  assertActualMetrics(await readMetrics(page, scope, item.targets), viewportW, item);
  await clickScopeButton(page, scope, "Fit");
  assertFitMetrics(await readMetrics(page, scope, item.targets));
}

async function verifyDialog(page: CdpPage, viewportW: number, item: DiagramCase): Promise<void> {
  const opened = await page.evalJs<boolean>(
    `(() => { const b = [...document.querySelectorAll("main#workspace .diagram-frame button")].find((e) => (e.textContent || "").trim() === "Open diagram"); if (!b) return false; b.click(); return true; })()`,
  );
  assert.ok(opened, "Open diagram button not found");
  await page.waitFor(`Boolean(document.querySelector('[role="dialog"] .diagram-mermaid-browser > svg'))`);
  await assertActualAndFit(page, '[role="dialog"]', viewportW, item);
  await clickScopeButton(page, '[role="dialog"]', "Close diagram");
  await page.waitFor(`!document.querySelector('[role="dialog"]')`);
}

async function verifyMarkdownMermaidFitsColumn(page: CdpPage, viewportW: number): Promise<void> {
  await page.waitFor(`Boolean(document.querySelector("main#workspace article .diagram-mermaid-browser > svg"))`);
  const md = await page.evalJs<{ svgW: number; colW: number; frameW: number; docW: number; issues: string[] }>(`(() => {
    const a = document.querySelector("main#workspace article");
    const svg = a?.querySelector(".diagram-mermaid-browser > svg");
    const frame = document.querySelector("main#workspace .diagram-frame");
    const h2 = frame?.closest("section")?.querySelector("h2");
    if (!a || !svg || !frame || !h2) throw new Error("markdown mermaid or diagram frame missing");
    const issues = [
      !a.closest("section")?.className.includes("max-w-[var(--prose)]") ? "md missing --prose" : "",
      frame.closest("section")?.className.includes("max-w-[var(--prose)]") ? "diagram wrapped in --prose" : "",
      document.querySelectorAll("main#workspace h2.text-section").length ? "found h2.text-section" : "",
      getComputedStyle(h2).fontSize !== "17px" ? "h2 size=" + getComputedStyle(h2).fontSize : "",
    ].filter(Boolean);
    return { svgW: Math.round(svg.getBoundingClientRect().width), colW: Math.round(a.clientWidth), frameW: Math.round(frame.clientWidth), docW: Math.round(document.documentElement.scrollWidth), issues };
  })()`);
  assert.ok(md.svgW <= md.colW + 2 && md.docW <= viewportW + 2, `markdown mermaid overflowed: ${JSON.stringify(md)}`);
  assert.deepEqual(md.issues, [], `layout issues: ${JSON.stringify(md)}`);
  if (viewportW >= 1440) assert.ok(md.frameW > md.colW + 100, `diagram stayed prose-width: ${JSON.stringify(md)}`);
}

async function verifyViewportAndThemes(page: CdpPage, url: string, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  for (const item of CASES) {
    await page.navigate("about:blank");
    await page.navigate(`${url}/#collection/diagram.list/${item.id}`);
    await page.waitFor(
      `Boolean(document.querySelector("main#workspace .diagram-frame .diagram-mermaid-browser > svg"))`,
    );
    if (item.id === "dgm-pipe") await verifyMarkdownMermaidFitsColumn(page, width);
    for (const theme of ["light", "dark"] as const) {
      await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await assertActualAndFit(page, "main#workspace .diagram-frame", width, item);
      await verifyDialog(page, width, item);
    }
  }
}

const diagramCreate = defineEntityTestOperation("diagram.create", graphRow);

void test(
  "diagram-frame separates 100% actual size and fit mode across desktop/mobile and light/dark",
  { timeout: 90_000 },
  async () => {
    const srv = await startMemoryWebServer();
    let page: CdpPage | undefined;
    try {
      page = await launchCdpPage();
      await browserWorkspaceCalls(srv)(ops.create, {
        name: "Diagram Test",
        template: "product-management",
        language: "ru",
      });
      await browserWorkspaceCalls(srv)(diagramCreate, {
        requestId: "r-pipe",
        id: "dgm-pipe",
        title: "Build pipeline",
        description: `Embedded wide diagram:\n\n\`\`\`mermaid\n${PIPELINE}\n\`\`\``,
        format: "mermaid",
        content: PIPELINE,
      });
      await browserWorkspaceCalls(srv)(diagramCreate, {
        requestId: "r-seq",
        id: "dgm-seq",
        title: "Request sequence",
        format: "mermaid",
        content: SEQUENCE,
      });
      await browserWorkspaceCalls(srv)(diagramCreate, {
        requestId: "r-tall",
        id: "dgm-tall",
        title: "Vertical flow",
        format: "mermaid",
        content: TALL,
      });
      await verifyViewportAndThemes(page, srv.url, 1440, 900);
      await verifyViewportAndThemes(page, srv.url, 390, 844);
    } finally {
      await page?.close();
      await srv.stop();
    }
  },
);
