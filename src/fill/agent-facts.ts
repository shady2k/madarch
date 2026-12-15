import { z } from 'zod';
import { FACTS_FILE, PathReadRefusal } from './attempt-paths.js';
import type { AgentSubmissionView } from './agent-submit.js';

/** Bump when the accepted fact rows or terminal coverage markers change. */
export const FILL_ANSWER_SCHEMA_REVISION = 'fill-fact-lines-v1';

const locator = z.strictObject({
  path: z.string().min(1),
  lineStart: z.int().positive(),
  lineEnd: z.int().positive(),
  quote: z.string(),
}).refine(value => value.lineEnd >= value.lineStart, 'Use an inclusive range with lineEnd at or after lineStart.');

export const factLine = z.looseObject({ evidence: locator });

export interface AgentFileTurn {
  readonly bytes: Buffer;
  readonly stopReason: string;
  readonly text: string;
  readonly usageReported: boolean;
  readonly bound?: string;
}

export class AgentFactTurnFailure extends Error {}

export async function settleAgentFacts(turn: AgentFileTurn, host: {
  accept(row: unknown): Promise<string | undefined>;
  read(): AgentSubmissionView;
  note(counts: { accepted: number; rejected: number }): void;
  diagnose(message: string): void;
  incomplete?: string;
}): Promise<AgentSubmissionView> {
  let accepted = 0;
  let rejected = 0;
  let start = 0;
  let line = 0;
  while (start < turn.bytes.length) {
    line++;
    const newline = turn.bytes.indexOf(10, start);
    const end = newline === -1 ? turn.bytes.length : newline;
    const bytes = turn.bytes.subarray(start, end);
    start = end + 1;
    let body: unknown;
    let problem: string | undefined;
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (text.trim() === '') continue;
      body = JSON.parse(text);
    } catch {
      problem = 'Expected one complete UTF-8 JSON fact.';
    }
    if (problem === undefined) {
      try { problem = await host.accept(body); }
      catch (error) {
        if (!(error instanceof PathReadRefusal)) throw error;
        problem = error.field + ' ' + error.message;
      }
    }
    if (problem === undefined) accepted++;
    else {
      rejected++;
      host.diagnose(FACTS_FILE + ':' + String(line) + ' ' + problem);
    }
  }
  host.note({ accepted, rejected });

  const submitted = host.read();
  const marker = turn.text.trim();
  const hasFacts = submitted.vertices.length + submitted.edges.length > 0;
  const validMarker = marker === 'complete' || marker === 'partial' || marker === 'none';
  if (!hasFacts && turn.stopReason === 'end_turn' && turn.bound === undefined && (!turn.usageReported || !validMarker)) {
    const lines = validMarker ? [] : marker.split('\n').map(line => line.trim()).filter(Boolean);
    const diagnostic = lines.find(line => !line.startsWith('Warning:')) ?? lines[0];
    throw new AgentFactTurnFailure(diagnostic ?? (turn.usageReported
      ? 'The agent returned no coverage marker.'
      : 'The agent reported no model usage.'));
  }
  const cleanNone = marker === 'none' && !hasFacts && accepted === 0 && rejected === 0;
  const cause = turn.bound ?? (turn.stopReason !== 'end_turn' ? 'ACP stopped with ' + turn.stopReason + '.' :
    rejected > 0 ? String(rejected) + ' fact line(s) refused. See the output line diagnostics.' :
    host.incomplete ?? (submitted.problems.length > 0 ? 'The attempt reported places it could not read.' :
    marker === 'partial' ? 'The agent reported partial coverage.' :
    cleanNone ? 'The agent found no facts.' :
    marker === 'none' ? 'The none marker contradicts the submitted facts.' :
    !hasFacts ? 'The attempt supplied no usable facts.' : undefined));
  return { ...submitted, end: cause === undefined ? { state: 'complete' } : { state: 'partial', cause } };
}
