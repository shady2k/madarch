import assert from "node:assert/strict";
import { serveTest } from "./cli-timeout.ts";
import { withCompiledServer } from "./compiled-web-fixture.ts";
import { launchCdpPage, type CdpPage } from "./ui-browser-cdp.test.ts";

const sequence = {
  participants: [
    { id: "shared", label: "Caller" },
    { id: "server", label: "Server" },
  ],
  steps: [{ id: "shared", label: "Request", order: 1, from: "shared", to: "server" }],
};
const fixtureUrl = "/sequence-test.js";
const fixtureId = "test.sequence-browser";
const fixtureSource = `
import { createElement as el, useState } from "react";
const sequence = ${JSON.stringify(sequence)};
const markdown = "First paragraph.\\n\\nSecond paragraph.";
window.activations = [];
sessionStorage.setItem("fixtureLoads", String(Number(sessionStorage.getItem("fixtureLoads")) + 1));
export default function Fixture({ context }) {
  const Frame = context.component("ui.diagram-frame");
  const Sequence = context.component("ui.sequence-view");
  const Reading = context.component("ui.reading-content");
  const [mode, open] = useState("");
  return el("main", null,
    el("button", { id: "open-frame", onClick: () => open("frame") }, "Open frame"),
    el("button", { id: "open-sequence", onClick: () => open("sequence") }, "Open sequence"),
    mode === "frame" && el(Frame, {
      title: "Sequence verification",
      format: "mermaid-sequence",
      source: JSON.stringify(sequence),
      onActivate: ({ type, id }) => {
        const items = type === "participant" ? sequence.participants : sequence.steps;
        window.activations.push({ type, id, label: items.find((item) => item.id === id)?.label });
      },
    }),
    mode === "sequence" && el(Sequence, sequence),
    el("div", { id: "compact-reading" }, el(Reading, { format: "markdown", source: markdown, compact: true })),
    el("div", { id: "normal-reading" }, el(Reading, { format: "markdown", source: markdown })),
  );
}
`;

async function withSequenceFixture(url: string, run: (origin: string) => Promise<void>): Promise<void> {
  // Use the compiled application's loader, registry, assets and renderer with a test root supplying input and a recorder.
  const proxy = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname, search } = new URL(req.url);
      const js = { headers: { "content-type": "application/javascript" } };
      if (pathname === fixtureUrl) return new Response(fixtureSource, js);
      if (pathname === "/api/ui/events" && search) return new Response(null, { status: 204 });
      const headers = { accept: req.headers.get("accept") ?? "*/*" };
      const upstream = await fetch(url + pathname + search, { signal: req.signal, headers });
      if (pathname !== "/workspace.js" || !upstream.ok) return upstream;
      const loader = await upstream.text();
      const fixture = { slot: "component", framework: "react", componentId: fixtureId, url: fixtureUrl };
      return new Response(
        loader
          .replace(/^const items = (\[.*\]);$/m, `const items = $1; items.push(${JSON.stringify(fixture)});`)
          .replace(/^const rootId = .*;$/m, `const rootId = ${JSON.stringify(fixtureId)};`),
        js,
      );
    },
  });
  try {
    await run(proxy.url.origin);
  } finally {
    await proxy.stop(true);
  }
}

const CONTROL = ".diagram-mermaid-browser svg [data-diagram-id='shared'][role='button']";
const controlFor = (scope: string, type: string) => `${scope} ${CONTROL}[data-et='${type}']`;

async function clickSelector(page: CdpPage, selector: string): Promise<void> {
  await page.waitFor(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (!target) return false;
    const modal = target.closest(".sheet-drawer, .ui-dialog");
    return !modal || modal.getAnimations().every(a => !a.pending && a.playState !== "running");
  })()`);
  const center = await page.evalJs<{ x: number; y: number }>(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    target.scrollIntoView({ block: "center" });
    const { x, y, width, height } = target.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await page.clickPoint(center.x, center.y);
}

type Activation = { type: string; id: string; label: string };
async function verifyControls(page: CdpPage, scope: string, activations: Activation[]): Promise<void> {
  for (const [type, label] of [
    ["participant", "Caller"],
    ["message", "Request"],
  ] as const) {
    const selector = controlFor(scope, type);
    await page.waitFor(`document.querySelector(${JSON.stringify(selector)})`);
    for (const action of ["click", "Enter", " "] as const) {
      if (action === "click") await clickSelector(page, selector);
      else {
        await page.evalJs(`document.querySelector(${JSON.stringify(selector)}).focus()`);
        await page.pressKey(action);
      }
      activations.push({ type, id: "shared", label });
      assert.deepEqual(await page.evalJs("window.activations"), activations, `${scope}: ${type} via ${action}`);
    }
  }
}

const hasDialogTitle = (title: string) =>
  `[...document.querySelectorAll(".ui-dialog h2")].some((h) => h.textContent === ${JSON.stringify(title)})`;

async function clickDialogClose(page: CdpPage, title: string): Promise<void> {
  const point = await page.evalJs<{ x: number; y: number }>(`(async () => {
    const dialog = [...document.querySelectorAll(".ui-dialog")].find(
      (el) => el.querySelector("h2")?.textContent === ${JSON.stringify(title)},
    );
    const button = dialog?.querySelector('button[aria-label="Close"]');
    if (!button) throw new Error("close button not found for " + ${JSON.stringify(title)});
    const anims = [...dialog.getAnimations(), ...button.getAnimations()];
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = button.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  await page.clickPoint(point.x, point.y);
}

async function verifySequenceView(page: CdpPage): Promise<void> {
  await clickSelector(page, '.ui-dialog button[aria-label="Close diagram"]');
  await page.waitFor('!document.querySelector(".ui-dialog")');
  await clickSelector(page, "#open-sequence");
  await clickSelector(page, '[role="tab"]:last-child');
  await clickSelector(page, controlFor("main", "participant"));
  await page.waitFor(hasDialogTitle("Caller"));
  await clickDialogClose(page, "Caller");
  await page.waitFor(`!(${hasDialogTitle("Caller")})`);
  await clickSelector(page, ".diagram-frame button:not([aria-label])");
  await clickSelector(page, controlFor(".ui-dialog", "message"));
  await page.waitFor(hasDialogTitle("Request"));
}

async function verifyCompactReading(page: CdpPage): Promise<void> {
  await page.waitFor('document.querySelectorAll("#compact-reading p, #normal-reading p").length === 4');
  assert.deepEqual(
    await page.evalJs(
      '[...document.querySelectorAll("#normal-reading p")].map(p => getComputedStyle(p).marginBlockEnd)',
    ),
    ["0px", "0px"],
  );
  assert.deepEqual(
    await page.evalJs(`[...document.querySelectorAll("#compact-reading p")].map(p => {
    const css = getComputedStyle(p);
    const small = Number.parseFloat(css.getPropertyValue("--fs-small"));
    return [css.marginBlockEnd, Number.parseFloat(css.fontSize) === small,
      Math.abs(Number.parseFloat(css.lineHeight) / small - 1.375) < 0.01];
  })`),
    [
      ["0px", true, true],
      ["0px", true, true],
    ],
  );
}

async function verifyLegacyReload(page: CdpPage): Promise<void> {
  const boot = await page.evalJs<number>('Number(sessionStorage.getItem("fixtureLoads"))');
  await page.evalJs(`(() => {
    const es = new EventSource("/api/ui/events");
    es.addEventListener("ui-update", ({data}) => {
      es.close();
      for (const item of JSON.parse(data).changed) void import(item.url);
    });
  })()`);
  await page.waitFor(`Number(sessionStorage.getItem("fixtureLoads")) === ${String(boot + 1)}`);
}

async function rendererUrl(origin: string): Promise<string> {
  const response = await fetch(`${origin}/api/ui`);
  assert.equal(response.status, 200);
  const items = (await response.json()) as { slot: string; formats?: string[]; url: string }[];
  const renderer = items.find((item) => item.slot === "renderer" && item.formats?.includes("mermaid-sequence"));
  assert.ok(renderer);
  return origin + renderer.url;
}

serveTest("compiled Sequence diagram forwards each activation after lazy load and in fullscreen", async () => {
  await withCompiledServer((url) =>
    withSequenceFixture(url, async (origin) => {
      const asset = await rendererUrl(origin);
      const requests: string[] = [];
      const page = await launchCdpPage((method, params) => {
        if (method !== "Network.requestWillBeSent") return;
        const request = params.request as { url?: string } | undefined;
        if (request?.url === asset) requests.push(asset);
      });
      try {
        await page.navigate(origin);
        await page.waitFor('document.querySelector("#open-frame") || document.querySelector(".ui-unavailable")');
        const diagnostic = await page.evalJs(
          'document.querySelector(".ui-unavailable")?.getAttribute("data-diagnostic")',
        );
        assert.equal(diagnostic, undefined);
        assert.deepEqual(requests, []);
        await clickSelector(page, "#open-frame");
        const activations: Activation[] = [];
        await verifyControls(page, "main", activations);
        assert.deepEqual(requests, [asset]);
        await clickSelector(page, ".diagram-frame button:not([aria-label])");
        await verifyControls(page, ".ui-dialog", activations);
        assert.deepEqual(requests, [asset]);
        await verifySequenceView(page);
        await verifyCompactReading(page);
        await verifyLegacyReload(page);
      } finally {
        await page.close();
      }
    }),
  );
});
