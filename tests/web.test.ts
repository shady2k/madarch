import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createWebFixture, sample } from "./web-fixture.ts";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";

const port = 17826;
const origin = `http://127.0.0.1:${String(port)}`;
const { start, stop, enableCollection } = createWebFixture(port, false);
before(start);
after(stop);

const request = (path: string, options?: RequestInit) => fetch(origin + path, options);
const post = (name: string, headers = {}) =>
  request(`/api/operations/invoke?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke", ...headers },
    body: JSON.stringify({ id: "doc" }),
  });

void test("serves the browser and publishes kernel health and plugin contracts", async () => {
  assert.deepEqual(await (await request("/health")).json(), { live: true, ready: true });
  assert.deepEqual(await (await request("/api/plugins")).json(), [
    { id: "sample", requires: [], provides: ["sample.provider"], status: "active" },
  ]);
  const html = await (await request("/")).text();
  assert.match(html, /src="\/workspace.js"/);
  assert.doesNotMatch(html, /#operations|#plugins|id="tabs"/);
  assert.match((await request("/web.js")).headers.get("content-type") ?? "", /javascript/);
});

void test("makes collection metadata available from a newly configured provider without changing the shell", async () => {
  const source = await (await request("/web.js")).text();
  assert.deepEqual(await (await request("/api/operations")).json(), ["sample.show"]);
  await enableCollection();
  assert.equal(await (await request("/web.js")).text(), source);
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
  const detail = sample.operations.find(({ name }) => name === "sample.show");
  assert.ok(detail);
  assert.deepEqual(await (await post("sample.show")).json(), {
    value: await detail.handler(
      { id: "doc" },
      {
        principal: { id: "reader" },
        workspaceId: "space",
        revision: "1",
        opaque: undefined,
        signal: new AbortController().signal,
      },
    ),
  });
});

void test("serves separately configured canonical slots and omits the disabled renderer", async () => {
  const entries = (await (await request("/api/ui")).json()) as UiContribution[];
  assert.deepEqual(
    entries.map(({ slot, componentId, pageId }) => `${slot}:${componentId ?? pageId ?? ""}`),
    [
      "component.v1:nav.sidebar",
      "component.v1:view.collection",
      "page.v1:collection",
      "component.v1:view.object",
      "page.v1:object",
      "component.v1:view.relations",
      "renderer.v1:",
    ],
  );
  assert.deepEqual(entries.find(({ slot }) => slot === "renderer.v1")?.formats, ["markdown"]);
  for (const { url } of entries) {
    const module = await request(url);
    assert.equal(module.status, 200);
    assert.match(module.headers.get("content-type") ?? "", /javascript/);
  }
  assert.equal((await request("/ui/7.js")).status, 404);
});

void test("invoke rejects foreign origins and non-JSON requests", async () => {
  assert.equal((await post("sample.show", { origin: "https://example.com" })).status, 403);
  assert.equal((await post("sample.show", { "content-type": "text/plain" })).status, 415);
  assert.equal((await request("/api/operations/invoke?name=sample.show")).status, 404);
});
