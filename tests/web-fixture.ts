import "../plugins/renderer/mermaid/src/dom-init.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";

import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createSidebar, sidebarUi } from "../plugins/nav/sidebar/src/index.ts";
import { createCollection, collectionUi } from "../plugins/view/collection/src/index.ts";
import { createObjectPage, objectPageUi } from "../plugins/view/object-page/src/index.ts";
import { createRelations, relationsUi } from "../plugins/view/relations/src/index.ts";
import { createMarkdown, markdownUi } from "../plugins/renderer/markdown/src/index.ts";
import { createMermaidUi, mermaidUi } from "../plugins/renderer/mermaid/src/index.ts";

const provider = { name: "sample.provider", version: "1.0.0" } as const;
export const sample: OperationProvider = {
  owner: "sample",
  prefix: "sample",
  operations: [
    {
      name: "sample.list",
      permission: "read",
      description: "List documents",
      inputSchema: { parse: (value) => value },
      collection: {
        space: "Workspace",
        label: "Documents",
        columns: ["Title"],
        detail: {
          operation: "sample.show",
          idField: "id",
          inputField: "id",
          entityField: "Entity",
          titleField: "Title",
          outgoingField: "Links",
          incomingField: "Backlinks",
        },
        fields: { Body: "markdown", Diagram: "mermaid" },
      },
      handler: () => Promise.resolve([{ id: "doc", Title: "Document" }]),
    },
    {
      name: "sample.show",
      permission: "read",
      description: "Read a document",
      inputSchema: { parse: (value) => value },
      handler: (input) =>
        Promise.resolve({
          input,
          Entity: {
            Title: "Document",
            Body: "# Hello",
            Diagram: "flowchart LR\nA --> B",
            Notes: "flowchart LR\nX --> Y",
          },
          Links: [],
          Backlinks: [{ id: "source", collection: "sample.list", label: "Source document", relation: "references" }],
        }),
    },
    {
      name: "sample.hidden",
      permission: "hidden",
      description: "Invisible",
      inputSchema: { parse: (value) => value },
      handler: () => Promise.resolve(null),
    },
  ],
};
function samplePlugin(operations: OperationProvider["operations"]): Plugin {
  return {
    manifest: { id: "sample", requires: [], provides: [provider.name] },
    setup(ctx) {
      ctx.provide<OperationProvider>(provider, { ...sample, operations });
    },
  };
}

function fixtureWebHost(
  port: number,
  health: () => ReturnType<ReturnType<typeof createKernel>["health"]>,
  localeOverlay?: string,
) {
  return { health, plugins: () => [samplePlugin([]).manifest], port, ...(localeOverlay ? { localeOverlay } : {}) };
}

export function createWebFixture(port: number, renderer = true, localeOverlay?: string, onAvailabilityRead = () => {}) {
  const contributions = [
    [sidebarUi, createSidebar()],
    [collectionUi, createCollection()],
    [objectPageUi, createObjectPage()],
    [relationsUi, createRelations()],
    [markdownUi, createMarkdown()],
    ...(renderer ? [[mermaidUi, createMermaidUi()] as const] : []),
  ] as const;
  const tokens = contributions.map(([token]) => token);
  let runtime: ReturnType<typeof createKernel>;
  const web = createWeb(
    fixtureWebHost(port, () => runtime.health(), localeOverlay),
    tokens,
  );
  const grants = {
    ...Object.fromEntries(tokens.map(({ name }) => [name, { read: [], provide: [name] }])),
    sample: { read: [], provide: [provider.name] },
    operations: { read: [provider.name], provide: ["operations"] },
    web: { read: ["operations", ...tokens.map(({ name }) => name)], provide: [] },
  };
  function compose(enabled: boolean) {
    const contents = enabled ? sample.operations : sample.operations.filter(({ name }) => name !== "sample.list");
    return createKernel({
      plugins: [samplePlugin(contents), sampleOperations(onAvailabilityRead), ...contributions.map(([, p]) => p), web],
      grants,
    });
  }
  runtime = compose(false);
  return {
    start: () => runtime.start(),
    stop: () => runtime.stop(),
    enableCollection: async () => {
      await runtime.stop();
      runtime = compose(true);
      await runtime.start();
    },
  };
}

function sampleOperations(onAvailabilityRead: () => void): Plugin {
  return createOperations({
    providerAvailability: () => {
      onAvailabilityRead();
      return () => true;
    },
    host: {
      current: () => ({
        principal: { id: "reader" },
        workspaceId: "space",
        revision: "1",
        permissions: ["read"],
        signal: new AbortController().signal,
        opaque: undefined,
      }),
      subscribe: () => () => {},
    },
    providers: [{ token: provider, owner: "sample", prefix: "sample" }],
  });
}
