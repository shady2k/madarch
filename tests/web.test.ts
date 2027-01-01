import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createWebFixture, sample } from "./web-fixture.ts";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import { createDescriptorsLoader } from "../plugins/interface/web/src/operations-client.ts";
import { spyOn } from "bun:test";

const port = 17826;
const origin = `http://127.0.0.1:${String(port)}`;
let availabilityReads = 0;
const { start, stop, enableCollection } = createWebFixture(port, false, undefined, () => {
  availabilityReads += 1;
});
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
    {
      id: "sample",
      version: "2.4.0",
      requires: [],
      provides: [{ name: "sample.provider", version: "1.0.0" }],
      status: "active",
    },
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
  assert.equal((await request("/api/operations/describe?name=sample.missing")).status, 404);
  assert.equal((await request("/api/operations/describe")).status, 404);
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

void test("loads all available operation descriptors in one request", async () => {
  await enableCollection();
  const names = ["sample.list", "sample.show"];
  const expected: GraphRow[] = [];
  for (const name of names) {
    const response = await request(`/api/operations/describe?name=${name}`);
    assert.equal(response.status, 200);
    expected.push(graphRow.parse(await response.json()));
  }

  const realFetch = globalThis.fetch;
  const fetchFromFixture = (...[path, init]: Parameters<typeof fetch>) => {
    assert.ok(typeof path === "string");
    return realFetch(new URL(path, origin), init);
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetchFromFixture, { preconnect: realFetch.preconnect }),
  );
  try {
    const readsBefore = availabilityReads;
    assert.deepEqual(await createDescriptorsLoader()(), expected);
    assert.equal(fetchSpy.mock.calls.length, 1);
    assert.equal(availabilityReads - readsBefore, 1);
  } finally {
    fetchSpy.mockRestore();
  }
});

void test("serves separately configured canonical slots and omits the disabled renderer", async () => {
  const entries = (await (await request("/api/ui")).json()) as UiContribution[];
  assert.deepEqual(
    entries.map(({ slot, componentId, pageId }) => `${slot}:${componentId ?? pageId ?? ""}`),
    [
      "component:nav.sidebar",
      "component:view.collection",
      "page:collection",
      "component:view.object",
      "component:view.relations",
      "renderer:",
    ],
  );
  assert.deepEqual(entries.find(({ slot }) => slot === "renderer")?.formats, ["markdown"]);
  for (const entry of entries) {
    if (entry.slot === "object-extension") continue;
    const { url } = entry;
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

void test(
  "web event stream stays connected past the HTTP idle timeout and sends a heartbeat",
  { timeout: 25000 },
  async () => {
    const ac = new AbortController();
    const deadline = setTimeout(() => {
      ac.abort();
    }, 22000);
    try {
      const res = await request("/api/ui/events", { signal: ac.signal });
      assert.equal(res.status, 200);
      const reader = res.body?.getReader();
      assert.ok(reader);
      const decoder = new TextDecoder();
      const ready = await reader.read();
      assert.equal(ready.done, false);
      let frames = decoder.decode(ready.value, { stream: true });
      while (!frames.includes(": keepalive\n\n")) {
        const chunk: Awaited<ReturnType<typeof reader.read>> = await reader.read();
        assert.equal(chunk.done, false, "event stream closed before its heartbeat");
        frames += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(frames, /^event: ready\n/);
    } finally {
      clearTimeout(deadline);
      ac.abort();
    }
  },
);
