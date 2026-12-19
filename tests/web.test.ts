import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";

const port = 17826;
const origin = `http://127.0.0.1:${String(port)}`;
const provider = { name: "sample.provider" } as const;
const sample: OperationProvider = {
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
        detail: { operation: "sample.show", idField: "id", inputField: "id" },
        fields: { Body: "markdown", Links: "links", Backlinks: "backlinks", History: "history", Source: "provenance" },
      },
      handler: () => Promise.resolve([{ id: "doc", Title: "Document" }]),
    },
    {
      name: "sample.show",
      permission: "read",
      description: "Read a document",
      inputSchema: { parse: (value) => value },
      handler: (input) => Promise.resolve({ input, Title: "Document", Body: "# Hello" }),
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
const runtime = createKernel({
  plugins: [
    {
      manifest: { id: "sample", requires: [], provides: [provider.name] },
      setup(ctx) {
        ctx.provide<OperationProvider>(provider, sample);
      },
    },
    createOperations({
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
    }),
    createWeb({ health: () => runtime.health(), plugins: () => [manifest], port }),
  ],
  grants: {
    sample: { read: [], provide: [provider.name] },
    operations: { read: [provider.name], provide: ["operations.v1"] },
    web: { read: ["operations.v1"], provide: [] },
  },
});
const manifest = { id: "sample", requires: [], provides: [provider.name] };

before(async () => runtime.start());
after(async () => runtime.stop());

const request = (path: string, options?: RequestInit) => fetch(origin + path, options);
const post = (name: string, headers = {}) =>
  request(`/api/operations/invoke?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke", ...headers },
    body: JSON.stringify({ id: "doc" }),
  });

void test("serves the browser and publishes kernel health and plugin contracts", async () => {
  assert.deepEqual(await (await request("/health")).json(), { live: true, ready: true });
  assert.deepEqual(await (await request("/api/plugins")).json(), [{ ...manifest, status: "active" }]);
  assert.match(await (await request("/")).text(), /src="\/web.js"/);
  assert.match((await request("/web.js")).headers.get("content-type") ?? "", /javascript/);
});

void test("gateway describes and invokes only visible operations", async () => {
  assert.deepEqual(await (await request("/api/operations")).json(), ["sample.list", "sample.show"]);
  const descriptor = await request("/api/operations/describe?name=sample.list");
  assert.deepEqual(await descriptor.json(), {
    name: "sample.list",
    owner: "sample",
    description: "List documents",
    collection: sample.operations[0]?.collection,
  });
  assert.equal((await request("/api/operations/describe?name=sample.hidden")).status, 404);
  assert.equal((await post("sample.hidden")).status, 404);
  assert.deepEqual(await (await post("sample.show")).json(), {
    value: { input: { id: "doc" }, Title: "Document", Body: "# Hello" },
  });
});

void test("invoke rejects foreign origins and non-JSON requests", async () => {
  assert.equal((await post("sample.show", { origin: "https://example.com" })).status, 403);
  assert.equal((await post("sample.show", { "content-type": "text/plain" })).status, 415);
  assert.equal((await request("/api/operations/invoke?name=sample.show")).status, 404);
});
