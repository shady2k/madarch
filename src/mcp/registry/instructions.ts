/**
 * The `initialize` instructions of one profile (decision 0042, T0): the protocol's one field where a session tells an
 * agent what to do with the tools it is given. The text is derived from the profile's own definitions and never
 * written beside them, so a session cannot be told of a tool it is not offered or leave one it holds unmentioned.
 */
import type { McpProfileName, McpToolDefinition } from '../types.js';

/** What one profile leads its instructions with: the path through the tools, in the profile's own words. */
const PROFILE_LEADS: Readonly<Record<McpProfileName, string>> = {
  fill: 'Madarch graph MCP for a fill turn: find evidence through graph tools and pinned text before you write, then state what the evidence supports. A person is asked when the evidence does not decide.',
  external: 'Madarch graph MCP for one published graph: discover kinds, find a UID, and inspect its facts and related entities. Read exact lines before citing evidence. Render or record authored assertions when needed.',
  verdicts: 'Madarch graph MCP for one verdict batch: judge each item only from the batch it names, and answer each id at most once.',
};

/**
 * The instructions of one profile: its path, then exactly the tools that profile holds. Each tool's description states
 * the arguments and the workflow, so the instructions name them and add nothing the profile does not serve.
 */
export function instructionsOf(profile: McpProfileName, tools: readonly McpToolDefinition[]): string {
  return `${PROFILE_LEADS[profile]}\n\nTools: ${tools.map((tool) => tool.name).join(', ')}.`;
}
