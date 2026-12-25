import { network } from "@madarch/contract-network";
import type { Plugin } from "@madarch/plugin-api";
import { createNetworkGateway } from "./gateway.ts";
import type { NetworkGatewayOptions } from "./policy.ts";

export function createNetwork(options: NetworkGatewayOptions = {}): Plugin {
  return {
    manifest: { version: "0.1.0", id: "network", requires: [], provides: [network] },
    setup(ctx) {
      ctx.provide(network, createNetworkGateway(options, ctx.log));
    },
  };
}
