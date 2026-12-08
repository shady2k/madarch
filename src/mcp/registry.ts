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
import { sharedReadDefinitions } from './registry/shared-reads.js';
import { instructionsOf } from './registry/instructions.js';
import { productTools, TOOL_DESCRIPTIONS } from './registry/product.js';
import type { GraphContract } from '../graph/contract.js';
import type { McpProfileName, McpToolDefinition, UnitToolAnswer } from './types.js';
import type { ToolClient } from '../knowledge/units.js';
import { VERDICT_TOOL } from './verdicts.js';

export { isPersonDecisionTool } from './registry/product.js';

/** The capability a registered tool is answered by: the port its serving wrapper supplies. */
export type McpToolCapability = 'sharedRead' | 'graphRead' | 'submit' | 'openQuestion' | 'door' | 'verdicts';

/** One tool of a profile: its definition, and the capability that answers a call of it. */
export interface McpToolRegistration {
  readonly definition: McpToolDefinition;
  readonly capability: McpToolCapability;
}

const registryProfile = Symbol('MCP registry profile');

/** One profile of a session: what it lists, what it says in `initialize`, and how a listed tool is answered. */
export interface McpProfile<Name extends McpProfileName = McpProfileName> {
  readonly [registryProfile]: true;
  readonly name: Name;
  readonly tools: readonly McpToolRegistration[];
  readonly definitions: readonly (McpToolDefinition & { readonly inputSchema: { readonly type: 'object' } })[];
  readonly instructions: string;
  /**
   * Answers one call of a tool this profile lists, through the port that capability names. A name the profile does not
   * list is answered as the tool's own refusal, never dispatched anywhere.
   */
  call(tool: string, args: unknown, requestId?: string): Promise<UnitToolAnswer>;
}

/** The ports a fill's session supplies: its graph reads, and the submission and question a turn may offer. */
interface SharedReadPort {
  readonly sharedRead?: (tool: string, args: unknown) => Promise<UnitToolAnswer>;
}

export interface FillToolPorts extends SharedReadPort {
  readonly graphRead: (tool: string, args: unknown) => Promise<UnitToolAnswer>;
  readonly submit?: (args: unknown) => Promise<UnitToolAnswer>;
  readonly openQuestion?: (args: unknown) => Promise<UnitToolAnswer>;
}

/** The port the external session supplies: the door that answers every tool of that profile. */
export interface DoorToolPorts extends SharedReadPort {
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
function profileOf<Name extends McpProfileName>(name: Name, tools: readonly McpToolRegistration[], ports: DispatchPorts): McpProfile<Name> {
  // The registry's JSON Schema objects already have the required object root. Publish them verbatim.
  const definitions = Object.freeze(tools.map(({ definition }) => definition as McpProfile['definitions'][number]));
  const names = definitions.map((definition) => definition.name);
  return {
    [registryProfile]: true,
    name,
    tools,
    definitions,
    instructions: instructionsOf(name, definitions),
    async call(tool, args, requestId) {
      const registration = tools.find((entry) => entry.definition.name === tool);
      if (registration === undefined) return refused(`${JSON.stringify(tool)} is no tool of this ${name} profile: the tools are ${names.join(', ')}`);
      const capability = registration.capability;
      if (capability === 'sharedRead') return ports.sharedRead === undefined ? refused('the host has no shared graph read port') : await ports.sharedRead(tool, args);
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
export function fillProfile(ports: FillToolPorts): McpProfile<'fill'> {
  return profileOf('fill', [
    ...(ports.sharedRead === undefined ? AGENT_GRAPH_TOOLS.map((definition) => ({ definition, capability: 'graphRead' as const })) : sharedReadRegistrations),
    ...(ports.submit === undefined ? [] : [{ definition: SUBMIT_RESULT_TOOL, capability: 'submit' as const }]),
    ...(ports.openQuestion === undefined ? [] : [{ definition: OPEN_QUESTION_TOOL, capability: 'openQuestion' as const }]),
  ], ports);
}

/** Names used in host refusals without exposing the tool definitions. */
export const fillGraphReadNames: readonly string[] = AGENT_GRAPH_TOOLS.map((tool) => tool.name);
export const productDoorNames: readonly string[] = Object.keys(TOOL_DESCRIPTIONS);

/** The external profile `madarch mcp` serves: the authoring door, its render and development reads, from the catalogue. */
const sharedReadRegistrations: readonly McpToolRegistration[] =
  sharedReadDefinitions.map(definition => ({ definition, capability: 'sharedRead' }));

export function productProfile(contract: GraphContract, revision: string | undefined, ports: DoorToolPorts, profile: 'legacy' | 'shared' | 'advanced' = 'legacy'): McpProfile<'external'> {
  return profileOf('external', [
    ...(profile === 'legacy' ? [] : sharedReadRegistrations),
    ...productTools(contract, revision, profile).map(definition => ({ definition, capability: 'door' as const })),
  ], ports);
}

/** The verdict judge's profile: its one batch tool, with no graph read, write, question or person decision beside it. */
export function verdictsProfile(ports: VerdictsToolPorts): McpProfile<'verdicts'> {
  return profileOf('verdicts', [{ definition: VERDICT_TOOL, capability: 'verdicts' }], ports);
}

/** Binds the batch profile to the judge's agent request, including its existing refusal and completion policy. */
export function verdictsClient(profile: McpProfile<'verdicts'>, finished: ToolClient['finished'], foreignTool: () => UnitToolAnswer): ToolClient {
  return {
    definitions: profile.definitions,
    call: (tool, args) => tool === profile.definitions[0]!.name ? profile.call(tool, args) : Promise.resolve(foreignTool()),
    finished,
  };
}
