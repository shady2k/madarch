import { z } from 'zod';
import type { GraphContract } from '../src/graph/contract.js';
import {
  catalogueRequests,
  developmentRequests,
  inputSchema,
  readRequests,
  evidence,
  operationOptions,
  parseRequest,
  text,
  type DevelopmentRequest,
  type DevelopmentTool,
} from '../src/graph/door-contract.js';
import type { CommandDefinition } from '../src/fill/commands/types.js';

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

export const resolveDisputeRequest = z.strictObject({
  operationKey: text, questionUid: z.uuid(), chosenAssertionUid: z.uuid(),
  expectedCandidates: z.array(z.uuid()).min(2).refine(value => new Set(value).size === value.length, 'unique candidate identifiers').meta({ uniqueItems: true }),
  rationale: text, evidence,
});

const decisionOptions = { ...operationOptions, operationKey: text, reason: text, evidence };
export const mergeDuplicatesRequest = z.strictObject({
  ...decisionOptions,
  kind: text,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([left, right]) => left !== right, 'two distinct member identifiers').meta({ uniqueItems: true }),
  edges: z.array(text),
  decision: z.enum(['sure', 'unsure']),
});
export const unmergeRequest = z.strictObject({
  ...decisionOptions,
  mergeUid: z.uuid(),
  allocations: z.array(z.strictObject({
    assertionUid: z.uuid(), memberUid: z.uuid(), direction: z.enum(['from', 'to']).optional(),
  })).optional(),
});

const developmentSchemas = developmentRequests();

export function isDevelopmentTool(name: string): name is DevelopmentTool {
  return Object.hasOwn(developmentSchemas, name);
}

export function parseDevelopmentRequest(tool: DevelopmentTool, input: unknown): DevelopmentRequest {
  switch (tool) {
    case 'impact': return { tool, ...parseRequest(developmentSchemas.impact, input) };
    case 'owner': return { tool, ...parseRequest(developmentSchemas.owner, input) };
    case 'dependencies': return { tool, ...parseRequest(developmentSchemas.dependencies, input) };
    case 'search': return { tool, ...parseRequest(developmentSchemas.search, input) };
  }
}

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
export function productTools(contract: GraphContract, revision?: string): readonly CommandDefinition[] {
  const writes = catalogueRequests(contract);
  const requests = { ...readRequests, ...writes, ...personDecisionRequests };
  const tools = Object.entries(TOOL_DESCRIPTIONS).map(([name, description]) => ({
    name, description,
    inputSchema: inputSchema(requests[name as keyof typeof TOOL_DESCRIPTIONS],
      Object.hasOwn(writes, name) ? contract.valueTypes : undefined,
      Object.hasOwn(writes, name), false),
  }));
  if (revision === undefined) return tools;
  const reads = developmentRequests(revision);
  return [...tools, ...(Object.keys(reads) as DevelopmentTool[]).map(name =>
    ({ name, description: DEVELOPMENT_DESCRIPTIONS[name], inputSchema: inputSchema(reads[name]) }))];
}

export const productDoorNames: readonly string[] = Object.keys(TOOL_DESCRIPTIONS);
