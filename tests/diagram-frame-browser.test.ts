import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const PIPELINE = [
  "flowchart LR",
  "  A[Source Repository] --> B[Scanner Service]",
  "  B --> C[AST Analyzer] --> D[Graph Writer]",
  "  D --> E[Projection Builder] --> F[Search Indexer]",
  "  F --> G[HTTP API Gateway] --> H[Browser Workspace]",
].join("\n");

const SEQUENCE = [
  "sequenceDiagram",
  "  participant User as Product Owner",
  "  participant Web as Web Shell",
  "  participant Ops as Operations Registry",
  "  participant Graph as TypeGraph Engine",
  "  participant Pg as PostgreSQL Store",
  "  User->>Web: Open diagram collection",
  "  Web->>Ops: Invoke diagram.get",
  "  Ops->>Graph: Query visible nodes",
  "  Graph->>Pg: Execute indexed read",
  "  Pg-->>User: Render Mermaid SVG",
].join("\n");

interface DiagramMetrics {
  readonly mode: string;
  readonly output: string;
  readonly naturalWidth: number;
  readonly svgWidth: number;
  readonly boxClientWidth: number;
  readonly boxScrollWidth: number;
  readonly labelHeight: number;
  readonly docScrollWidth: number;
  readonly viewportWidth: number;
  readonly textFill: string;
}

async function readMetrics(page: CdpPage, scopeSelector: string): Promise<DiagramMetrics> {
  return page.evalJs<DiagramMetrics>(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    if (!scope) throw new Error("scope not found: " + ${JSON.stringify(scopeSelector)});
    const box = scope.querySelector(".dg-zoom-box");
    const svg = box?.querySelector(".diagram-mermaid-browser > svg");
    const output = scope.querySelector(".dg-zoom-bar output");
    if (!box || !svg || !output) throw new Error("diagram elements missing");
    const labels = [...svg.querySelectorAll("text")].map((el) => el.getBoundingClientRect().height).filter((h) => h > 0);
    const firstText = svg.querySelector("text");
    return {
      mode: box.getAttribute("data-diagram-mode") || "",
      output: (output.textContent || "").trim(),
      naturalWidth: Number(svg.getAttribute("width") || 0),
      svgWidth: Math.round(svg.getBoundingClientRect().width),
      boxClientWidth: Math.round(box.clientWidth),
      boxScrollWidth: Math.round(box.scrollWidth),
      labelHeight: Math.round((labels.length ? Math.max(...labels) : 0) * 10) / 10,
      docScrollWidth: Math.round(document.documentElement.scrollWidth),
      viewportWidth: Math.round(window.innerWidth),
      textFill: firstText ? getComputedStyle(firstText).fill : "",
    };
  })()`);
}

async function clickScopeButton(page: CdpPage, scopeSelector: string, ariaLabel: string): Promise<void> {
  const selector = `button[aria-label=${JSON.stringify(ariaLabel)}]`;
  const ok = await page.evalJs<boolean>(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    const btn = scope?.querySelector(${JSON.stringify(selector)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.ok(ok, `button "${ariaLabel}" not found in ${scopeSelector}`);
}

async function assertActualAndFit(page: CdpPage, scope: string, viewportWidth: number): Promise<void> {
  const actual = await readMetrics(page, scope);
  assert.equal(actual.mode, "actual");
  assert.equal(actual.output, "100%");
  assert.ok(actual.labelHeight >= 10, `expected readable label >=10px at 100%, got ${String(actual.labelHeight)}px`);
  assert.ok(actual.naturalWidth > 0, `expected positive natural SVG width: ${JSON.stringify(actual)}`);
  assert.ok(
    Math.abs(actual.svgWidth - actual.naturalWidth) <= 2,
    `expected 1:1 natural width: ${JSON.stringify(actual)}`,
  );
  if (actual.naturalWidth > actual.boxClientWidth) {
    assert.ok(actual.boxScrollWidth > actual.boxClientWidth, `expected internal scroll: ${JSON.stringify(actual)}`);
  }
  assert.ok(actual.docScrollWidth <= viewportWidth + 2, `page overflowed viewport: ${JSON.stringify(actual)}`);
  assert.ok(actual.textFill && actual.textFill !== "none", `expected visible text fill, got "${actual.textFill}"`);

  await clickScopeButton(page, scope, "Fit");
  const fit = await readMetrics(page, scope);
  assert.equal(fit.mode, "fit");
  assert.equal(fit.output, "Fit");
  assert.ok(fit.svgWidth <= fit.boxClientWidth + 2, `expected fit SVG <= box width: ${JSON.stringify(fit)}`);
  assert.ok(
    fit.boxScrollWidth <= fit.boxClientWidth + 2,
    `expected no horizontal scroll in fit: ${JSON.stringify(fit)}`,
  );

  await clickScopeButton(page, scope, "Actual size");
  const back = await readMetrics(page, scope);
  assert.equal(back.mode, "actual");
  assert.equal(back.output, "100%");
  assert.ok(back.labelHeight >= 10, `expected readable label after Actual size, got ${String(back.labelHeight)}px`);
}

async function verifyDialog(page: CdpPage, viewportWidth: number): Promise<void> {
  const opened = await page.evalJs<boolean>(`(() => {
    const btn = [...document.querySelectorAll("main#workspace .diagram-frame button")].find(
      (el) => (el.textContent || "").trim() === "Open diagram",
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.ok(opened, "Open diagram button not found");
  await page.waitFor(`Boolean(document.querySelector('[role="dialog"] .diagram-mermaid-browser > svg'))`);
  await assertActualAndFit(page, '[role="dialog"]', viewportWidth);
  await clickScopeButton(page, '[role="dialog"]', "Close diagram");
  await page.waitFor(`!document.querySelector('[role="dialog"]')`);
}

async function verifyViewportAndThemes(page: CdpPage, url: string, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  for (const id of ["dgm-pipe", "dgm-seq"]) {
    await page.navigate("about:blank");
    await page.navigate(`${url}/#collection/diagram.list/${id}`);
    await page.waitFor(`Boolean(document.querySelector("main#workspace .diagram-mermaid-browser > svg"))`);
    for (const theme of ["light", "dark"] as const) {
      await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await assertActualAndFit(page, "main#workspace .diagram-frame", width);
    }
    await verifyDialog(page, width);
  }
}

void test(
  "diagram-frame separates 100% actual size and fit mode across desktop/mobile and light/dark",
  { timeout: 60_000 },
  async () => {
    const srv = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await srv.invoke("workspace.create", { name: "Diagram Test", template: "product-management", language: "ru" });
      await srv.invoke("diagram.create", {
        requestId: "r-pipe",
        id: "dgm-pipe",
        title: "Build pipeline",
        format: "mermaid",
        content: PIPELINE,
      });
      await srv.invoke("diagram.create", {
        requestId: "r-seq",
        id: "dgm-seq",
        title: "Request sequence",
        format: "mermaid",
        content: SEQUENCE,
      });
      await verifyViewportAndThemes(page, srv.url, 1440, 900);
      await verifyViewportAndThemes(page, srv.url, 390, 844);
    } finally {
      await page.close();
      await srv.stop();
    }
  },
);
