import "./dom.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { connectOperation, folderOperation } from "../test-support/onboarding-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createServerFolderPickerController,
  parseServerFolderListing,
  type UiComponentContext,
} from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { SourceStep } from "../plugins/page/onboarding/src/source-step.tsx";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import RadioGroup from "../plugins/ui/radio-group/src/browser.tsx";
import {
  clickButton,
  flush,
  makeContext as makeAutomationsContext,
  repliesInvoke,
  type AutomationCall,
  setInputValue,
} from "./automations-workflow-harness.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pickerLookup = createComponentLookup(
  new Map([
    ["ui.dialog", { render: Dialog, framework: "react" }],
    ["ui.form-actions", { render: Form, framework: "react" }],
    ["ui.radio-group", { render: RadioGroup, framework: "react" }],
  ]),
);

function folderReply(path: string | undefined) {
  if (!path) {
    return {
      path: null,
      parent: null,
      roots: ["/srv/sources"],
      items: [{ name: "/srv/sources", path: "/srv/sources" }],
    };
  }
  if (path === "/srv/sources") {
    return {
      path: "/srv/sources",
      parent: null,
      roots: ["/srv/sources"],
      items: [{ name: "project", path: "/srv/sources/project", git: true }],
    };
  }
  return { path, parent: "/srv/sources", roots: ["/srv/sources"], items: [] };
}

function makeInvoke(calls: AutomationCall[]): UiComponentContext["invoke"] {
  const base = repliesInvoke(
    {
      "connections.types": {
        items: [
          {
            id: "source.worktree",
            displayNames: { en: "Local folder", ru: "Локальная папка" },
            locationLabels: { en: "Folder path", ru: "Путь к папке" },
            supportsRemote: false,
          },
          {
            id: "source.git",
            displayNames: { en: "Git repository", ru: "Git-репозиторий" },
            locationLabels: { en: "Repository path or HTTPS/SSH URL", ru: "Путь к репозиторию или HTTPS/SSH URL" },
            supportsRemote: true,
          },
        ],
      },
      "connections.connect": { outcome: "committed", value: { id: "src-1", displayName: "project" } },
    },
    calls,
  );
  return (name, input, signal) => {
    if (name === folderOperation.name) {
      const request = graphRow.parse(input);
      const { path } = request;
      assert.ok(path === undefined || typeof path === "string");
      calls.push({ op: name, input: request });
      return Promise.resolve(folderReply(path));
    }
    return base(name, input, signal);
  };
}

function makeContext(invoke: UiComponentContext["invoke"], withFolders: boolean): UiComponentContext {
  const base = makeAutomationsContext(["onboarding"], invoke);
  return {
    ...base,
    component: (id: string) =>
      id === "ui.dialog" || id === "ui.form-actions" || id === "ui.radio-group" ? pickerLookup(id) : base.component(id),
    operations: withFolders ? [...base.operations, folderOperation] : base.operations,
  };
}

async function mountStep(invoke: UiComponentContext["invoke"], withFolders: boolean): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("main"));
  await SharedReact.act(async () => {
    host.append(mountReactComponent(SourceStep, makeContext(invoke, withFolders)));
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
  return host;
}

async function clickFolderItem(label: string): Promise<void> {
  const items = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="source-folder-item"]')];
  const item = items.find((candidate) => candidate.textContent.trim().startsWith(label));
  assert.ok(item, `Missing folder item: ${label}`);
  await SharedReact.act(async () => {
    item.click();
    await Promise.resolve();
  });
  await flush();
}

async function selectSourceType(host: HTMLElement, label: RegExp): Promise<void> {
  const radio = [...host.querySelectorAll<HTMLButtonElement>("button")].find((el) => label.test(el.textContent));
  assert.ok(radio, `Missing radio option: ${String(label)}`);
  await SharedReact.act(async () => {
    radio.click();
    await Promise.resolve();
  });
  await flush();
}

void test("onboarding local folder step opens server folder picker, sets path and clears field error", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountStep(makeInvoke(calls), true);
  try {
    const input = host.querySelector<HTMLInputElement>('[data-testid="onboarding-source-location"]');
    assert.ok(input);
    await clickButton(host, /^Verify and connect$/);
    await flush();
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.match(host.textContent, /Enter a path or URL\./);

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="source-folder-picker-trigger"]');
    assert.ok(trigger);
    await clickButton(host, /^Choose folder…$/);
    await flush();
    assert.ok(calls.some((call) => call.op === folderOperation.name && JSON.stringify(call.input) === "{}"));
    assert.ok(document.querySelector('[data-testid="source-folder-picker"]'));

    await clickFolderItem("/srv/sources");
    await clickFolderItem("project");
    await clickButton(document.body, /^Choose this folder$/);
    await flush();

    assert.equal(input.value, "/srv/sources/project");
    assert.notEqual(input.getAttribute("aria-invalid"), "true");
    assert.doesNotMatch(host.textContent, /Enter a path or URL\./);
    assert.equal(document.querySelector('[data-testid="source-folder-picker"]'), null);

    await setInputValue(input, "/srv/sources/manual");
    await flush();
    await clickButton(host, /^Choose folder…$/);
    await flush();
    await clickButton(document.body, /^Cancel$/);
    await flush();
    assert.equal(input.value, "/srv/sources/manual");
  } finally {
    host.remove();
  }
});

void test("onboarding hides folder picker for remote git source type and without operation", async () => {
  const calls: AutomationCall[] = [];
  const withPicker = await mountStep(makeInvoke(calls), true);
  try {
    assert.ok(withPicker.querySelector('[data-testid="source-folder-picker-trigger"]'));
    await selectSourceType(withPicker, /Git repository/);
    assert.equal(withPicker.querySelector('[data-testid="source-folder-picker-trigger"]'), null);
    const input = withPicker.querySelector<HTMLInputElement>('[data-testid="onboarding-source-location"]');
    assert.ok(input);
    assert.equal(input.placeholder, "https://example.org/team/repo.git");
    await setInputValue(input, "https://github.com/example/repo.git");
    await flush();
    assert.equal(input.value, "https://github.com/example/repo.git");
    await selectSourceType(withPicker, /Local folder/);
    assert.ok(withPicker.querySelector('[data-testid="source-folder-picker-trigger"]'));
  } finally {
    withPicker.remove();
  }

  const withoutPicker = await mountStep(makeInvoke(calls), false);
  try {
    assert.equal(withoutPicker.querySelector('[data-testid="source-folder-picker-trigger"]'), null);
  } finally {
    withoutPicker.remove();
  }
});

void test("parseServerFolderListing normalizes missing and malformed entries", () => {
  assert.deepEqual(parseServerFolderListing(null), { path: null, parent: null, items: [] });
  assert.deepEqual(
    parseServerFolderListing({
      path: "/srv",
      parent: null,
      roots: ["/srv", 42],
      items: [
        { name: "repo", path: "/srv/repo", git: true },
        { name: "docs", path: "/srv/docs" },
        { name: "broken" },
        null,
      ],
    }),
    {
      path: "/srv",
      parent: null,
      roots: ["/srv"],
      items: [
        { name: "repo", path: "/srv/repo", git: true },
        { name: "docs", path: "/srv/docs" },
      ],
    },
  );
});

void test("onboarding connect submits optional name and renders FillOffer summary card", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountStep(makeInvoke(calls), true);
  try {
    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="onboarding-source-name"]');
    const locInput = host.querySelector<HTMLInputElement>('[data-testid="onboarding-source-location"]');
    assert.ok(nameInput);
    assert.ok(locInput);
    await setInputValue(nameInput, "Knowledge base");
    await setInputValue(locInput, "/srv/sources/notes");
    await clickButton(host, /^Verify and connect$/);
    await flush();
    const connectCall = calls.find((c) => c.op === connectOperation.name);
    assert.deepEqual(connectCall?.input, {
      type: "source.worktree",
      location: "/srv/sources/notes",
      name: "Knowledge base",
    });
    assert.match(host.textContent, /Fill this workspace\?/);
    assert.match(host.textContent, /Knowledge base/);
    assert.match(host.textContent, /Connected/);
    assert.match(host.textContent, /Local folder/);
    assert.match(host.textContent, /\/srv\/sources\/notes/);
  } finally {
    host.remove();
  }
});

void test("createServerFolderPickerController preserves previous listing on navigation error and resets on close", async () => {
  const rootListing = {
    path: "/srv",
    parent: null,
    roots: ["/srv"],
    items: [{ name: "notes", path: "/srv/notes" }],
  };
  const signals: AbortSignal[] = [];
  const invoke: UiComponentContext["invoke"] = (_op, input, signal) => {
    signals.push(signal);
    const req = input as { path?: string };
    if (req.path === "/srv/forbidden")
      return Promise.reject(Object.assign(new Error("forbidden"), { code: "source_root_not_allowed" }));
    return Promise.resolve(rootListing);
  };
  const controller = createServerFolderPickerController({
    context: { invoke, signal: new AbortController().signal },
    formatError: (code) => code ?? "folders-error",
  });
  controller.setOpen(true);
  assert.equal(controller.getSnapshot().busy, true);
  await flush();
  assert.deepEqual(controller.getSnapshot().listing, rootListing);
  assert.equal(controller.getSnapshot().error, undefined);
  assert.equal(controller.getSnapshot().busy, false);

  controller.setPath("/srv/forbidden");
  assert.equal(controller.getSnapshot().busy, true);
  assert.deepEqual(controller.getSnapshot().listing, rootListing);
  await flush();
  assert.deepEqual(controller.getSnapshot().listing, rootListing);
  assert.equal(controller.getSnapshot().error, "source_root_not_allowed");
  assert.equal(controller.getSnapshot().busy, false);

  controller.setOpen(false);
  assert.equal(controller.getSnapshot().listing, undefined);
  assert.equal(controller.getSnapshot().error, undefined);
  assert.equal(controller.getSnapshot().path, undefined);
  assert.ok(signals.length >= 2);
});
