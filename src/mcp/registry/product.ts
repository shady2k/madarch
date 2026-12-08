/**
 * The product's engine tools (decision 0042, T0): the definitions `madarch mcp` publishes, generated from the same
 * published catalogue the door validates against. They live in the registry, beside the fill's and the verdict
 * judge's, so one module owns every engine MCP tool definition and no transport builds a list of its own.
 */
import type { GraphContract } from '../../graph/contract.js';
import {
  catalogueRequests,
  authoredDiscoveryRequests,
  developmentRequests,
  inputSchema,
  readRequests,
  resolveDisputeRequest,
  mergeDuplicatesRequest,
  unmergeRequest,
  type DevelopmentTool,
} from '../../graph/door-contract.js';
import type { McpToolDefinition } from '../types.js';

export const TOOL_DESCRIPTIONS = {
  graph_schema: 'Read the product catalogue as a compact index: entry points, kinds and edge kinds. Name kinds and edges for their fields, and continue at the "next" cursor. The full SDL is served over HTTP.',
  graph_query: 'Run one GraphQL read against the published catalogue schema.',
  render_diagram: 'Render one entity neighbourhood.',
  put_entity: 'State an evidenced assertion using the generated kind contract.',
  put_edge: 'State an evidenced edge using the generated edge contract.',
  retract: 'Withdraw this source’s evidenced entity or edge assertions.',
  graph_resolve_dispute: 'Record an authenticated person’s decision pinned to exact candidate assertions. Changed candidates are refused; operationKey replay returns the original receipt.',
  graph_merge_duplicates: 'Decide whether two entities of the same kind are duplicates, using their declared names and the named relation kinds. An uncertain decision opens a question.',
  graph_unmerge: 'Undo a retained merge. Supply explicit allocations if later assertions cannot be assigned to the restored members automatically.',
};

export const personDecisionRequests = {
  graph_resolve_dispute: resolveDisputeRequest,
  graph_merge_duplicates: mergeDuplicatesRequest,
  graph_unmerge: unmergeRequest,
};

export function isPersonDecisionTool(name: string): name is keyof typeof personDecisionRequests {
  return Object.hasOwn(personDecisionRequests, name);
}

const DEVELOPMENT_DESCRIPTIONS: Record<DevelopmentTool, string> = {
  impact: 'Find transitive dependants of a file, directory, module or component within depth and node limits.',
  owner: 'Find the closest declared modules and components that own a file.',
  dependencies: 'Read declared dependencies (out) or dependants (in), directly or to a bounded depth.',
  search: 'Search declared names and synonyms, with kind labels and assertion provenance.',
};

/** Advertised and executed contracts are generated from the same published catalogue. */
export function productTools(contract: GraphContract, revision?: string, profile: 'legacy' | 'shared' | 'advanced' = 'legacy'): readonly McpToolDefinition[] {
  const writes = profile === 'legacy' ? catalogueRequests(contract) : authoredDiscoveryRequests;
  const requests = { ...readRequests, ...writes, ...personDecisionRequests };
  const tools = Object.entries(TOOL_DESCRIPTIONS).filter(([name]) =>
    profile === 'legacy' || (name !== 'graph_schema' && (name !== 'graph_query' || profile === 'advanced')),
  ).map(([name, description]) => ({
    name, description: profile !== 'legacy' && Object.hasOwn(writes, name)
      ? `${description} Use graph_overview to find the selected kind’s keys, fields and relation ends.`
      : description,
    inputSchema: inputSchema(requests[name as keyof typeof TOOL_DESCRIPTIONS],
      profile === 'legacy' && Object.hasOwn(writes, name) ? contract.valueTypes : undefined,
      profile === 'legacy' && Object.hasOwn(writes, name), profile !== 'legacy'),
  }));
  if (revision === undefined) return tools;
  const reads = developmentRequests(revision);
  return [...tools, ...(Object.keys(reads) as DevelopmentTool[]).filter(name => name !== 'search' || profile === 'legacy').map(name =>
    ({ name, description: DEVELOPMENT_DESCRIPTIONS[name], inputSchema: inputSchema(reads[name]) }))];
}
