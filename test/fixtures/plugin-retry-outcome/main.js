import { definePlugin } from 'madarch-plugin-sdk';
import { contract, mode, sourceDigest } from './scenario.js';

// A retried unit (madarch-47vw.11): its first attempt writes its answer and ends before it can state the unit's
// outcome, and the attempt that follows reads its facts back and answers the same set. That is the honest shape of a
// plugin that lost its attempt after the facts were admitted — the CI Files flake was this, with 2,603 files.
const evidence = { target: { kind: 'system.content-snapshot', key: { digest: sourceDigest } }, path: 'source.md', lineStart: 1, lineEnd: 1 };
const fact = (id, text) => ({ kind: 'Retried', key: { id }, values: { text }, evidence });
const facts = [fact('alpha', 'first'), fact('beta', 'second'), fact('gamma', 'third')];

await definePlugin({
  name: 'retry-outcome', version: '1.0.0', graph: true, graphReads: ['ownFacts'], contract,
  async extract(unit, context) {
    if (unit.kind !== 'Retried') return { vertices: [], end: { state: 'complete' } };
    const own = await context.graph.ownFacts({});
    if (own.vertices.length === 0) {
      // The first attempt: the facts are admitted, then the attempt ends before the outcome is stated. A `part` fixture
      // writes all but one, so the retry's own delta is one fact of three.
      await context.reconcile({ vertices: mode === 'part' ? facts.slice(0, 2) : facts, end: { state: 'complete' } }, {});
      throw new Error('the fixture attempt ends after it wrote its facts, before it states the unit outcome');
    }
    const expected = mode === 'part' ? 2 : 3;
    if (own.vertices.length !== expected) throw new Error(`expected ${expected} own facts, got ${own.vertices.length}`);
    if (mode === 'inapplicable') {
      return { end: { state: 'inapplicable', searched: 'The fixture claimed the kind was absent.', evidence: [evidence] } };
    }
    if (mode === 'budget') await context.agent();
    return { vertices: facts, end: { state: 'complete' } };
  },
});
