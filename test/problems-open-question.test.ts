/**
 * A question an agent opened with `open_question` reaches the person where the failure is shown (ALX-3472): the Problems
 * page — what «Ждёт вас» counts — names the agent's own words, the entity it asks about and the question a person answers
 * on the row itself, and the row closes once the answer stands. The questions are read once, by `src/graph/questions.ts`;
 * this page takes its slice of that projection and decides nothing about ownership by itself.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_THRESHOLDS } from '../src/problems/types.js';
import { listProblems } from '../src/loop/views.js';
import type { Resolution } from '../src/knowledge/resolve.js';
import type { WaitingQuestion, WaitingQuestions } from '../src/graph/questions.js';
import { STARTER_PROBLEM_RULES } from './catalog-data-fixture.js';

const resolve = async (): Promise<Resolution> => ({ state: 'ok', target: 'x', kind: 'entity', label: 'x', href: null });

/** The product's question binding, as the starter catalogue declares it. */
const manifest = {
  file: 'madarch/catalog.yaml', roles: new Map(), properties: new Map(), kinds: new Map(), declaredTemplates: [], groups: new Map(),
  excludeDocuments: [], ignoreBlocks: [], findings: [],
  semanticBindings: new Map([['question', {
    kind: 'question', line: 1,
    fields: { file: 'file', questionText: 'question', answerText: 'answer', status: 'status', presentationSlug: 'slug' },
    edges: { about: { kind: 'question-about', direction: 'from' as const, line: 2 } },
  }]]),
};

const settings = {
  rules: Object.fromEntries(STARTER_PROBLEM_RULES.map(({ id, ...setting }) => [id, setting])),
  thresholds: { ...DEFAULT_THRESHOLDS },
};

const waiting = (uid: string, text: string, about: WaitingQuestion['about'] = null): WaitingQuestion => ({
  kind: 'question', uid, text, answer: null, asked: { run: 'fill-1', unit: 'agent-fill:domain' }, about,
});

const answered = (uid: string, text: string): WaitingQuestion => ({
  kind: 'question', uid, text, answer: 'The second one.', asked: null, about: null,
});

function input(agentQuestions: WaitingQuestions | undefined) {
  return {
    productFolder: '/product', manifest, resolve, findings: [], settings,
    graph: { list: async () => ({ rows: [], next: null, total: 0 }) },
    ...(agentQuestions === undefined ? {} : { agentQuestions }),
  };
}

describe('the agent question of the Problems page', () => {
  test('an unanswered question is its own rule, with the agent\'s words, its entity and what to answer', async () => {
    const listing = await listProblems(input({
      open: [waiting('q1', 'I opened a question on the product entity.', { kind: 'product', uid: 'e1', key: 'product:madarch', label: 'madarch' })],
      closedRows: [], truncated: false,
    }));
    expect(listing.problems).toHaveLength(1);
    expect(listing.problems[0]).toMatchObject({
      id: 'wiki.open-question\u0000q1',
      section: 'wiki', rule: 'wiki.open-question', kind: 'open-question', sonar: 'code-smell', severity: 'major', closed: false,
      text: { code: 'agentQuestion' },
      // The agent's own words, as it wrote them: never a translated sentence.
      sentence: 'I opened a question on the product entity.',
      // The question's own page, and the entity it asks about on its page: no raw uid anywhere.
      place: { label: 'I opened a question on the product entity.', href: '/e/question/q1', key: 'q1' },
      entity: { label: 'madarch', href: '/e/product/e1', key: 'product:madarch' },
      // What a person answers here, through the one authored write path.
      answer: { kind: 'question', uid: 'q1' },
    });
    expect(listing.open).toBe(1);
    expect(listing.sections).toEqual({ code: 0, documents: 0, wiki: 1 });
    expect(listing.categories).toMatchObject([{ rule: 'wiki.open-question', section: 'wiki', count: 1, open: 1, closed: 0 }]);
  });

  test('a question a person answered is closed, and no longer waits', async () => {
    const listing = await listProblems(input({ open: [], closedRows: [answered('q0', 'Which value is correct?')], truncated: false }));
    expect(listing.open).toBe(0);
    expect(listing.categories).toMatchObject([{ rule: 'wiki.open-question', count: 1, open: 0, closed: 1 }]);
    // The answered question is a closed row: the page lists none of them, and the count still holds it.
    expect(listing.problems).toMatchObject([{ closed: true, identity: 'q0', rule: 'wiki.open-question', answer: { kind: 'question', uid: 'q0' } }]);
  });

  test('a question whose entity the reader cannot open names its own words as the place', async () => {
    const listing = await listProblems(input({ open: [waiting('q1', 'Where does this fact belong?')], closedRows: [], truncated: false }));
    expect(listing.problems[0]).toMatchObject({
      place: { label: 'Where does this fact belong?', href: '/e/question/q1', key: 'q1' },
      entity: null,
    });
  });

  test('a listing that held more questions than it showed says so, never silently', async () => {
    const listing = await listProblems(input({ open: [waiting('q1', 'Which domain?')], closedRows: [], truncated: true }));
    expect(listing.notes.map((note) => note.textKey)).toContain('questionsTruncated');
  });

  test('a caller without the projection reads no question at all, and no rule is dropped silently', async () => {
    const listing = await listProblems(input(undefined));
    expect(listing.problems).toEqual([]);
    expect(listing.open).toBe(0);
  });
});
