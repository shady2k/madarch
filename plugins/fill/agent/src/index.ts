import type { FillAgentProducer, FillIntent, FillProblem } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { verifyEvidence } from "./evidence.ts";
import { buildAgentTask } from "./prompt.ts";
import { MAX_PROPOSALS_PER_TURN, MAX_PROPOSALS_TOTAL, parseProposal, parseResponse } from "./validate.ts";

export const fillAgent: ServiceToken<FillAgentProducer> = { name: "fill.agent", version: "1.0.0" };

const PRODUCER_ID = "agent";
const REJECT_MSG = "Rejected proposal without matching source evidence or installed owner";

type VerifyTurnInput = Parameters<FillAgentProducer["verifyTurn"]>[0];

async function verifyTurn(input: VerifyTurnInput) {
  const intents: FillIntent[] = [];
  const problems: FillProblem[] = [];
  const parsed = parseResponse(input.text);
  if (!parsed.ok) return { intents, problems: [{ producerId: PRODUCER_ID, message: `Invalid agent turn: ${parsed.error}` }] };
  if (
    parsed.proposals.length > MAX_PROPOSALS_PER_TURN ||
    input.existingIntents + parsed.proposals.length > MAX_PROPOSALS_TOTAL
  ) {
    return { intents, problems: [{ producerId: PRODUCER_ID, message: "Agent proposal limit reached" }] };
  }
  for (const raw of parsed.proposals) {
    input.signal.throwIfAborted();
    const prop = parseProposal(raw, input.allowedKinds);
    if (!prop) {
      problems.push({ producerId: PRODUCER_ID, message: REJECT_MSG });
      continue;
    }
    const { node, excerpt } = await input.readEvidence(prop.citation);
    const intent = await verifyEvidence(prop, node, excerpt, input.runInput, input.verifiedAt);
    if (intent) intents.push(intent);
    else problems.push({ producerId: PRODUCER_ID, message: REJECT_MSG });
  }
  if (parsed.status === "partial") problems.push({ producerId: PRODUCER_ID, message: "Agent reported unresolved gaps" });
  if (parsed.status !== "continue") return { intents, problems };
  const accepted = input.existingIntents + intents.length;
  const rejected = input.existingProblems + problems.length;
  return { intents, problems, nextMessage: JSON.stringify({ accepted, rejected }) };
}

export function createFillAgent(): Plugin {
  return {
    manifest: { id: "fill.agent", requires: [], provides: [fillAgent.name] },
    setup(ctx) {
      const producer: FillAgentProducer = Object.freeze<FillAgentProducer>({
        id: PRODUCER_ID,
        name: "Agent gap fill",
        mode: "agent",
        coverage: "gaps",
        produces: "*",
        prepare: ({ inventory, contentLanguage, toolDescriptions }) =>
          buildAgentTask(inventory, contentLanguage, toolDescriptions),
        verifyTurn,
      });
      ctx.provide(fillAgent, producer);
    },
  };
}
