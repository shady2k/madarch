import type { FillAgentProducer, FillIntent, FillProblem } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { verifyEvidence } from "./evidence.ts";
import { buildAgentTask } from "./prompt.ts";
import { MAX_PROPOSALS_PER_TURN, MAX_PROPOSALS_TOTAL, parseProposal, parseResponse } from "./validate.ts";

export const fillAgent: ServiceToken<FillAgentProducer> = { name: "fill.agent", version: "1.0.0" };

const PRODUCER_ID = "agent";
const REJECT_MSG = "Rejected proposal without matching source evidence or installed owner";

type VerifyTurnInput = Parameters<FillAgentProducer["verifyTurn"]>[0];

async function verifyProposal(input: VerifyTurnInput, raw: unknown): Promise<FillIntent | undefined> {
  input.signal.throwIfAborted();
  const prop = parseProposal(raw, input.allowedKinds);
  if (!prop) return undefined;
  const { node, excerpt } = await input.readEvidence(prop.citation);
  return verifyEvidence(prop, node, excerpt, input.runInput, input.verifiedAt);
}

async function verifyTurn(input: VerifyTurnInput) {
  const [intents, problems] = [[] as FillIntent[], [] as FillProblem[]];
  const parsed = parseResponse(input.text);
  if (!parsed.ok) return { intents, problems: [{ producerId: PRODUCER_ID, message: `Invalid agent turn: ${parsed.error}` }] };
  const over = parsed.proposals.length > MAX_PROPOSALS_PER_TURN || input.existingIntents + parsed.proposals.length > MAX_PROPOSALS_TOTAL;
  if (over) return { intents, problems: [{ producerId: PRODUCER_ID, message: "Agent proposal limit reached" }] };
  for (const raw of parsed.proposals) {
    const intent = await verifyProposal(input, raw);
    if (intent) intents.push(intent);
    else problems.push({ producerId: PRODUCER_ID, message: REJECT_MSG });
  }
  if (parsed.status === "partial") problems.push({ producerId: PRODUCER_ID, message: "Agent reported unresolved gaps" });
  if (parsed.status !== "continue") return { intents, problems };
  return {
    intents,
    problems,
    nextMessage: JSON.stringify({ accepted: input.existingIntents + intents.length, rejected: input.existingProblems + problems.length }),
  };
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
        prepare: ({ observed, schemas, contentLanguage, toolDescriptions }) => {
          const types = Array.isArray(observed.types) ? observed.types : [];
          const counts = new Map(
            types.map((v) => {
              const r = v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
              return [r.type, r.count] as const;
            }),
          );
          const kinds = schemas
            .filter(([k, , s]) => s.kind === k)
            .map(([kind, prefix, schema]) => ({ kind, schema, observedCount: counts.get(prefix) ?? 0 }));
          return buildAgentTask({ kinds, observed }, contentLanguage, toolDescriptions);
        },
        verifyTurn,
      });
      ctx.provide(fillAgent, producer);
    },
  };
}
