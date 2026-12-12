export interface CommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

/**
 * The shortest citation a write row accepts, in the words the agent reads in `madarch fill describe` and in a refused
 * row (ALX-3803): the pinned read answers `evidenceBase`, and the citation copies it instead of a bare uid.
 */
export const evidenceFormat =
  'Copy the evidenceBase that madarch graph text returned: pass evidence.target = evidenceBase.target, and evidenceBase.path, commit and digest with the lineStart and lineEnd you read. A bare uid under evidence.target names no pinned text and is not a citation.';

export interface UnitToolAnswer {
  readonly answer: unknown;
  readonly isError: boolean;
  /**
   * Words the agent reads beside the answer, as a second text block (owner's decision, 2026-11-15): the fill's own
   * notice when a token bound is four fifths spent, delivered with the next tool answer the agent reads.
   */
  readonly note?: string;
}
