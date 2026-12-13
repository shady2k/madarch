export interface CommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

/**
 * The shortest citation a write row accepts, in the words the agent reads in `madarch fill unit put-entities --help` and in a refused
 * row (ALX-3803): the pinned read answers `evidenceBase`, and the citation copies it instead of a bare uid.
 */
export const evidenceFormat =
  'Copy the file’s evidenceBase from data.files in madarch cat --json into the row’s evidence and add the inclusive lineStart and lineEnd you read. evidence.target accepts kind, key and optional keyEdges.';

export const evidenceExample =
  'After reading pinned source with madarch graph text --json, use this evidence value in a write row (JavaScript, line 1 shown):\n' +
  '  { ...data.evidenceBase, lineStart: 1, lineEnd: 1 }';

/** The existing write contract takes the citation produced for a pinned source file. */
export const attemptEvidenceExample =
  'Read madarch cat --json <path>, then use its file citation in a write row:\n' +
  '  { ...data.files[0].evidenceBase, lineStart: 1, lineEnd: 1 }';

export interface UnitToolAnswer {
  readonly answer: unknown;
  readonly isError: boolean;
  /**
   * Words the agent reads beside the answer, as a second text block (owner's decision, 2026-11-15): the fill's own
   * notice when a token bound is four fifths spent, delivered with the next tool answer the agent reads.
   */
  readonly note?: string;
}
