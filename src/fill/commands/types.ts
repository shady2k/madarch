export interface CommandDefinition {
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
