import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { uiPlugin, type UiPageDefinition, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createSpaceSwitcher, spaceSwitcherUi } from "../plugins/ui/space-switcher/src/index.ts";
import { createSearch, searchUi } from "../plugins/ui/search/src/index.ts";
import { createTabs, tabsUi } from "../plugins/ui/tabs/src/index.ts";
import { createProvenanceBadge, provenanceBadgeUi } from "../plugins/ui/provenance-badge/src/index.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME_PAGE: UiPageDefinition = {
  id: "home",
  title: "Workspace Home",
  nodes: [
    { componentId: "ui.space-switcher", instanceId: "space-top", props: { spaces: ["Core", "Docs"] } },
    { componentId: "ui.space-switcher", instanceId: "space-side", props: { spaces: ["Ops", "Data"] } },
    {
      componentId: "ui.tabs",
      instanceId: "main-tabs",
      props: {
        tabs: [
          { id: "overview", label: "Overview", path: ["home"] },
          { id: "ops", label: "Operations", path: ["operations"] },
        ],
      },
    },
    {
      componentId: "ui.search",
      instanceId: "search-entities",
      binding: { operation: "fixture.entities", select: "items" },
      props: { query: "kernel", placeholder: "Search entities" },
    },
    {
      componentId: "ui.search",
      instanceId: "search-glossary",
      binding: { operation: "fixture.glossary", select: "items" },
      props: { query: "provenance", placeholder: "Search glossary" },
    },
    {
      componentId: "ui.provenance-badge",
      instanceId: "badge-verified",
      props: {
        source: "git",
        commit: "53e09a87732da1687ec9f02639a39c05fd1cfb1e",
        verifiedAt: "2026-12-20T00:00:00Z",
        term: "Provenance",
        definition: "Verifiable origin and check timestamp of a fact.",
      },
    },
    { componentId: "ui.provenance-badge", instanceId: "badge-unknown", props: {} },
    {
      componentId: "ui.provenance-badge",
      instanceId: "badge-parts",
      props: {
        parts: [{ label: "Read from" }, { label: "src/db/schema.sql:12", href: "#source" }],
      },
    },
  ],
};

const homePageUi: UiToken = { name: "page.home", version: "1.0.0" };
const homePagePlugin = () => uiPlugin(homePageUi, { slot: "page", version: "1.0.0", pageId: "home", page: HOME_PAGE });

const DATA_OPS: OperationProvider = {
  owner: "fixture",
  prefix: "fixture",
  operations: [
    {
      name: "fixture.entities",
      permission: "read",
      description: "List entities",
      inputSchema: emptySchema,
      optionalInput: true,
      collection: { space: "Core", label: "Entities", columns: ["title"] },
      handler: () =>
        Promise.resolve({
          items: [
            { id: "e1", title: "Kernel Core", summary: "Microkernel runtime" },
            { id: "e2", title: "Web Gateway", summary: "HTTP shell" },
          ],
        }),
    },
    {
      name: "fixture.glossary",
      permission: "read",
      description: "List glossary",
      inputSchema: emptySchema,
      optionalInput: true,
      collection: { space: "Docs", label: "Glossary", columns: ["term"] },
      handler: () =>
        Promise.resolve({
          items: [
            {
              id: "g1",
              entityType: "glossary-term",
              term: "Provenance",
              definition: "Verifiable origin and check timestamp of a fact.",
            },
          ],
        }),
    },
    {
      name: "fixture.secret",
      permission: "admin",
      description: "Hidden list",
      inputSchema: emptySchema,
      optionalInput: true,
      handler: () => Promise.resolve({ items: [{ id: "s1", title: "Secret" }] }),
    },
  ],
};

export const ALT_SEARCH_MARKER = "ALT_SEARCH_PLUGIN_ACTIVE";

export function createAltSearchPlugin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-alt-search-"));
  const entry = path.join(dir, "browser.js");
  fs.writeFileSync(
    entry,
    `export default function altSearch(ctx) {
  const box = document.createElement("div");
  box.dataset.altSearch = "${ALT_SEARCH_MARKER}";
  box.textContent = "${ALT_SEARCH_MARKER}:" + (typeof ctx.props?.query === "string" ? ctx.props.query : "");
  return box;
}\n`,
  );
  const token: UiToken = { name: "ui.search.alt", version: "1.0.0" };
  return {
    token,
    plugin: uiPlugin(token, { slot: "component", version: "1.0.0", componentId: "ui.search", entry }),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function buildOpsPlugin(providerToken: { readonly name: string; readonly version: string }): Plugin {
  return createOperations({
    host: {
      current: () => ({
        principal: { id: "reader" },
        workspaceId: "ws",
        revision: "1",
        permissions: ["read"],
        signal: new AbortController().signal,
        opaque: undefined,
      }),
      subscribe: () => () => {},
    },
    validator: createContractValidator(),
    providers: [{ token: providerToken, owner: "fixture", prefix: "fixture" }],
  });
}

export function createUiServer(port: number, searchOverride?: { readonly token: UiToken; readonly plugin: Plugin }) {
  const providerToken = { name: "fixture.provider", version: "1.0.0" } as const;
  const providerPlugin: Plugin = {
    manifest: { version: "0.1.0", id: "fixture", requires: [], provides: [providerToken] },
    setup(ctx) {
      ctx.provide<OperationProvider>(providerToken, DATA_OPS);
    },
  };
  const entries = [
    [homePageUi, homePagePlugin()],
    [spaceSwitcherUi, createSpaceSwitcher()],
    [searchOverride?.token ?? searchUi, searchOverride?.plugin ?? createSearch()],
    [tabsUi, createTabs()],
    [provenanceBadgeUi, createProvenanceBadge()],
  ] as const;
  const tokens = entries.map(([token]) => token);
  const holder: { runtime?: ReturnType<typeof createKernel> } = {};
  const web = createWeb(
    { health: () => holder.runtime?.health() ?? { live: false, ready: false }, plugins: () => [], port },
    tokens,
  );
  const grants = {
    ...Object.fromEntries(tokens.map((token) => [token.name, { read: [], provide: [token] }])),
    fixture: { read: [], provide: [providerToken] },
    operations: { read: [providerToken], provide: [{ name: "operations", version: "1.0.0" }] },
    web: { read: [{ name: "operations", version: "1.0.0" }, ...tokens], provide: [] },
  };
  const runtime = createKernel({
    plugins: [providerPlugin, buildOpsPlugin(providerToken), ...entries.map(([, plugin]) => plugin), web],
    grants,
  });
  holder.runtime = runtime;
  return { start: () => runtime.start(), stop: () => runtime.stop() };
}
