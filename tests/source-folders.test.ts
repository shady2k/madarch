import "./dom.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { test } from "node:test";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { Connections } from "../plugins/page/sources/src/connections.tsx";
import { localSourceFolders, localSourcePolicy } from "../plugins/source/git/src/index.ts";
import type { SourceFolderListing } from "../plugins/source/git/src/connection.ts";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import {
  clickButton,
  flush,
  makeContext as makeAutomationsContext,
  repliesInvoke,
  setInputValue,
} from "./automations-workflow-harness.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function rejectsWithCode<T>(run: Promise<T>, code: string): Promise<void> {
  await assert.rejects(run, (error: Error & { code?: string }) => {
    assert.equal(error.code, code);
    return true;
  });
}

async function verifyLocalPolicy(root: string, inside: string): Promise<void> {
  const policy = localSourcePolicy([root]);
  const canonicalInside = realpathSync(inside);
  assert.equal(await policy(inside), canonicalInside);
  await rejectsWithCode(policy(join(inside, "missing")), "source_location_unavailable");
  await rejectsWithCode(policy(join(root, "escape")), "source_root_not_allowed");
  await rejectsWithCode(policy(join(inside, "..", "..", "outside")), "source_root_not_allowed");
}

async function verifyFolderListing(root: string, inside: string): Promise<void> {
  const canonicalRoot = realpathSync(root);
  const canonicalInside = realpathSync(inside);
  const folders = localSourceFolders([root]);
  const roots = await folders();
  assert.equal(roots.path, null);
  assert.equal(roots.parent, null);
  assert.deepEqual(roots.items, [{ name: canonicalRoot, path: canonicalRoot }]);
  const listing = await folders(root);
  assert.equal(listing.path, canonicalRoot);
  assert.equal(listing.parent, null);
  assert.deepEqual(
    listing.items.map((item) => item.name),
    ["inside", "safe-link"],
  );
  await rejectsWithCode(folders(join(root, "escape")), "source_root_not_allowed");
  await rejectsWithCode(folders(join(root, "missing")), "source_location_unavailable");
  const nested = await folders(inside);
  assert.equal(nested.path, canonicalInside);
  assert.equal(nested.parent, canonicalRoot);
  assert.deepEqual(nested.items, [{ name: "nested", path: join(canonicalInside, "nested") }]);
}

void test("local source folder listing without configured roots opens home and accepts readable folders", async () => {
  const base = mkdtempSync(join(tmpdir(), "madarch-source-unrestricted-"));
  const child = join(base, "child");
  const sibling = join(base, "sibling");
  const file = join(base, "file.txt");
  mkdirSync(child);
  mkdirSync(sibling);
  writeFileSync(file, "fixture");
  try {
    const folders = localSourceFolders([]);
    const home = realpathSync(homedir());
    const initial = await folders();
    assert.equal(initial.path, home);
    assert.equal(initial.parent, home === parse(home).root ? null : dirname(home));
    assert.deepEqual(initial.roots, []);
    assert.equal(await localSourcePolicy([])(base), realpathSync(base));
    const canonicalBase = realpathSync(base);
    const listing = await folders(base);
    assert.equal(listing.path, canonicalBase);
    assert.equal(listing.parent, dirname(canonicalBase));
    assert.deepEqual(listing.roots, []);
    assert.deepEqual(
      listing.items.map((item) => item.name),
      ["child", "sibling"],
    );
    const nested = await folders(child);
    assert.equal(nested.path, realpathSync(child));
    assert.equal(nested.parent, canonicalBase);
    assert.deepEqual(nested.items, []);
    const root = parse(canonicalBase).root;
    const rootListing = await folders(root);
    assert.equal(rootListing.path, root);
    assert.equal(rootListing.parent, null);
    await rejectsWithCode(folders(join(canonicalBase, "missing")), "source_location_unavailable");
    await rejectsWithCode(folders(file), "source_location_unavailable");
    await rejectsWithCode(folders("relative/path"), "source_absolute_path_required");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

void test("local source policy and folder listing stay inside allowed canonical roots", async () => {
  const base = mkdtempSync(join(tmpdir(), "madarch-source-policy-"));
  const root = join(base, "root");
  const inside = join(root, "inside");
  const outside = join(base, "outside");
  mkdirSync(join(inside, "nested"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(root, "escape"));
  symlinkSync(inside, join(root, "safe-link"));
  try {
    await verifyLocalPolicy(root, inside);
    await verifyFolderListing(root, inside);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const pickerLookup = createComponentLookup(
  new Map([
    ["ui.dialog", { render: Dialog, framework: "react" as const }],
    ["ui.form-actions", { render: Form, framework: "react" as const }],
  ]),
);

const folderOperation = { name: "connections.folders", owner: "connections", description: "List source folders" };
type FolderInput = { path?: string };

function folderReply({ path }: FolderInput): SourceFolderListing {
  const roots = ["/srv/sources"];
  if (path === undefined) {
    return { path: null, parent: null, roots, items: [{ name: "/srv/sources", path: "/srv/sources" }] };
  }
  if (path === "/srv/sources") {
    return {
      path,
      parent: null,
      roots,
      items: [{ name: "project", path: "/srv/sources/project" }],
    };
  }
  return { path: "/srv/sources/project", parent: "/srv/sources", roots, items: [] };
}

function pickerInvoke(calls: GraphRow[]): UiComponentContext["invoke"] {
  const base = repliesInvoke({
    "connections.list": { items: [] },
    "connections.types": {
      items: [
        {
          id: "source.worktree",
          displayNames: { en: "Local folder", ru: "Локальная папка" },
          locationLabels: { en: "Folder path", ru: "Путь к папке" },
        },
      ],
    },
  });
  return (name, input, signal) => {
    if (name === folderOperation.name) {
      const request = graphRow.parse(input);
      const { path } = request;
      assert.ok(path === undefined || typeof path === "string");
      calls.push(request);
      return Promise.resolve(folderReply(path === undefined ? {} : { path }));
    }
    return base(name, input, signal);
  };
}

function pickerContext(invoke: UiComponentContext["invoke"]): UiComponentContext {
  const base = makeAutomationsContext(["sources"], invoke);
  return {
    ...base,
    component: (id: string) => (id === "ui.dialog" || id === "ui.form-actions" ? pickerLookup(id) : base.component(id)),
    operations: [
      ...base.operations,
      { name: "connections.connect", owner: "connections", description: "Connect source" },
      { name: "connections.remove", owner: "connections", description: "Disconnect source" },
      folderOperation,
    ],
  };
}

async function mountSources(invoke: UiComponentContext["invoke"]): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("main"));
  await SharedReact.act(async () => {
    host.append(mountReactComponent(Connections, pickerContext(invoke)));
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
  return host;
}

async function openFolderPicker(host: HTMLElement, calls: GraphRow[]): Promise<void> {
  await clickButton(host, /^Connect source$/);
  await flush();
  const input = host.querySelector<HTMLInputElement>('[data-testid="source-location"]');
  assert.ok(input);
  assert.equal(input.placeholder, "/srv/sources/project");
  assert.match(host.textContent, /absolute server path/i);
  assert.match(host.textContent, /Choose folder…/);
  await clickButton(host, /^Choose folder…$/);
  await flush();
  assert.ok(calls.some((call) => Object.keys(call).length === 0));
}

async function clickFolderItem(label: string): Promise<void> {
  const items = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="source-folder-item"]')];
  const item = items.find((candidate) => candidate.textContent === label);
  assert.ok(item, `Missing folder item: ${label}`);
  await SharedReact.act(async () => {
    item.click();
    await Promise.resolve();
  });
  await flush();
}

async function selectProjectFolder(host: HTMLElement): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[data-testid="source-location"]');
  assert.ok(input);
  await clickFolderItem("/srv/sources");
  await clickFolderItem("project");
  await clickButton(document.body, /^Choose this folder$/);
  await flush();
  assert.equal(input.value, "/srv/sources/project");
  assert.equal(document.querySelector('[data-testid="source-folder-picker"]'), null);
}

async function cancelPreservesLocation(host: HTMLElement): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[data-testid="source-location"]');
  assert.ok(input);
  await setInputValue(input, "/srv/sources/manual");
  await flush();
  await clickButton(host, /^Choose folder…$/);
  await flush();
  await clickButton(document.body, /^Cancel$/);
  await flush();
  assert.equal(input.value, "/srv/sources/manual");
  assert.equal(document.querySelector('[data-testid="source-folder-picker"]'), null);
}

void test("source form offers server folder picker, applies selection and preserves input on cancel", async () => {
  const calls: GraphRow[] = [];
  const host = await mountSources(pickerInvoke(calls));
  try {
    await openFolderPicker(host, calls);
    await selectProjectFolder(host);
    await cancelPreservesLocation(host);
  } finally {
    host.remove();
  }
});
