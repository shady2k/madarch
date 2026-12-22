import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type OperationProvider, type OperationSpec } from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { handler } from "../plugins/interface/web/src/http.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";

const origin = "http://fixture.invalid";
const token: ServiceToken<OperationProvider> = { name: "notes.operations", version: "1.0.0" };
const owner = "fixture-notes";

export async function extensionHttpFixture(run: OperationSpec["handler"]) {
  let granted = true;
  const access = new AbortController();
  const provider = notesProvider(run);
  const host = {
    current: () => ({
      principal: { id: "fixture" },
      workspaceId: "fixture",
      revision: granted ? "1" : "2",
      permissions: granted ? ["notes.list"] : [],
      signal: access.signal,
      opaque: undefined,
    }),
    subscribe: () => () => {},
  };
  const opPlugin = createOperations({ host, providers: [{ owner, token, prefix: "notes" }] });
  const grants = { [owner]: { provide: [token.name] }, operations: { read: [token.name], provide: [operations.name] } };
  const kernel = createKernel({ plugins: [provider, opPlugin], grants });
  await kernel.start();
  return {
    revoke: () => {
      granted = false;
    },
    stop: () => kernel.stop(),
    request: (path: string, init?: RequestInit) => kernel.use(operations, (ops) => requestThrough(ops, path, init)),
  };
}

function requestThrough(
  ops: import("../packages/contracts/operations/src/index.ts").Operations,
  path: string,
  init?: RequestInit,
) {
  const ui = uiAssets(() => [], [], undefined, 0);
  const host = { health: () => ({ ready: true, live: true }), port: 0, plugins: () => [] };
  const handle = handler(host, { html: new Blob(), javascript: new Blob(), platform: new Map() }, ops, origin, ui);
  const headers = new Headers(init?.headers);
  headers.set("host", new URL(origin).host);
  return handle(new Request(new URL(path, origin), { ...init, headers }));
}

function notesProvider(run: OperationSpec["handler"]): Plugin {
  return {
    manifest: { id: owner, requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, {
        owner,
        prefix: "notes",
        operations: [
          {
            name: "notes.list",
            permission: "notes.list",
            description: "Notes",
            mode: "read",
            inputSchema: { parse: (value) => value },
            handler: run,
          },
        ],
      });
    },
  };
}
