/**
 * The `initialize` instructions of one profile (decision 0042, T0): the protocol's one field where a session tells an
 * agent what to do with the tools it is given. The text is derived from the profile's own definitions and never
 * written beside them, so a session cannot be told of a tool it is not offered or leave one it holds unmentioned.
 */
import type { McpProfileName, McpToolDefinition } from '../types.js';

/** What one profile leads its instructions with: the path through the tools, in the profile's own words. */
const PROFILE_LEADS: Readonly<Record<McpProfileName, string>> = {
  fill: 'Madarch graph MCP for a fill turn: read the graph and the text it pins before you write, then state what the evidence supports. A person is asked when the evidence does not decide.',
  external: 'Madarch graph MCP for one published graph: discover the catalogue, read it, render a diagram, and state authored facts and person decisions with their evidence.',
  verdicts: 'Madarch graph MCP for one verdict batch: judge each item only from the batch it names, and answer each id at most once.',
};

/** The definitions the instructions are generated from: a registration's own definition, or a bare definition. */
interface DefinitionHolder {
  readonly definition: McpToolDefinition;
}

/**
 * The instructions of one profile: its path, then exactly the tools that profile holds. Each tool's description states
 * the arguments and the workflow, so the instructions name them and add nothing the profile does not serve.
 */
export function instructionsOf(profile: McpProfileName, tools: readonly DefinitionHolder[]): string {
  const names = tools.map((tool) => tool.definition.name);
  return [PROFILE_LEADS[profile], '', `Tools: ${names.join(', ')}.`].join('\n');
}
