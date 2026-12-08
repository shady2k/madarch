/**
 * The one registry of engine MCP tool definitions (decision 0042, T0; contract `docs/system/graph-mcp-contract.md`,
 * "Profiles and common wire rules"). Every definition an engine session is served lives here or in the modules beside
 * it: the fill's reads and its submission, the product's generated door, and the verdict judge's single batch tool.
 *
 * A profile is one session's answer to "which tools does this caller get": `fill` for an agent's turn, `external` for
 * `madarch mcp`, `verdicts` for a judge batch. A profile is built from capability ports — the graph reads, the unit's
 * submission, a person's question, the authored door, the verdict batch — and the transport wrapper supplies them; a
 * wrapper never passes a list of its own or adds a tool to one. Dispatch is registered here by tool name, and the
 * `initialize` instructions are generated from the same definitions, so what a session lists, answers and tells the
 * caller cannot drift apart.
 */
import { AGENT_GRAPH_TOOLS, OPEN_QUESTION_TOOL, SUBMIT_RESULT_TOOL } from './registry/fill.js';
import { instructionsOf } from './registry/instructions.js';
import { productTools } from './registry/product.js';
import type { GraphContract } from '../graph/contract.js';
import type { McpProfileName, McpToolDefinition, UnitToolAnswer } from './types.js';
import { VERDICT_TOOL } from './verdicts.js';

/** The capability a registered tool is answered by: the port its serving wrapper supplies. */
export type McpToolCapability = 'graphRead' | 'submit' | 'openQuestion' | 'door' | 'verdicts';

/** One tool of a profile: its definition, and the capability that answers a call of it. */
export interface McpToolRegistration {
  readonly definition: McpToolDefinition;
  readonly capability: McpToolCapability;
}

/** One profile of a session: what it lists, what it says in `initialize`, and how a listed tool is answered. */
export interface McpProfile {
  readonly name: McpProfileName;
  readonly tools: readonly McpToolRegistration[];
  readonly instructions: string;
  /**
   * Answers one call of a tool this profile lists, through the port that capability names. A name the profile does not
   * list is answered as the tool's own refusal, never dispatched anywhere.
   */
  call(tool: string, args: unknown, requestId?: string): Promise<UnitToolAnswer>;
}

/** The ports a fill's session supplies: its graph reads, and the submission and question a turn may offer. */
export interface FillToolPorts {
  readonly graphRead: (tool: string, args: unknown) => Promise<UnitToolAnswer>;
  readonly submit?: (args: unknown) => Promise<UnitToolAnswer>;
  readonly openQuestion?: (args: unknown) => Promise<UnitToolAnswer>;
}

/** The port the external session supplies: the door that answers every tool of that profile. */
export interface DoorToolPorts {
  readonly door: (tool: string, args: unknown, requestId?: string) => Promise<UnitToolAnswer>;
}

/** The port a verdict judge's session supplies: the batch its own validation accepts. */
export interface VerdictsToolPorts {
  readonly verdicts: (args: unknown) => Promise<UnitToolAnswer>;
}

type DispatchPorts = Partial<FillToolPorts> & Partial<DoorToolPorts> & Partial<VerdictsToolPorts>;

/** A registry-found tool refused as the tool's own answer: the caller reads why nothing was dispatched. */
function refused(message: string): UnitToolAnswer {
  return { answer: { error: { code: 'refused', message: `src/mcp/registry.ts: ${message}` } }, isError: true };
}

/** One profile, built from its registrations and the ports that answer them. */
function profileOf(name: McpProfileName, tools: readonly McpToolRegistration[], ports: DispatchPorts): McpProfile {
  const names = tools.map((registration) => registration.definition.name);
  return {
    name,
    tools,
    instructions: instructionsOf(name, tools),
    async call(tool, args, requestId) {
      const registration = tools.find((entry) => entry.definition.name === tool);
      if (registration === undefined) return refused(`${JSON.stringify(tool)} is no tool of this ${name} profile: the tools are ${names.join(', ')}`);
      const capability = registration.capability;
      if (capability === 'graphRead') return ports.graphRead === undefined ? refused(`the host serves no graph read, and ${JSON.stringify(tool)} is one`) : await ports.graphRead(tool, args);
      if (capability === 'submit') return ports.submit === undefined ? refused(`the host offers no submission, and ${JSON.stringify(tool)} is one`) : await ports.submit(args);
      if (capability === 'openQuestion') return ports.openQuestion === undefined ? refused(`the host offers no question, and ${JSON.stringify(tool)} is one`) : await ports.openQuestion(args);
      if (capability === 'verdicts') return ports.verdicts === undefined ? refused(`the host holds no verdict batch, and ${JSON.stringify(tool)} is one`) : await ports.verdicts(args);
      return ports.door === undefined ? refused(`the host serves no door of authored facts, and ${JSON.stringify(tool)} is one`) : await ports.door(tool, args, requestId);
    },
  };
}

/**
 * The fill's profile: the graph reads, `submit_result` when the unit's own writer stands behind it, and `open_question`
 * when a question can be asked. A turn given no submission offers none, so an agent is never told of a tool this turn
 * cannot answer.
 */
export function fillProfile(ports: FillToolPorts): McpProfile {
  return profileOf('fill', [
    ...AGENT_GRAPH_TOOLS.map((definition) => ({ definition, capability: 'graphRead' as const })),
    ...(ports.submit === undefined ? [] : [{ definition: SUBMIT_RESULT_TOOL, capability: 'submit' as const }]),
    ...(ports.openQuestion === undefined ? [] : [{ definition: OPEN_QUESTION_TOOL, capability: 'openQuestion' as const }]),
  ], ports);
}

/** The external profile `madarch mcp` serves: the authoring door, its render and development reads, from the catalogue. */
export function productProfile(contract: GraphContract, revision: string | undefined, ports: DoorToolPorts): McpProfile {
  return profileOf('external', productTools(contract, revision).map((definition) => ({ definition, capability: 'door' as const })), ports);
}

/** The verdict judge's profile: its one batch tool, with no graph read, write, question or person decision beside it. */
export function verdictsProfile(ports: VerdictsToolPorts): McpProfile {
  return profileOf('verdicts', [{ definition: VERDICT_TOOL, capability: 'verdicts' }], ports);
}
