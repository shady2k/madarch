import { network } from "@madarch/contract-network";
import type { Plugin } from "@madarch/plugin-api";
import { createNetworkGateway } from "./gateway.ts";
import type { NetworkGatewayOptions } from "./policy.ts";

export function createNetwork(options: NetworkGatewayOptions = {}): Plugin {
  return {
    manifest: { id: "network", requires: [], provides: [network.name] },
    setup(ctx) {
      ctx.provide(network, createNetworkGateway(options, ctx.log));
    },
  };
}
