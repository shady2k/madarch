import { describe, expect, test } from 'bun:test';
import {
  AGENT_JOURNAL_ATTEMPT,
  AGENT_JOURNAL_ATTEMPT_OPERATION,
  AGENT_JOURNAL_ATTEMPT_UNIT,
  AGENT_JOURNAL_ENTRY,
  AGENT_JOURNAL_ENTRY_ASSERTION,
  AGENT_JOURNAL_ENTRY_ATTEMPT,
  AGENT_JOURNAL_PERMISSIONS,
  AGENT_JOURNAL_QUESTION_ATTEMPT,
  AGENT_QUESTION_TEXT,
} from '../src/graph/agent-journal-contract.js';
import { importStatementsOf } from '../scripts/check/architecture/imports.js';
import { repositoryRoot } from '../scripts/check/architecture/sources.js';

/**
 * The journal's vocabulary as contract data (madarch-56a80): the answers and the grant are the ones the fill read
 * before they moved, and the module that holds them imports nothing — which is what makes it safe for a module at any
 * depth of the import graph to read them at initialization.
 *
 * A value that moved with a different number or word is a fill that asks a person a different question or writes a
 * journal the writer refuses, so each value is named here rather than compared with itself.
 */

describe('the journal\'s vocabulary', () => {
  test('asks each reason with the words it always asked', () => {
    expect(AGENT_QUESTION_TEXT).toEqual({
      confirm_fact: 'Can you confirm the fact about this entity?',
      clarify_scope: 'Can you clarify the scope of this entity?',
    });
  });

  test('names the protocol kinds the writer states, and grants exactly them', () => {
    expect([AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ENTRY, AGENT_JOURNAL_ATTEMPT_UNIT, AGENT_JOURNAL_QUESTION_ATTEMPT]).toEqual([
      'system.agent-journal-attempt', 'system.agent-journal-entry', 'system.agent-journal-attempt-unit', 'system.agent-journal-question-attempt',
    ]);
    expect([AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_ENTRY_ASSERTION]).toEqual([
      'system.agent-journal-operation-attempt', 'system.agent-journal-entry-attempt', 'system.agent-journal-entry-assertion',
    ]);
    expect(AGENT_JOURNAL_PERMISSIONS).toEqual([
      AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ENTRY, AGENT_JOURNAL_ATTEMPT_UNIT,
      AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_ENTRY_ASSERTION,
    ].map(kind => ({ kind, properties: ['*'], assert: true, retractOwn: true })));
  });

  test('is a leaf of the import graph: reading it at initialization pulls no other module', () => {
    expect(importStatementsOf(repositoryRoot(), 'src/graph/agent-journal-contract.ts')).toEqual([]);
  });
});
