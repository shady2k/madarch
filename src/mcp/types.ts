/**
 * The shapes the MCP server and the fill's tool route share: one tool's
 * declaration, one tool's answer, one call, and the path a unit's calls are
 * forwarded to. They live apart from the unit tool catalogue so the product's
 * own MCP server does not depend on the fill's agent machinery.
 */

/**
 * The one registry's session profiles (decision 0042, T0): `fill` for an agent's turn, `external` for `madarch mcp`,
 * and `verdicts` for a judge batch. The registry owns what each one lists; a transport names the profile it serves.
 * The external profile is named for the contract's own column, "External `madarch mcp`": the starter catalogue declares
 * `product` as one of its kinds, and the engine may not spell product data (`no-product-data` in the architecture check).
 */
export type McpProfileName = 'fill' | 'external' | 'verdicts';

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

export interface UnitToolAnswer {
  readonly answer: unknown;
  readonly isError: boolean;
  /**
   * Words the agent reads beside the answer, as a second text block (owner's decision, 2026-11-15): the fill's own
   * notice when a token bound is four fifths spent, delivered with the next tool answer the agent reads.
   */
  readonly note?: string;
}

export interface UnitToolCall {
  /** The token this host minted when it opened the session. */
  readonly token: string;
  /** The tool's name, as `tools/list` gave it. */
  readonly tool: string;
  /** The call's arguments, as the agent wrote them. */
  readonly arguments?: unknown;
}

/** The address a unit's server forwards a tool call to. */
export const UNIT_TOOL_PATH = '/api/fill/unit/tool';
