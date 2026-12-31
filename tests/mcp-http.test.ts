import { afterAll, beforeAll, expect, test } from "bun:test";
import { PublicOperationError, type Operations } from "../packages/contracts/operations/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";

const kernel = createKernel({ plugins: [createMcp()], grants: { mcp: { read: [], provide: [mcp] } } });
beforeAll(() => kernel.start());
afterAll(() => kernel.stop());
const handle = (request: Request, ops: Operations) => kernel.use(mcp, ({ http }) => http.handle(request, ops));

const headers = { accept: "application/json, text/event-stream", "content-type": "application/json" };
const request = (method: string, params?: object) =>
  new Request("https://example.test/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
const operations = (names: readonly string[]): Operations => ({
  list: () => names,
  describe: (name) =>
    names.includes(name)
      ? { name, owner: "graph", description: name, inputSchema: { type: "object", additionalProperties: false } }
      : undefined,
  invoke: (name) => (names.includes(name) ? Promise.resolve({ name }) : Promise.reject(new Error("Not available"))),
});

test("stateless MCP negotiates without issuing a session ID", async () => {
  const reply = await handle(
    request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    }),
    operations([]),
  );
  expect(reply.status).toBe(200);
  expect(reply.headers.get("mcp-session-id")).toBeNull();
  expect(await reply.json()).toMatchObject({ result: { serverInfo: { name: "madarch-mcp" } } });
});

test("list and call use the operations supplied for each request", async () => {
  const list = async (names: readonly string[]) => {
    const res = await handle(request("tools/list"), operations(names));
    const payload = (await res.json()) as { result: { tools: { name: string }[] } };
    return payload.result.tools.map(({ name }) => name);
  };
  const [allowed, denied] = await Promise.all([list(["graph.schema", "graph.types"]), list([])]);
  expect(allowed).toContain("graph.schema");
  expect(denied).not.toContain("graph.schema");
  expect(allowed).toContain("madarch_types");
  expect(denied).not.toContain("madarch_types");
  const call = (ops: Operations) => handle(request("tools/call", { name: "graph.schema" }), ops);
  expect(await (await call(operations(["graph.schema"]))).json()).toMatchObject({
    result: { structuredContent: { name: "graph.schema" } },
  });
  expect(await (await call(operations([]))).json()).toMatchObject({ result: { isError: true } });
});

test("operations.describe rejects extra properties on tools/call", async () => {
  const ops: Operations = {
    list: () => ["graph.schema"],
    describe: (name) => (name === "graph.schema" ? { name, owner: "graph", description: "Graph schema" } : undefined),
    invoke: () => Promise.resolve({}),
  };
  const ok = await handle(
    request("tools/call", { name: "operations.describe", arguments: { name: "graph.schema" } }),
    ops,
  );
  expect(await ok.json()).toMatchObject({ result: { structuredContent: { name: "graph.schema" } } });
  const extra = await handle(
    request("tools/call", { name: "operations.describe", arguments: { name: "graph.schema", extra: 1 } }),
    ops,
  );
  expect(await extra.json()).toMatchObject({ result: { isError: true } });
});

test("rejects non-POST requests with 405", async () => {
  const reply = await handle(new Request("https://example.test/mcp"), operations([]));
  expect(reply.status).toBe(405);
  expect(reply.headers.get("allow")).toBe("POST");
});

test("operations.invoke advertises a closed envelope and delivers arbitrary JSON input unchanged", async () => {
  const names = ["example.read"];
  const ops = { ...operations(names), invoke: (_name: string, input: unknown) => Promise.resolve({ input }) };
  const list = await handle(request("tools/list"), ops);
  const { result } = (await list.json()) as { result: { tools: { name: string; inputSchema: unknown }[] } };
  expect(result.tools.find(({ name }) => name === "operations.invoke")?.inputSchema).toMatchObject({
    additionalProperties: false,
  });
  const call = async (args: object): Promise<unknown> =>
    (
      await handle(request("tools/call", { name: "operations.invoke", arguments: args }), ops)
    ).json() as Promise<unknown>;
  const input = [null, false, { "custom:key": [0, "x"] }];
  expect(await call({ name: "example.read", input })).toMatchObject({ result: { structuredContent: { input } } });
  expect(await call({ name: "example.read", input: null })).toMatchObject({
    result: { structuredContent: { input: {} } },
  });
  expect(await call({ name: "example.read", extra: 1 })).toMatchObject({ result: { isError: true } });
});

test("validation failures return concrete, safe field guidance through MCP", async () => {
  const issues = [
    {
      path: "$.requestId",
      code: "required",
      expected: "present",
      message: 'missing required field "requestId"',
      fix: 'add the required field "requestId"',
    },
    {
      path: '$["<field>"]',
      code: "additionalProperties",
      expected: "declared field",
      received: "unknown field",
      message: "unknown field",
      fix: "remove the unknown field or use a declared field",
    },
  ] as const;
  const ops: Operations = {
    list: () => ["use-case.create"],
    describe: () => undefined,
    invoke: () =>
      Promise.reject(
        new PublicOperationError("validation", 'Invalid input: missing required field "requestId"', issues),
      ),
  };
  const res = await handle(
    request("tools/call", { name: "operations.invoke", arguments: { name: "use-case.create", input: {} } }),
    ops,
  );
  const payload = (await res.json()) as { result: { isError: boolean; content: { text: string }[] } };
  expect(payload.result.isError).toBe(true);
  const text = payload.result.content[0]?.text ?? "";
  expect(text).toContain("Invalid input:");
  expect(text).toContain('missing required field "requestId"');
  expect(text).toContain('$.requestId (required): missing required field "requestId"; add the required field');
  expect(text).toContain("remove the unknown field or use a declared field");
  expect(text).not.toContain("password");
  expect(text).not.toMatch(/hunter2|secret-password/);
});
