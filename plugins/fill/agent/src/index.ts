import type { FillAgentSessionInput, FillIntent, FillProblem, FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { verifyEvidence } from "./evidence.ts";
import { authoringGuideProjection, buildAgentTask } from "./prompt.ts";
import {
  MAX_PROPOSALS_PER_TURN,
  MAX_PROPOSALS_TOTAL,
  parseProposal,
  parseResponse,
  record,
  type Value,
} from "./validate.ts";

export const fillAgent: ServiceToken<FillProducer> = { name: "fill.agent", version: "1.0.0" };

const PRODUCER_ID = "agent";
const REJECT_MSG = "Rejected proposal without matching source evidence or installed owner";
type SessionIn = FillAgentSessionInput;

function buildInventory(observed: ReturnType<typeof record>, { schemas, allowedKinds, contentLanguage }: SessionIn) {
  const project = authoringGuideProjection(contentLanguage);
  const types = Array.isArray(observed.types) ? observed.types : [];
  const counts = new Map(types.map((v) => [record(v).type, record(v).count]));
  const kinds = schemas
    .map(([kind, prefix, raw]) => [kind, prefix, record(raw)] as const)
    .filter(([kind, , schema]) => allowedKinds.has(kind) && schema.kind === kind)
    .map(([kind, prefix, schema]) => ({ kind, schema: project(schema), observedCount: counts.get(prefix) ?? 0 }));
  return { kinds, observed };
}

async function verifyProposal(s: SessionIn, raw: Value, signal: AbortSignal): Promise<FillIntent | undefined> {
  signal.throwIfAborted();
  const prop = parseProposal(raw, s.allowedKinds);
  if (!prop) return undefined;
  const { id, lineStart, lineEnd } = prop.citation;
  const node = record(await s.readTool("graph.show", { id, include: ["fields", "evidence"] }, signal));
  const excerpt = record(await s.readTool("graph.text", { id, lineStart, lineEnd }, signal));
  return verifyEvidence(prop, node, excerpt, s.input, s.input.verifiedAt ?? s.now());
}

async function collectProposals(
  s: SessionIn,
  proposals: readonly Value[],
  signal: AbortSignal,
  intents: FillIntent[],
  problems: FillProblem[],
): Promise<void> {
  for (const raw of proposals) {
    const intent = await verifyProposal(s, raw, signal);
    if (intent) intents.push(intent);
    else problems.push({ producerId: PRODUCER_ID, message: REJECT_MSG });
  }
}

async function handleText(
  s: SessionIn,
  intents: FillIntent[],
  problems: FillProblem[],
  text: string,
  signal: AbortSignal,
  onHandoff: (note: string | undefined) => void,
  onCompletedKinds: (kinds: readonly string[] | undefined) => void,
): Promise<string | undefined> {
  const parsed = parseResponse(text);
  if (!parsed.ok) {
    problems.push({ producerId: PRODUCER_ID, message: `Invalid agent response: ${parsed.error}` });
    return undefined;
  }
  onHandoff(parsed.handoff);
  const over =
    parsed.proposals.length > MAX_PROPOSALS_PER_TURN || intents.length + parsed.proposals.length > MAX_PROPOSALS_TOTAL;
  if (over) {
    problems.push({ producerId: PRODUCER_ID, message: "Agent proposal limit reached" });
    return undefined;
  }
  await collectProposals(s, parsed.proposals, signal, intents, problems);
  onCompletedKinds(parsed.completedKinds);
  if (parsed.status === "partial")
    problems.push({ producerId: PRODUCER_ID, message: "Agent reported unresolved gaps" });
  return parsed.status === "continue"
    ? JSON.stringify({ accepted: intents.length, rejected: problems.length })
    : undefined;
}

async function sessionTask(s: SessionIn) {
  const observed = await s.readTool("graph.schema", {}, s.signal);
  const inventory = buildInventory(record(observed), s);
  return buildAgentTask(
    { ...inventory, ...(s.committedParents ? { committedParents: s.committedParents } : {}) },
    s.contentLanguage,
    {
      ...(s.frontier ? { frontier: s.frontier } : {}),
      ...(s.handoff ? { handoff: s.handoff } : {}),
    },
  );
}

async function createSession(s: SessionIn) {
  const task = await sessionTask(s);
  const [intents, problems] = [[] as FillIntent[], [] as FillProblem[]];
  let handoff: string | undefined;
  let completedKinds: string[] | undefined;
  return {
    task,
    handlers: {
      onText: (text: string, signal: AbortSignal) =>
        handleText(
          s,
          intents,
          problems,
          text,
          signal,
          (note) => {
            if (note) handoff = note;
          },
          (kinds) => {
            if (!kinds) return;
            const merged = new Set(completedKinds ?? []);
            for (const kind of kinds) merged.add(kind);
            completedKinds = [...merged];
          },
        ),
      onStop: (message: string) => {
        problems.push({ producerId: PRODUCER_ID, message });
      },
    },
    finish: () => ({
      producerId: PRODUCER_ID,
      commitSha: s.input.source.commitSha ?? intents[0]?.evidence.commitSha ?? "",
      intents,
      problems,
      ...(handoff ? { handoff } : {}),
      ...(completedKinds !== undefined ? { completedKinds } : {}),
    }),
  };
}

export function createFillAgent(): Plugin {
  return {
    manifest: { version: "1.0.0", id: "fill.agent", requires: [], provides: [fillAgent] },
    setup(ctx) {
      ctx.provide(
        fillAgent,
        Object.freeze<FillProducer>({
          id: PRODUCER_ID,
          name: "Agent gap fill",
          locales: { en: { title: "Agent gap fill" }, ru: { title: "Восполнение пробелов агентом" } },
          coverage: "gaps",
          capabilities: Object.freeze(["ai", "graph.read"]),
          requiresAi: true,
          produces: "*",
          run(input, runCtx) {
            if (!runCtx.runAgentSession) {
              return Promise.reject(new Error("Agent fill producer requires AI session runtime"));
            }
            return runCtx.runAgentSession((s) => createSession({ ...s, input }));
          },
        }),
      );
    },
  };
}
