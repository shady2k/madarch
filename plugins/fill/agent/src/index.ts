import type { FillAgentProducer, FillIntent, FillProblem } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { verifyEvidence } from "./evidence.ts";
import { buildAgentTask } from "./prompt.ts";
import { MAX_PROPOSALS_PER_TURN, MAX_PROPOSALS_TOTAL, parseProposal, parseResponse, record } from "./validate.ts";

export const fillAgent: ServiceToken<FillAgentProducer> = { name: "fill.agent", version: "1.0.0" };

const PRODUCER_ID = "agent";
const REJECT_MSG = "Rejected proposal without matching source evidence or installed owner";
type SessionIn = Parameters<FillAgentProducer["createSession"]>[0];

function buildInventory(observedRaw: unknown, schemas: SessionIn["schemas"]) {
  const observed = record(observedRaw);
  const types = Array.isArray(observed.types) ? observed.types : [];
  const counts = new Map(types.map((v) => [record(v).type, record(v).count]));
  const kinds = schemas
    .map(([kind, prefix, raw]) => [kind, prefix, record(raw)] as const)
    .filter(([kind, , schema]) => schema.kind === kind)
    .map(([kind, prefix, schema]) => ({ kind, schema, observedCount: counts.get(prefix) ?? 0 }));
  return { kinds, observed };
}

async function verifyProposal(s: SessionIn, raw: unknown, signal: AbortSignal): Promise<FillIntent | undefined> {
  signal.throwIfAborted();
  const prop = parseProposal(raw, s.allowedKinds);
  if (!prop) return undefined;
  const { id, lineStart, lineEnd } = prop.citation;
  const node = record(await s.readTool("graph.show", { id, include: ["fields", "evidence"] }, signal));
  const excerpt = record(await s.readTool("graph.text", { id, lineStart, lineEnd }, signal));
  return verifyEvidence(prop, node, excerpt, s.input, s.input.verifiedAt ?? s.now());
}

async function handleText(
  s: SessionIn,
  intents: FillIntent[],
  problems: FillProblem[],
  text: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const parsed = parseResponse(text);
  if (!parsed.ok) {
    problems.push({ producerId: PRODUCER_ID, message: `Invalid agent turn: ${parsed.error}` });
    return undefined;
  }
  const over =
    parsed.proposals.length > MAX_PROPOSALS_PER_TURN || intents.length + parsed.proposals.length > MAX_PROPOSALS_TOTAL;
  if (over) {
    problems.push({ producerId: PRODUCER_ID, message: "Agent proposal limit reached" });
    return undefined;
  }
  for (const raw of parsed.proposals) {
    const intent = await verifyProposal(s, raw, signal);
    if (intent) intents.push(intent);
    else problems.push({ producerId: PRODUCER_ID, message: REJECT_MSG });
  }
  if (parsed.status === "partial")
    problems.push({ producerId: PRODUCER_ID, message: "Agent reported unresolved gaps" });
  return parsed.status === "continue"
    ? JSON.stringify({ accepted: intents.length, rejected: problems.length })
    : undefined;
}

async function handleToolCall(
  s: SessionIn,
  problems: FillProblem[],
  callId: string,
  name: string,
  args: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  if (!callId.trim()) {
    problems.push({ producerId: PRODUCER_ID, message: `Invalid agent tool call: ${name}` });
    return { error: "Missing tool call ID" };
  }
  try {
    return await s.readTool(name, args, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    problems.push({ producerId: PRODUCER_ID, message: `Agent graph read failed: ${msg}` });
    return { error: msg };
  }
}

async function createSession(s: SessionIn) {
  const observed = await s.readTool("graph.schema", {}, s.signal);
  const task = buildAgentTask(buildInventory(observed, s.schemas), s.contentLanguage, s.toolDescs);
  const [intents, problems] = [[] as FillIntent[], [] as FillProblem[]];
  return {
    task,
    handlers: {
      onToolCall: (callId: string, name: string, args: unknown, signal: AbortSignal) =>
        handleToolCall(s, problems, callId, name, args, signal),
      onText: (text: string, signal: AbortSignal) => handleText(s, intents, problems, text, signal),
      onStop: (message: string) => {
        problems.push({ producerId: PRODUCER_ID, message });
      },
    },
    finish: () => ({
      producerId: PRODUCER_ID,
      commitSha: s.input.source.commitSha ?? intents[0]?.evidence.commitSha ?? "",
      intents,
      problems,
    }),
  };
}

export function createFillAgent(): Plugin {
  return {
    manifest: { id: "fill.agent", requires: [], provides: [fillAgent.name] },
    setup(ctx) {
      ctx.provide(
        fillAgent,
        Object.freeze<FillAgentProducer>({
          id: PRODUCER_ID,
          name: "Agent gap fill",
          mode: "agent",
          coverage: "gaps",
          produces: "*",
          createSession,
        }),
      );
    },
  };
}
