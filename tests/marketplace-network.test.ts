import assert from "node:assert/strict";
import { test } from "node:test";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import {
  NetworkError,
  network,
  type NetworkGateway,
  type NetworkRequest,
} from "../packages/contracts/network/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import { storageFixture } from "./storage-fixture.ts";

const emptyCatalog = { templates: [], plugins: [] } as const;
const encoder = new TextEncoder();

function gatewayPlugin(gateway: NetworkGateway): Plugin {
  return {
    manifest: { id: "network", requires: [], provides: [network.name] },
    setup(ctx) {
      ctx.provide(network, gateway);
    },
  };
}

function marketplaceKernel(networkPlugin: Plugin, url: string) {
  const storage = storageFixture();
  const marketplace = createMarketplace({
    pluginsRoot: "",
    files: storage.marketplaceFiles,
    builtin: emptyCatalog,
    initialSources: [{ id: "remote", url, label: "Remote" }],
  });
  return createKernel({
    plugins: [networkPlugin, storage.marketplaceStorage.plugin, marketplace.plugin],
    grants: {
      network: { provide: [network.name] },
      "marketplace-storage": { provide: ["marketplace.files"] },
      marketplace: {
        read: [network.name, "marketplace.files"],
        provide: [marketplaceCatalog.name, marketplaceOperations.name],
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
      (err: unknown) => err instanceof NetworkError && err.code === "SSRF_BLOCKED",
    );
  } finally {
    await kernel.stop();
  }
});
