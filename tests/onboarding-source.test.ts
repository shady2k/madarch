import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { FirstRun } from "../plugins/page/home/src/first-run.tsx";
import { Connections } from "../plugins/page/sources/src/connections.tsx";
import { hasTemplateSources, type OnboardingData } from "../plugins/page/onboarding/src/data.ts";
import { SourceStep } from "../plugins/page/onboarding/src/source-step.tsx";
import {
  clickButton,
  flush,
  makeContext as makeAutomationsContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onboardingData = (pluginIds: readonly string[], category: string): OnboardingData => ({
  current: { id: "ws-1", name: "WS", template: "product-management" },
  workspaces: [],
  templates: [{ id: "product-management", title: "Product", description: "", pluginIds }],
  plugins: [{ id: "source.worktree", category }],
});

const connectEnv = {
  "connections.types": {
    items: [
      {
        id: "source.git",
        displayNames: { en: "Git repository", ru: "Git-репозиторий" },
        locationLabels: { en: "Repository path or HTTPS/SSH URL", ru: "Путь к репозиторию" },
      },
      {
        id: "source.worktree",
        displayNames: { en: "Local folder", ru: "Локальная папка" },
        locationLabels: { en: "Folder path", ru: "Путь к папке" },
      },
    ],
  },
  "connections.connect": { outcome: "committed", value: { id: "src-1", displayName: "Demo repo" } },
};

const workflowEnv = {
  "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
  "connections.list": {
    items: [
      { id: "git", displayName: "Git repo", connectorId: "source.git", supportsRevision: true },
      { id: "tree", displayName: "Worktree", connectorId: "source.worktree" },
    ],
  },
  "automation.rule.list": { items: [makeRule({ manual: true })] },
  "automation.run.list": { items: [] },
};

const fillNowPages = [
  {
    pageId: "catalog",
    href: "#catalog",
    page: { id: "catalog", title: "Catalog", nodes: [] },
  },
  {
    pageId: "sources",
    href: "#sources",
    page: { id: "sources", title: "Sources", nodes: [] },
  },
  {
    pageId: "automations",
    href: "#automations",
    page: {
      id: "automations",
      nodes: [
        {
          componentId: "page.automations",
          instanceId: "automations-main",
          props: {
            automations: {
              defaultWorkflow: { id: "fill-from-sources", operation: "fill.run" },
              operations: { run: { start: "automation.run.start" } },
            },
          },
        },
      ],
    },
  },
];

function sourceContext(invoke: ReturnType<typeof repliesInvoke>): UiComponentContext {
  return {
    ...makeAutomationsContext([], invoke),
    route: ["onboarding"],
    pages: fillNowPages,
  } as unknown as UiComponentContext;
}

async function mountSourceStep(context: UiComponentContext): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await SharedReact.act(async () => {
    host.append(mountReactComponent(SourceStep, context));
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
  return host;
}

async function chooseLocalFolder(host: HTMLElement): Promise<void> {
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Source type"]');
  assert.ok(select);
  assert.deepEqual(
    [...select.options].map((option) => option.textContent),
    ["Git repository", "Local folder"],
  );
  await setSelectValue(select, "source.worktree");
  assert.match(host.textContent, /Folder path/);
  const locationInput = host.querySelector<HTMLInputElement>('[data-testid="onboarding-source-location"]');
  assert.ok(locationInput);
  await setInputValue(locationInput, "/tmp/demo-repo");
  await flush();
}

async function connectAndAssertOffer(
  host: HTMLElement,
  calls: { op: string; input: unknown }[],
): Promise<HTMLButtonElement> {
  await clickButton(host, /^Connect$/);
  await flush();
  assert.deepEqual(calls.find((call) => call.op === "connections.connect")?.input, {
    type: "source.worktree",
    location: "/tmp/demo-repo",
  });
  assert.match(host.textContent, /Source connected/);
  assert.match(host.textContent, /Demo repo/);
  const fillNow = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent.trim() === "Fill now",
  );
  assert.ok(fillNow);
  assert.equal(fillNow.disabled, false);
  return fillNow;
}

void test("template sources gate the optional onboarding step", () => {
  assert.equal(hasTemplateSources(onboardingData(["graph", "source.worktree"], "source"), "product-management"), true);
  assert.equal(
    hasTemplateSources(onboardingData(["graph", "source.worktree"], "external"), "product-management"),
    false,
  );
  assert.equal(hasTemplateSources(onboardingData(["source.git"], "external"), "product-management"), false);
  assert.equal(hasTemplateSources(onboardingData(["graph"], "source"), undefined), false);
});

void test("connecting a source offers fill now/later and carries the source into the launch form", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const invoke = repliesInvoke(connectEnv, calls);
  location.hash = "#onboarding";
  const host = await mountSourceStep(sourceContext(invoke));
  try {
    assert.match(host.textContent, /Connect source/);
    await chooseLocalFolder(host);
    const fillNow = await connectAndAssertOffer(host, calls);
    await SharedReact.act(async () => {
      fillNow.click();
      await Promise.resolve();
    });
    assert.equal(location.hash, "#automations/fill-from-sources/run?onboarding=1&source=src-1");
    await clickButton(host, /^Do it later$/);
    assert.equal(location.hash, "");
  } finally {
    host.remove();
    location.hash = "";
  }
});

void test("fill launch form preselects the source passed by onboarding", async () => {
  const invoke = repliesInvoke(workflowEnv);
  location.hash = "#automations/fill-from-sources/run?onboarding=1&source=tree";
  const host = await mountAutomations(makeAutomationsContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(select);
    assert.equal(select.value, "tree");
    assert.doesNotMatch(host.textContent, /Git revision/);
  } finally {
    host.remove();
    location.hash = "";
  }
});

async function mountView(render: () => HTMLElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await SharedReact.act(async () => {
    host.append(render());
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
  return host;
}

const collectionLookup = createComponentLookup(
  new Map([
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.table", { render: Table, framework: "react" }],
  ]),
);

function connectedContext(invoke: UiComponentContext["invoke"]): UiComponentContext {
  const base = makeAutomationsContext([], invoke);
  return {
    ...base,
    component: (id: string) =>
      id === "ui.collection-view" || id === "ui.table" ? collectionLookup(id) : base.component(id),
    operations: [
      ...base.operations,
      { name: "connections.connect", owner: "connections", description: "Connect source" },
      { name: "connections.remove", owner: "connections", description: "Disconnect source" },
    ],
    pages: fillNowPages,
  } as unknown as UiComponentContext;
}

function assertHomeFill(home: HTMLElement) {
  assert.match(home.textContent, /Source connected/);
  assert.match(home.textContent, /Done/);
  const links = [...home.querySelectorAll<HTMLAnchorElement>("a")];
  const fill = links.find((link) => link.textContent.trim() === "Fill…");
  assert.ok(fill);
  assert.equal(fill.getAttribute("href"), "#automations/fill-from-sources/run");
  assert.equal(fill.getAttribute("data-variant"), "default");
  const catalog = links.find((link) => link.textContent.trim() === "Create a record");
  assert.ok(catalog);
  assert.equal(catalog.getAttribute("href"), "#catalog");
  assert.equal(catalog.getAttribute("data-variant"), "outline");
  const another = links.find((link) => link.textContent.trim() === "Connect another source");
  assert.ok(another);
  assert.equal(another.getAttribute("href"), "#sources/connect");
  assert.equal(another.getAttribute("data-variant"), "outline");
}

async function assertFillLaunch(invoke: UiComponentContext["invoke"]) {
  location.hash = "#automations/fill-from-sources/run";
  const launch = await mountAutomations(makeAutomationsContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    assert.ok(launch.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]'));
  } finally {
    launch.remove();
  }
}

function assertSourceCollectionFill(sources: HTMLElement) {
  const card = sources.querySelector<HTMLElement>('[data-testid="collection-view"]');
  assert.ok(card);
  assert.match(card.textContent, /Demo source/);
  const fill = [...card.querySelectorAll<HTMLAnchorElement>("a")].find((link) => link.textContent.trim() === "Fill…");
  assert.ok(fill);
  assert.equal(fill.getAttribute("href"), "#automations/fill-from-sources/run");
  assert.equal(fill.getAttribute("data-variant"), "default");
  const disconnect = [...card.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === "Disconnect source",
  );
  assert.ok(disconnect);
}

void test("connected source offers fill on the home first-run card and in the source collection", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const invoke = repliesInvoke(
    {
      ...workflowEnv,
      "connections.list": {
        items: [{ id: "src-1", displayName: "Demo source", connectorId: "source.worktree" }],
      },
      "connections.types": {
        items: [{ id: "source.worktree", displayNames: { en: "Local folder", ru: "Локальная папка" } }],
      },
    },
    calls,
  );
  const context = connectedContext(invoke);
  const home = await mountView(() => mountReactComponent(FirstRun, context));
  try {
    assertHomeFill(home);
  } finally {
    home.remove();
  }
  await assertFillLaunch(invoke);
  location.hash = "#sources";
  const sources = await mountView(() => mountReactComponent(Connections, { ...context, route: ["sources"] }));
  try {
    assertSourceCollectionFill(sources);
  } finally {
    sources.remove();
    location.hash = "";
  }
});
