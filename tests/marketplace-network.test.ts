import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import {
  marketplaceFiles,
  type MarketplaceFiles,
  type MarketplaceSourceRecord,
} from "../packages/contracts/marketplace-files/src/index.ts";
import {
  NetworkError,
  network,
  type NetworkGateway,
  type NetworkRequest,
} from "../packages/contracts/network/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";

const emptyCatalog = { templates: [], plugins: [] } as const;
const encoder = new TextEncoder();

function gatewayPlugin(gateway: NetworkGateway): Plugin {
  return {
    manifest: { version: "0.1.0", id: "network", requires: [], provides: [network] },
    setup(ctx) {
      ctx.provide(network, gateway);
    },
  };
}

function marketplaceKernel(networkPlugin: Plugin, url: string) {
  const storage = createMarketplaceStorage();
  const marketplace = createMarketplace({
    pluginsRoot: "",
    builtin: emptyCatalog,
    initialSources: [{ id: "remote", url, label: "Remote" }],
  });
  return createKernel({
    plugins: [networkPlugin, storage.plugin, marketplace.plugin],
    grants: {
      network: { provide: [network] },
      "marketplace-storage": { provide: [marketplaceFiles] },
      marketplace: {
        read: [network, { name: "marketplace.files", version: "1.0.0" }],
        provide: [marketplaceCatalog, marketplaceOperations],
      },
    },
  });
}

void test("marketplace loads external index through the network gateway", async () => {
  const requests: NetworkRequest[] = [];
  const body = encoder.encode(JSON.stringify({ plugins: [{ id: "remote-plugin", title: "Remote" }] }));
  const gateway: NetworkGateway = {
    request: (req) => {
      requests.push(req);
      return Promise.resolve({
        status: 200,
        url: req.url,
        headers: { "content-type": "application/json" },
        body,
        byteLength: body.byteLength,
        durationMs: 1,
        redirects: 0,
      });
    },
  };
  const kernel = marketplaceKernel(gatewayPlugin(gateway), "https://catalog.example/index.json");
  await kernel.start();
  try {
    const snapshot = await kernel.use(marketplaceCatalog, (catalog) => catalog.catalog(new AbortController().signal));
    assert.deepEqual(
      snapshot.plugins.map((item) => item.id),
      ["remote-plugin"],
    );
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.ok(request);
    assert.equal(request.url, "https://catalog.example/index.json");
    assert.equal(request.method, "GET");
    assert.ok(request.signal instanceof AbortSignal);
  } finally {
    await kernel.stop();
  }
});

void test("marketplace external index inherits network SSRF protection", async () => {
  const kernel = marketplaceKernel(createNetwork(), "https://127.0.0.1/index.json");
  await kernel.start();
  try {
    await assert.rejects(
      kernel.use(marketplaceCatalog, (catalog) => catalog.catalog(new AbortController().signal)),
      (err) => err instanceof NetworkError && err.code === "SSRF_BLOCKED",
    );
  } finally {
    await kernel.stop();
  }
});

function memoryMarketplaceFixture() {
  let records: MarketplaceSourceRecord[] = [{ id: "provider", url: "memory://index.json", label: "Provider" }];
  let reads = 0;
  let writes = 0;
  let dispose: (() => void | Promise<void>) | undefined;
  const files: MarketplaceFiles = {
    readSources: () => {
      reads++;
      return records;
    },
    writeSources: (_file, next) => {
      writes++;
      records = [...next];
    },
    readPackages: () => [],
    readLocalIndex: (url) =>
      url === "memory://index.json"
        ? { plugins: [{ id: "provider-plugin", title: "Provider plugin" }] }
        : { templates: [], plugins: [] },
  };
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "marketplace-storage", requires: [], provides: [marketplaceFiles] },
    setup(ctx) {
      dispose = ctx.provide(marketplaceFiles, files);
    },
  };
  return { provider, dispose: () => dispose, reads: () => reads, writes: () => writes, records: () => records };
}

function memoryMarketplaceKernel(provider: Plugin) {
  const marketplace = createMarketplace({
    pluginsRoot: "",
    builtin: emptyCatalog,
    sourcesFile: "/virtual/marketplace-sources.json",
  });
  return createKernel({
    plugins: [createNetwork(), provider, marketplace.plugin],
    grants: {
      network: { provide: [network] },
      "marketplace-storage": { provide: [marketplaceFiles] },
      marketplace: {
        read: [network, marketplaceFiles],
        provide: [marketplaceCatalog, marketplaceOperations],
      },
    },
  });
}

const addSource = defineEntityTestOperation("marketplace.add-source", graphRow);

function invokeAddSource(kernel: ReturnType<typeof createKernel>, input: GraphRow) {
  return kernel.use(marketplaceOperations, async (providerOps) => {
    const spec = providerOps.operations.find((op) => op.name === addSource.name);
    assert.ok(spec);
    const ctx: OperationContext = {
      principal: { id: "owner" },
      workspaceId: "",
      revision: "1",
      opaque: undefined,
      signal: new AbortController().signal,
    };
    const assertInput = createContractValidator().compile(spec.inputSchema);
    assertInput(input);
    if (spec.validate && !spec.validate(input)) throw new Error("Invalid input");
    return spec.handler(input, ctx);
  });
}

void test("marketplace reads and writes sources through marketplace.files", async () => {
  const memory = memoryMarketplaceFixture();
  const kernel = memoryMarketplaceKernel(memory.provider);
  await kernel.start();
  try {
    assert.equal(memory.reads(), 1);
    const service = await kernel.use(marketplaceCatalog, (catalog) => catalog);
    const snapshot = await service.catalog(new AbortController().signal);
    assert.deepEqual(
      snapshot.plugins.map((item) => item.id),
      ["provider-plugin"],
    );
    const result = await invokeAddSource(kernel, { id: "added", url: "memory://added.json" });
    assert.equal(memory.writes(), 1);
    assert.deepEqual(result, {
      outcome: "committed",
      value: {
        source: { id: "added", url: "memory://added.json", label: "added" },
        templates: 0,
        plugins: 0,
      },
    });
    assert.equal(memory.records().length, 2);
  } finally {
    await kernel.stop();
  }
});

void test("marketplace fails closed after marketplace.files revocation", async () => {
  const memory = memoryMarketplaceFixture();
  const kernel = memoryMarketplaceKernel(memory.provider);
  await kernel.start();
  const service = await kernel.use(marketplaceCatalog, (catalog) => catalog);
  try {
    const dispose = memory.dispose();
    assert.ok(dispose);
    await dispose();
    assert.equal(kernel.plugins().find(({ id }) => id === "marketplace")?.state, "pending");
    await assert.rejects(
      kernel.use(marketplaceCatalog, (catalog) => catalog.builtin()),
      /Kernel is not ready/,
    );
    assert.throws(() => service.builtin(), /Marketplace files storage unavailable/);
  } finally {
    await kernel.stop();
  }
  assert.throws(() => service.builtin(), /Marketplace files storage unavailable/);
  await assert.rejects(service.catalog(new AbortController().signal), /Marketplace files storage unavailable/);
});
void test("marketplace storage keeps marketplace-sources.json compatible and reads local indexes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-marketplace-storage-"));
  const file = path.join(dir, "marketplace-sources.json");
  const root = path.join(dir, "plugins");
  try {
    const { storage } = createMarketplaceStorage();
    assert.deepEqual(storage.readSources(file), []);
    const sources = [{ id: "team", url: "https://example.com/index.json", label: "Team" }];
    storage.writeSources(file, sources);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), sources);
    assert.deepEqual(storage.readSources(file), sources);
    fs.mkdirSync(path.join(root, "category", "demo"), { recursive: true });
    fs.writeFileSync(path.join(root, "category", "demo", "package.json"), '{"name":"@madarch/demo"}');
    assert.deepEqual(storage.readPackages(root), [
      { category: "category", dirName: "demo", manifest: { name: "@madarch/demo" } },
    ]);
    const index = path.join(dir, "index.json");
    fs.writeFileSync(index, '{"plugins":[]}');
    assert.deepEqual(storage.readLocalIndex(`file://${index}`), { plugins: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
