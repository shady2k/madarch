/**
 * What a turn's journal may hold (madarch-47vw.1, the contract's rule 4): the last complete plan by position and state
 * with a label from the engine's own static categories, the cards of the calls the host confirmed — one card per call —
 * and a stated count of what the budget left out. Nothing an agent wrote reaches the records: a marker planted in a plan
 * step, in a tool title and in an unknown field is absent from everything the collector answers.
 */
import { expect, test } from 'bun:test';
import { AGENT_JOURNAL_LABEL_UNAVAILABLE, AGENT_JOURNAL_MAX_BYTES, AgentJournalRecorder } from '../src/fill/agent-journal.js';

const step = (content: string, status = 'pending'): { content: string; status: string; priority: string } => ({ content, status, priority: 'medium' });

test('the last complete plan replaces the previous one, and an empty plan clears the section', () => {
  const journal = new AgentJournalRecorder();
  journal.planOf([step('Read graph', 'completed'), step('Check evidence', 'in_progress')]);
  expect(journal.snapshot().entries.map(entry => [entry.kind, entry.label, entry.state])).toEqual([
    ['plan-step', 'Read graph', 'completed'], ['plan-step', 'Check evidence', 'in_progress'],
  ]);
  journal.planOf([step('Submit facts', 'pending')]);
  expect(journal.snapshot().entries.map(entry => [entry.label, entry.state])).toEqual([['Submit facts', 'pending']]);
  journal.planOf([]);
  expect(journal.snapshot()).toEqual({ entries: [], dropped: 0 });
  journal.planOf(undefined);
  expect(journal.snapshot()).toEqual({ entries: [], dropped: 0 });
});

test('a plan step carries a static category or says no description is shown, and never the agent’s words', () => {
  const marker = 'SHOW-ME-THE-MARKER';
  const journal = new AgentJournalRecorder();
  journal.planOf([step(marker), step('Read graph'), step(`Read graph ${marker}`)]);
  const labels = journal.snapshot().entries.map(entry => entry.label);
  expect(labels).toEqual([AGENT_JOURNAL_LABEL_UNAVAILABLE, 'Read graph', AGENT_JOURNAL_LABEL_UNAVAILABLE]);
  expect(JSON.stringify(journal.snapshot())).not.toContain(marker);
});

test('one call keeps one card, and an update moves it instead of adding another', () => {
  const journal = new AgentJournalRecorder();
  journal.toolCall('call-1', 'graph_query', 'in_progress');
  journal.toolCall('call-1', 'graph_query', 'completed');
  journal.toolCall('call-2', 'submit_result', 'completed');
  expect(journal.snapshot().entries).toEqual([
    { kind: 'tool-call', tool: 'graph_query', state: 'completed' },
    { kind: 'tool-call', tool: 'submit_result', state: 'completed' },
  ]);
});

test('the journal keeps the exchange’s own budget and states what it left out', () => {
  const journal = new AgentJournalRecorder();
  const omittedStep = { get content(): never { throw new Error('an omitted step was normalized'); } };
  journal.planOf([...Array.from({ length: 300 }, () => step('Read graph')), ...Array(100).fill(omittedStep)]);
  journal.toolCall('omitted', 'graph_query', 'completed');
  const snapshot = journal.snapshot();
  expect(snapshot.entries).toHaveLength(300);
  expect(snapshot.dropped).toBe(101);
  // The record count binds first: 300 records of the vocabulary this journal admits stay far below the byte bound the
  // exchange set, so the byte bound is a ceiling a well-formed journal never reaches rather than a second cut.
  expect(Buffer.byteLength(JSON.stringify(snapshot.entries), 'utf8')).toBeLessThan(AGENT_JOURNAL_MAX_BYTES);
  journal.planOf([step('Submit facts')]);
  expect(journal.snapshot()).toEqual({ entries: [{ kind: 'plan-step', label: 'Submit facts', state: 'pending' }], dropped: 1 });
  journal.planOf([]);
  journal.toolCall('accepted', 'submit_result', 'completed');
  expect(journal.snapshot()).toEqual({ entries: [{ kind: 'tool-call', tool: 'submit_result', state: 'completed' }], dropped: 1 });
  expect(snapshot.entries).toHaveLength(300);
});

test('a card exceeding the UTF-8 budget is dropped as it arrives', () => {
  const journal = new AgentJournalRecorder();
  const oversized = '界'.repeat(45_000);
  expect(oversized.length).toBeLessThan(AGENT_JOURNAL_MAX_BYTES);
  journal.toolCall('oversized', oversized, 'completed');
  journal.toolCall('small', 'graph_query', 'completed');
  expect(journal.snapshot()).toEqual({ entries: [{ kind: 'tool-call', tool: 'graph_query', state: 'completed' }], dropped: 1 });
});

test('a plan step the protocol states oddly is still a step, and a state outside the protocol is pending', () => {
  const journal = new AgentJournalRecorder();
  journal.planOf([step('Check evidence', 'whatever'), null, 'not a step', { content: 42, status: 'completed' }]);
  expect(journal.snapshot().entries).toEqual([
    { kind: 'plan-step', label: 'Check evidence', state: 'pending' },
    { kind: 'plan-step', label: AGENT_JOURNAL_LABEL_UNAVAILABLE, state: 'completed' },
  ]);
});

test('a plan that follows cards keeps the acceptance order of the records', () => {
  const journal = new AgentJournalRecorder();
  journal.toolCall('call-1', 'graph_query', 'completed');
  journal.planOf([step('Check evidence', 'in_progress')]);
  journal.toolCall('call-2', 'submit_result', 'completed');
  expect(journal.snapshot().entries.map(entry => entry.tool ?? entry.label)).toEqual(['graph_query', 'Check evidence', 'submit_result']);
  // A plan arriving again takes its own place in the order: the records already accepted do not move.
  journal.planOf([step('Submit facts', 'completed')]);
  expect(journal.snapshot().entries.map(entry => entry.tool ?? entry.label)).toEqual(['graph_query', 'submit_result', 'Submit facts']);
});
