import type { FillProducer } from "@madarch/contract-fill";
import { operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { runAgent, type AgentRunner } from "./runner.ts";

export type { AgentRunner } from "./runner.ts";

export const fillAgent: ServiceToken<FillProducer> = { name: "fill.agent", version: "1.0.0" };

export function createFillAgent(runner: AgentRunner): Plugin {
  return {
    manifest: { id: "fill.agent", requires: [operations.name], provides: [fillAgent.name] },
    setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations");
      const producer: FillProducer = {
        id: "agent",
        name: "Agent gap fill",
        mode: "agent",
        coverage: "gaps",
        produces: "*",
        run: (input, context) => runAgent(ops, runner, input, context),
      };
      ctx.provide(fillAgent, producer);
    },
  };
}
