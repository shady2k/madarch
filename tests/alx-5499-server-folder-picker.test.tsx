import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UiComponentContext,
  UiReactComponentProps,
  UiServerFolderPickerListing,
  UiServerFolderPickerProps,
} from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { folderCrumbs } from "../plugins/ui/server-folder-picker/src/crumbs.ts";
import { folderEntries } from "../plugins/ui/server-folder-picker/src/entries.ts";
import { FolderNav } from "../plugins/ui/server-folder-picker/src/folder-nav.tsx";
import type { PickerState } from "../plugins/ui/server-folder-picker/src/state.ts";
import Button from "../plugins/ui/button/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.button", { render: Button, framework: "react" as const }],
    ["ui.breadcrumb", { render: Breadcrumb, framework: "react" as const }],
  ]),
);

function contextFor(props: UiServerFolderPickerProps): UiComponentContext {
  return {
    instanceId: "server-folder-picker-test",
    componentId: "ui.server-folder-picker",
    props: { ...props },
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
  };
}

function NavHarness({ context, props }: UiReactComponentProps<UiServerFolderPickerProps>) {
  const pickerProps = props as UiServerFolderPickerProps;
  const state: PickerState = {
    showHidden: false,
    hiddenCount: 1,
    visible: [],
    onToggleHidden: () => undefined,
  };
  return <FolderNav context={context} props={pickerProps} state={state} />;
}

async function renderNav(props: UiServerFolderPickerProps): Promise<HTMLElement> {
  const context = contextFor(props);
  let host: HTMLElement | undefined;
  await SharedReact.act(async () => {
    host = mountReactComponent(NavHarness as never, context);
    await Promise.resolve();
  });
  assert.ok(host);
  return host;
}

function labels(items: ReturnType<typeof folderCrumbs>): string[] {
  return items.map((item) => item.label);
}

void test("server folder crumbs keep a single slash when the allowed root is filesystem root", () => {
  const targets: Array<string | undefined> = [];
  const rooted = folderCrumbs({ path: "/home", parent: "/", roots: ["/"], items: [] }, "Roots", (path) => {
    targets.push(path);
  });
  assert.deepEqual(labels(rooted), ["Roots", "home"]);
  rooted[0]?.onSelect?.();
  assert.deepEqual(targets, [undefined]);
  assert.equal(rooted[1]?.onSelect, undefined);
});

void test("server folder crumbs include a clickable root crumb for unrestricted paths", () => {
  const targets: Array<string | undefined> = [];
  const unrestricted = folderCrumbs({ path: "/home/dev", parent: "/home", roots: [], items: [] }, "Roots", (path) => {
    targets.push(path);
  });
  assert.deepEqual(labels(unrestricted), ["/", "home", "dev"]);
  unrestricted[0]?.onSelect?.();
  unrestricted[1]?.onSelect?.();
  assert.deepEqual(targets, ["/", "/home"]);
  assert.equal(unrestricted[2]?.onSelect, undefined);
});

void test("server folder crumbs render only the root label at filesystem root", () => {
  const root = folderCrumbs({ path: "/", parent: null, roots: [], items: [] }, "Roots", () => undefined);
  assert.deepEqual(root, [{ label: "/" }]);
});

void test("server folder entries list regular folders before hidden ones", () => {
  const items = [
    { name: ".config", path: "/home/.config" },
    { name: "work", path: "/home/work" },
    { name: ".git", path: "/home/.git" },
  ];
  assert.deepEqual(
    folderEntries(items, false).visible.map((item) => item.name),
    ["work"],
  );
  assert.equal(folderEntries(items, false).hiddenCount, 2);
  assert.deepEqual(
    folderEntries(items, true).visible.map((item) => item.name),
    ["work", ".config", ".git"],
  );
});

void test("folder crumbs render a single slash after the filesystem root crumb", async () => {
  const listing: UiServerFolderPickerListing = {
    path: "/home/dev/repos",
    parent: "/home/dev",
    roots: [],
    items: [],
  };
  const host = await renderNav({
    open: true,
    onOpenChange: () => undefined,
    onPath: () => undefined,
    onSelect: () => undefined,
    listing,
  });
  const trail = host.querySelector(".ui-breadcrumb");
  assert.ok(trail);
  assert.equal(trail.textContent, "/home/dev/repos");
  assert.equal(trail.textContent.includes("//"), false);
  const separators = [...trail.querySelectorAll('li[role="presentation"]')].map((item) => item.textContent);
  assert.deepEqual(separators, ["/", "/"]);
  host.remove();
});

void test("folder nav shows up button first when parent exists and hidden toggle at root", async () => {
  const listing: UiServerFolderPickerListing = {
    path: "/srv/sources/project",
    parent: "/srv/sources",
    roots: ["/srv/sources"],
    items: [],
  };
  const props: UiServerFolderPickerProps = {
    open: true,
    onOpenChange: () => undefined,
    onPath: () => undefined,
    onSelect: () => undefined,
    listing,
  };
  const host = await renderNav(props);
  const nav = host.querySelector(".sf-nav");
  assert.ok(nav);
  assert.equal(nav.firstElementChild?.getAttribute("data-testid"), "source-folder-up");
  assert.ok(host.querySelector('[data-testid="source-folder-hidden-toggle"]'));
  assert.ok(host.querySelector(".ui-breadcrumb"));
  host.remove();

  const rootHost = await renderNav({
    ...props,
    listing: { path: "/", parent: null, roots: [], items: [] },
  });
  assert.equal(rootHost.querySelector('[data-testid="source-folder-up"]'), null);
  assert.ok(rootHost.querySelector('[data-testid="source-folder-hidden-toggle"]'));
  rootHost.remove();
});

void test("folder nav hidden toggle click fires state callback", async () => {
  let toggled = 0;
  const state: PickerState = {
    showHidden: false,
    hiddenCount: 1,
    visible: [],
    onToggleHidden: () => {
      toggled += 1;
    },
  };
  const listing: UiServerFolderPickerListing = { path: "/", parent: null, roots: [], items: [] };
  const props: UiServerFolderPickerProps = {
    open: true,
    onOpenChange: () => undefined,
    onPath: () => undefined,
    onSelect: () => undefined,
    listing,
  };
  function ToggleHarness({ context, props: pickerProps }: UiReactComponentProps<UiServerFolderPickerProps>) {
    return <FolderNav context={context} props={pickerProps as UiServerFolderPickerProps} state={state} />;
  }
  let host: HTMLElement | undefined;
  await SharedReact.act(async () => {
    host = mountReactComponent(ToggleHarness as never, contextFor(props));
    await Promise.resolve();
  });
  assert.ok(host);
  const button = host.querySelector<HTMLButtonElement>('[data-testid="source-folder-hidden-toggle"]');
  assert.ok(button);
  await SharedReact.act(async () => {
    button.click();
    await Promise.resolve();
  });
  assert.equal(toggled, 1);
  host.remove();
});
