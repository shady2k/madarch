/**
 * A question an agent opened with `open_question` reaches the person where the failure is shown (ALX-3472): the Problems
 * page — what «Ждёт вас» counts — names the agent's own words, the entity it asks about and the question's page where a
 * person answers it, and the row closes once the answer stands. A question the loop writes from a Markdown file carries
 * that file and is read on its own page, so it is no row here.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_THRESHOLDS } from '../src/problems/types.js';
import { listProblems } from '../src/loop/views.js';
import type { Resolution } from '../src/knowledge/resolve.js';
import type { GraphEntity } from '../src/knowledge/graph-read.js';
import type { RelationEdge } from '../src/knowledge/graph-read.js';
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

const question = (uid: string, properties: Record<string, unknown>): GraphEntity => ({
  key: `question:${uid}`, uid, kind: 'question', label: uid, properties, nodeIds: [uid], scope: '',
});

const askedAbout = (uid: string, target: { uid: string; kind: string; key: string; label: string }): RelationEdge => ({
  from: { uid, key: `question:${uid}`, kind: 'question', label: uid },
  to: target,
  properties: {},
});

function input(questions: readonly GraphEntity[], edges: readonly RelationEdge[]) {
  return {
    productFolder: '/product', manifest, resolve, findings: [], settings,
    graph: {
      list: async (kind: string) => kind === 'question'
        ? { rows: [...questions], next: null, total: questions.length }
        : { rows: [], next: null, total: 0 },
      relationEdges: async () => ({ total: edges.length, rows: [...edges] }),
    },
  };
}

describe('the agent question of the Problems page', () => {
  test('an unanswered question is its own rule, with the agent\'s words and the pages that answer it', async () => {
    const listing = await listProblems(input(
      [question('q1', { question: 'I opened a question on the product entity.' })],
      [askedAbout('q1', { uid: 'e1', key: 'product:madarch', kind: 'product', label: 'madarch' })],
    ));
    expect(listing.problems).toHaveLength(1);
    expect(listing.problems[0]).toMatchObject({
      id: 'wiki.open-question\u0000q1',
      section: 'wiki', rule: 'wiki.open-question', kind: 'open-question', sonar: 'code-smell', severity: 'major', closed: false,
      text: { code: 'agentQuestion' },
      // The agent's own words, as it wrote them: never a translated sentence and never a raw uid.
      sentence: 'I opened a question on the product entity.',
      // «Где стоит» — the question's own page, where the person answers it, named by the question itself;
      // «о чём» — the entity page it asks about.
      place: { label: 'I opened a question on the product entity.', href: '/e/question/q1', key: 'q1' },
      entity: { label: 'madarch', href: '/e/product/e1', key: 'product:madarch' },
    });
    // The count «Ждёт вас» shows is this listing's open total, and the rule is one of its categories.
    expect(listing.open).toBe(1);
    expect(listing.sections).toEqual({ code: 0, documents: 0, wiki: 1 });
    expect(listing.categories).toMatchObject([{ rule: 'wiki.open-question', section: 'wiki', count: 1, open: 1, closed: 0 }]);
  });

  test('a question a person answered is closed, and no longer waits', async () => {
    const listing = await listProblems(input(
      [question('q1', { question: 'Which value is correct?', answer: 'The second one.' })],
      [askedAbout('q1', { uid: 'e1', key: 'product:madarch', kind: 'product', label: 'madarch' })],
    ));
    expect(listing.problems[0]).toMatchObject({ closed: true, rule: 'wiki.open-question' });
    expect(listing.open).toBe(0);
    expect(listing.closed).toBe(1);
    expect(listing.categories).toMatchObject([{ rule: 'wiki.open-question', count: 1, open: 0, closed: 1 }]);
  });

  test('a question the loop writes from a Markdown file is read on its own page, never as a row', async () => {
    const listing = await listProblems(input(
      [
        question('q-file', { question: 'Which discount applies?', file: 'docs/questions/discount.md', status: 'open' }),
        question('q-agent', { question: 'I could not decide the domain.' }),
      ],
      [],
    ));
    expect(listing.problems.map((problem) => problem.identity)).toEqual(['q-agent']);
  });

  test('a question whose entity the reader cannot open names its own words as the place', async () => {
    const listing = await listProblems(input([question('q1', { question: 'Where does this fact belong?' })], []));
    expect(listing.problems[0]).toMatchObject({
      place: { label: 'Where does this fact belong?', href: '/e/question/q1', key: 'q1' },
      entity: null,
    });
  });
});
