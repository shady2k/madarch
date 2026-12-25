import "./dom.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { idSchema } from "../plugins/platform/automation-operations/src/automation.operation-schemas.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";

import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createSidebar, sidebarUi } from "../plugins/nav/sidebar/src/index.ts";
import { createPageObject, pageObjectUi } from "../plugins/page/object/src/index.ts";
import { createCollectionView, collectionViewUi } from "../plugins/ui/collection-view/src/index.ts";
import { createRelations, relationsUi } from "../plugins/ui/relations/src/index.ts";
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
      inputSchema: emptySchema,
      optionalInput: true,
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
      inputSchema: idSchema,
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
      inputSchema: emptySchema,
      optionalInput: true,
      handler: () => Promise.resolve(null),
    },
  ],
};
function samplePlugin(operations: OperationProvider["operations"]): Plugin {
  return {
    manifest: { version: "2.4.0", id: "sample", requires: [], provides: [provider] },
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
    [pageObjectUi, createPageObject()],
    [collectionViewUi, createCollectionView()],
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
    ...Object.fromEntries(tokens.map((token) => [token.name, { read: [], provide: [token] }])),
    sample: { read: [], provide: [provider] },
    operations: { read: [provider], provide: [{ name: "operations", version: "1.0.0" }] },
    web: { read: [{ name: "operations", version: "1.0.0" }, ...tokens], provide: [] },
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
    validator: createContractValidator(),
    providers: [{ token: provider, owner: "sample", prefix: "sample" }],
  });
}
