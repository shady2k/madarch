import type { GraphValue } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildShaOption } from "../apps/madarch/src/build-info-macro.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { boot } from "../plugins/interface/web/src/browser.ts";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REPO_OPS: readonly OperationDescriptor[] = [
  { name: "repository.list", owner: "repository", description: "Repositories" },
];

const testIdText = (root: ParentNode, id: string): string | null | undefined =>
  root.querySelector(`[data-testid="${id}"]`)?.textContent;

const versionParts = (root: ParentNode): string[] =>
  [...root.querySelectorAll(`[data-testid="nav-brand-version"] bdi`)].map((el) => el.textContent);

function contributions(): readonly BrowserContribution[] {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return [
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: InputPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/navigation.js", componentId: "ui.navigation", render: NavigationUi },
    { ...react, url: "/ui/navigation-heading.js", componentId: "ui.navigation-heading", render: NavigationUi },
    { ...react, url: "/ui/project-navigation.js", componentId: "ui.project-navigation", render: NavigationUi },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
  ];
}

async function mountShell(
  ops: readonly OperationDescriptor[],
  invoke: (op: string) => Promise<GraphValue | undefined>,
  buildSha?: string,
) {
  const slots = loadSlots(contributions());
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.shell", instanceId: "shell-ver", ...(buildSha ? { props: { buildSha } } : {}) },
      ops,
      invoke,
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(el);
  return el;
}

function makeRepoFetchStub(calledOps: string[]): typeof fetch {
  return ((input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/operations?include=descriptors")) return Promise.resolve(Response.json(REPO_OPS));
    calledOps.push(url);
    return Promise.resolve(
      Response.json({
        value: { items: [{ id: "repo-1", tree_snapshot: "9999999999999999999999999999999999999999" }] },
      }),
    );
  }) as typeof fetch;
}

void test("ui.shell renders m· brand mark and app version · short build SHA without repository.list calls", async () => {
  const invoked: string[] = [];
  const el = await mountShell(
    REPO_OPS,
    (op) => {
      invoked.push(op);
      return Promise.resolve({ items: [{ id: "repo-1", tree_snapshot: "f54188b6e9dffe063f07c2a3247fd4da9fb29653" }] });
    },
    "A1B2C3D4e5f60718293a4b5c6d7e8f9a0b1c2d3e",
  );
  assert.deepEqual(invoked, []);
  assert.equal(el.querySelector(`[data-testid="ui-shell"]`)?.getAttribute("data-build-sha"), "a1b2c3d");
  assert.equal(testIdText(el, "nav-brand-mark"), "m·");
  assert.equal(el.querySelector(`[data-testid="nav-brand"] strong`)?.textContent, "madarch");
  assert.equal(testIdText(el, "nav-brand-version"), "v2 · a1b2c3d");
  assert.deepEqual(versionParts(el), ["v2", " · a1b2c3d"]);
  assert.equal(testIdText(el, "nav-brand")?.includes("f54188b"), false);
  const sidebarText = el.querySelector("aside#app-nav")?.textContent ?? "";
  assert.equal(sidebarText.includes("v2"), false);
  assert.equal(sidebarText.includes("a1b2c3d"), false);
});

void test("ui.shell omits build SHA and separator when buildSha is missing or invalid", async () => {
  const withoutSha = await mountShell(REPO_OPS, () => Promise.resolve({ items: [] }));
  assert.equal(withoutSha.querySelector(`[data-testid="ui-shell"]`)?.getAttribute("data-build-sha"), null);
  assert.equal(testIdText(withoutSha, "nav-brand-mark"), "m·");
  assert.equal(testIdText(withoutSha, "nav-brand-version"), "v2");
  assert.deepEqual(versionParts(withoutSha), ["v2"]);

  const invalidSha = await mountShell(REPO_OPS, () => Promise.resolve({ items: [] }), "not-a-sha");
  assert.equal(invalidSha.querySelector(`[data-testid="ui-shell"]`)?.getAttribute("data-build-sha"), null);
  assert.equal(testIdText(invalidSha, "nav-brand-mark"), "m·");
  assert.equal(testIdText(invalidSha, "nav-brand-version"), "v2");
  assert.deepEqual(versionParts(invalidSha), ["v2"]);
});

void test("workspaceLoaderScript validates buildSha before embedding it into boot call", () => {
  const item = [{ slot: "component", componentId: "ui.shell", url: "/ui/0.js", version: "1.0.0" }] as const;
  const withSha = workspaceLoaderScript(item, "ui.shell", false, "0123456789abcdef");
  assert.match(withSha, /boot\(.*rootId, undefined, "0123456"\)/);

  const badSha = workspaceLoaderScript(item, "ui.shell", false, "evil';alert(1)");
  assert.doesNotMatch(badSha, /alert/);
  assert.match(badSha, /boot\(.*rootId\)/);
});

void test("boot forwards buildSha to WorkspaceApp and ui.shell without calling repository.list", async () => {
  document.body.innerHTML = `<div id="app"></div>`;
  const origFetch = globalThis.fetch;
  const calledOps: string[] = [];
  globalThis.fetch = makeRepoFetchStub(calledOps);
  try {
    await SharedReact.act(async () => {
      boot(contributions(), "ui.shell", undefined, "DEADBEEF12345678");
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.deepEqual(calledOps, []);
    assert.equal(document.querySelector(`[data-testid="ui-shell"]`)?.getAttribute("data-build-sha"), "deadbee");
    assert.equal(testIdText(document, "nav-brand-version"), "v2 · deadbee");
    assert.deepEqual(versionParts(document), ["v2", " · deadbee"]);
    assert.equal(testIdText(document, "nav-brand")?.includes("9999999"), false);
  } finally {
    globalThis.fetch = origFetch;
    document.body.replaceChildren();
  }
});

void test("buildShaOption stays pinned to madarch repo HEAD or MADARCH_BUILD_SHA when cwd is another repo", () => {
  const expectedHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const prevCwd = process.cwd();
  const prevEnv = process.env.MADARCH_BUILD_SHA;
  const foreignRepo = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-foreign-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: foreignRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: foreignRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: foreignRepo });
    fs.writeFileSync(path.join(foreignRepo, "README.md"), "foreign\n");
    execFileSync("git", ["add", "README.md"], { cwd: foreignRepo });
    execFileSync("git", ["commit", "-q", "-m", "foreign"], { cwd: foreignRepo });
    const foreignHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: foreignRepo,
      encoding: "utf8",
    }).trim();
    assert.notEqual(foreignHead, expectedHead);

    delete process.env.MADARCH_BUILD_SHA;
    process.chdir(foreignRepo);
    assert.deepEqual(buildShaOption(), { buildSha: expectedHead });

    process.env.MADARCH_BUILD_SHA = "CAFEBABE9999";
    assert.deepEqual(buildShaOption(), { buildSha: "cafebabe9999" });
  } finally {
    process.chdir(prevCwd);
    if (prevEnv === undefined) delete process.env.MADARCH_BUILD_SHA;
    else process.env.MADARCH_BUILD_SHA = prevEnv;
    fs.rmSync(foreignRepo, { recursive: true, force: true });
  }
});
