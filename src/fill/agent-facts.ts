import { z } from 'zod';
import { FACTS_FILE, PathReadRefusal } from './attempt-paths.js';
import type { AgentSubmissionView } from './agent-submit.js';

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
  readonly bound?: string;
}

export async function settleAgentFacts(turn: AgentFileTurn, host: {
  accept(row: unknown): Promise<string | undefined>;
  read(): AgentSubmissionView;
  note(stage: 'validation', counts: { accepted: number; rejected: number }): void;
  diagnose(message: string): void;
  incomplete?: string;
}): Promise<AgentSubmissionView> {
  const diagnostics: string[] = [];
  let accepted = 0;
  let start = 0;
  let line = 0;
  while (start < turn.bytes.length) {
    line++;
    const newline = turn.bytes.indexOf(10, start);
    const end = newline === -1 ? turn.bytes.length : newline;
    let body: unknown;
    let problem: string | undefined;
    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(turn.bytes.subarray(start, end)));
    } catch {
      problem = 'Expected one complete UTF-8 JSON fact.';
    }
    start = end + 1;
    if (problem === undefined) {
      try { problem = await host.accept(body); }
      catch (error) {
        if (!(error instanceof PathReadRefusal)) throw error;
        problem = error.field + ' ' + error.message;
      }
    }
    if (problem === undefined) accepted++;
    else {
      const diagnostic = FACTS_FILE + ':' + String(line) + ' ' + problem;
      diagnostics.push(diagnostic);
      host.diagnose(diagnostic);
    }
  }
  host.note('validation', { accepted, rejected: diagnostics.length });

  const submitted = host.read();
  const marker = turn.text.trim();
  const hasFacts = submitted.vertices.length + submitted.edges.length > 0;
  const cleanNone = marker === 'none' && !hasFacts && line === 0;
  const cause = turn.bound ?? (turn.stopReason !== 'end_turn' ? 'ACP stopped with ' + turn.stopReason + '.' :
    diagnostics.length > 0 ? String(diagnostics.length) + ' fact line(s) refused. See the output line diagnostics.' :
    host.incomplete ?? (submitted.problems.length > 0 ? 'The attempt reported places it could not read.' :
    marker === 'partial' ? 'The agent reported partial coverage.' :
    cleanNone ? 'The agent found no facts.' :
    marker === 'none' ? 'The none marker contradicts the submitted facts.' :
    !hasFacts ? 'The attempt supplied no usable facts.' : undefined));
  return { ...submitted, end: cause === undefined ? { state: 'complete' } : { state: 'partial', cause } };
}
