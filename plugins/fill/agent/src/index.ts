import type { FillAgentProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { verifyEvidence } from "./evidence.ts";
import { buildAgentTask } from "./prompt.ts";
import { MAX_PROPOSALS_PER_TURN, MAX_PROPOSALS_TOTAL, parseProposal, parseResponse } from "./validate.ts";

export const fillAgent: ServiceToken<FillAgentProducer> = { name: "fill.agent", version: "1.0.0" };

export function createFillAgent(): Plugin {
  return {
    manifest: { id: "fill.agent", requires: [], provides: [fillAgent.name] },
    setup(ctx) {
      const producer: FillAgentProducer = Object.freeze<FillAgentProducer>({
        id: "agent",
        name: "Agent gap fill",
        mode: "agent",
        coverage: "gaps",
        produces: "*",
        maxProposalsPerTurn: MAX_PROPOSALS_PER_TURN,
        maxProposalsTotal: MAX_PROPOSALS_TOTAL,
        prepare: ({ inventory, contentLanguage }) => buildAgentTask(inventory, contentLanguage),
        parseResponse,
        parseProposal,
        verifyEvidence,
      });
      ctx.provide(fillAgent, producer);
    },
  };
}
