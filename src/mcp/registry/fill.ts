/**
 * The fill's own engine tools: the graph reads one agent's session is given, the batch that publishes its unit's facts
 * and ends it, and the question a person is asked (decision 0042, T0). The definitions live here, in the registry,
 * because one module owns every engine MCP tool definition: the fill server, the external `madarch mcp` and the
 * verdict judge receive their lists from it, and none of them builds a list or a definition of its own.
 */
import { AGENT_QUESTION_TEXT } from '../../graph/agent-journal.js';
import type { McpToolDefinition } from '../types.js';

const object = (properties: Record<string, unknown>, required: readonly string[]): Record<string, unknown> =>
  ({ type: 'object', additionalProperties: false, required, properties });

/** The reads a fill agent makes: the schema, one GraphQL operation, one text field in a line range. */
export const AGENT_GRAPH_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'graph_schema',
    description: 'The product catalogue the graph holds, as an index: the Query entry points, every kind with its GraphQL type and list root, and every edge kind with its ends. Call it with {"kinds": [...], "edges": [...]} for the fields and keys of chosen kinds and edges; a large answer names a "next" cursor to continue at. The full SDL is served over HTTP, not here.',
    inputSchema: object({
      kinds: { type: 'array', items: { type: 'string' }, description: 'The catalogue kinds whose fields and keys to describe.' },
      edges: { type: 'array', items: { type: 'string' }, description: 'The catalogue edges whose fields to describe.' },
      cursor: { type: 'string', description: 'The "next" cursor an earlier answer named, with the same kinds and edges.' },
      limit: { type: 'integer', description: 'The most items one page may hold; the window of bytes still bounds the page.' },
    }, []),
  },
  {
    name: 'graph_query',
    description: 'Runs one GraphQL operation against the product graph: the entities of a kind, filtered by a field (text fields take {_contains} and {_like}), ordered and paged; one entity and its fields; an entity\'s edges both ways (outgoing, backlinks) and the opinions behind every value.',
    inputSchema: object({
      query: { type: 'string', description: 'The GraphQL operation text; graph_schema states the schema it must satisfy.' },
      variables: { type: 'object', description: 'The operation\'s variables, keyed by name.' },
      operationName: { type: 'string', description: 'Which operation to run when the text holds several.' },
      lang: { type: 'string', description: 'The reader language for text fields.' },
    }, ['query']),
  },
  {
    name: 'graph_text',
    description: 'One text field of one entity, one range of lines at a time: a file\'s text through the graph, named by its kind and its key. The answer names the range and the number of lines the field holds.',
    inputSchema: object({
      kind: { type: 'string', description: 'The entity\'s kind, as the schema names it.' },
      key: { type: 'object', description: 'The entity\'s key fields and their values.' },
      field: { type: 'string', description: 'The text field to read, such as content.' },
      lineStart: { type: 'integer', description: 'The first line of the range, counting from 1; the first line of the field when left out.' },
      lineEnd: { type: 'integer', description: 'The last line of the range, both ends included; the last line of the field when left out.' },
    }, ['kind', 'key', 'field']),
  },
];

/** The tool an agent's session is given: the facts of its unit, in batches, and how the unit ended. */
export const SUBMIT_RESULT_TOOL: McpToolDefinition = {
  name: 'submit_result',
  description: 'Submits the facts your unit found and, in one call of its own, how the unit ended. Send the vertices, edges, removals and problems the contract allows, in as many batches as you need; the answer is given only after the graph holds them, and it names every entry that could not be taken with its place and the reason. The last call states the end: {"state":"complete"} when everything your input holds was read, {"state":"partial","cause":"<what is missing and why>"} when it was not, or {"state":"inapplicable","searched":"<the scope you searched>","evidence":[...]} when the kind has no instance. The chat text is not read: facts and the final marker go through this tool alone.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      vertices: { type: 'array', items: { type: 'object' }, description: 'The vertices of this batch: kind, key, the required parent roles (keyEdges) the kind declares, values and the immutable evidence each value stands on.' },
      edges: { type: 'array', items: { type: 'object' }, description: 'The edges of this batch: kind, both ends, and their evidence.' },
      removals: { type: 'array', items: { type: 'object' }, description: 'The vertices this unit\'s input no longer holds, by kind and key.' },
      edgeRemovals: { type: 'array', items: { type: 'object' }, description: 'The edges this unit\'s input no longer holds, by kind and ends.' },
      problems: { type: 'array', items: { type: 'object' }, description: 'The places the unit could not read: repository, path, line, column and what was wrong.' },
      end: { type: 'object', description: 'The final marker of the unit: {"state":"complete"}, {"state":"partial","cause":"..."} or {"state":"inapplicable","searched":"...","evidence":[...]}. State it once, in the last call.' },
    },
  },
};

export const OPEN_QUESTION_TOOL: McpToolDefinition = {
  name: 'open_question',
  description: 'Opens a question for a person about an entity in this unit’s output scope. Returns the question UID.',
  inputSchema: {
    type: 'object',
    properties: {
      targetUid: { type: 'string', format: 'uuid' },
      reason: { type: 'string', enum: Object.keys(AGENT_QUESTION_TEXT) },
    },
    required: ['targetUid', 'reason'],
    additionalProperties: false,
  },
};
