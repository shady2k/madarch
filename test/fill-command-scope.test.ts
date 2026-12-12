/**
 * The two checks the fill's write commands decide from the identity a row carries (ALX-3329): the withdrawal rows
 * `retract_facts` takes, which name no retained fact when an end did not resolve, and the scope `open_question` proves
 * a visible target stands in — the run's pins, the file's visibility and the selected paths, read along the target's
 * whole key-edge chain rather than its direct parents alone.
 *
 * These cases stand at the decisions themselves. The commands that call them run under a whole turn (a store, a lease and
 * an agent), and `test/agent-fill-cli.test.ts` carries that end of the same behaviour.
 */
import { expect, test } from 'bun:test';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { resolveFileText } from '../src/knowledge/file-text-kind.js';
import { retainedWithdrawals } from '../src/fill/plugin-turns.js';
import { agentTargetInScope, recordedRepositoryOf } from '../src/fill/agent-command-targets.js';
import { canonicalEntity } from '../src/plugin/results.js';
import { canonicalJson } from '../src/model/canonical.js';
import type { PluginEdgeResult, PluginEntityRef } from '../src/plugin/protocol.js';

/** A catalogue whose chains are as long as the stock one's: a field names a symbol, a symbol a file, a file a repository. */
function catalogue() {
  const manifest = parseKinds({ root: {
    kinds: {
      'fixture.file': {
        source: 'graph', key: ['path'], 'key-edges': [{ role: 'parent', edge: 'fixture.owner', side: 'from' }],
        'file-text': { repository: 'parent', path: 'path', blob: 'revision' }, exclude: ['local-only/**'],
        fields: ['path', 'revision'].map(name => ({ name, type: 'text', producers: ['fixture'] })),
      },
      'fixture.repository': { source: 'graph', key: ['name'], fields: [{ name: 'name', type: 'text', producers: ['fixture'] }] },
      'fixture.symbol': {
        source: 'graph', key: ['name'], 'key-edges': [{ role: 'file', edge: 'fixture.symbol-file', side: 'from' }],
        fields: [{ name: 'name', type: 'text', producers: ['fixture'] }],
      },
      'fixture.field': {
        source: 'graph', key: ['name'], 'key-edges': [{ role: 'symbol', edge: 'fixture.field-symbol', side: 'from' }],
        fields: [{ name: 'name', type: 'text', producers: ['fixture'] }],
      },
    },
    edges: [
      { name: 'fixture.owner', from: ['fixture.file'], to: ['fixture.repository'], 'on-parent-delete': 'restrict',
        cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } },
        labels: { en: { out: 'belongs to', in: 'holds' }, ru: { out: 'принадлежит', in: 'держит' } } },
      { name: 'fixture.symbol-file', from: ['fixture.symbol'], to: ['fixture.file'], 'on-parent-delete': 'restrict',
        cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } },
        labels: { en: { out: 'declared in', in: 'declares' }, ru: { out: 'объявлен в', in: 'объявляет' } } },
      { name: 'fixture.field-symbol', from: ['fixture.field'], to: ['fixture.symbol'], 'on-parent-delete': 'restrict',
        cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } },
        labels: { en: { out: 'declared in', in: 'declares' }, ru: { out: 'объявлен в', in: 'объявляет' } } },
    ],
    'semantic-bindings': { repository: { kind: 'fixture.repository', fields: { name: 'name' } } },
  }, at: () => 1 }, '/fixture/catalog.yaml', '/fixture');
  expect(manifest.findings).toEqual([]);
  return { manifest, fileText: resolveFileText(manifest) };
}

const repository = (name: string): PluginEntityRef => ({ kind: 'fixture.repository', key: { name } });
const file = (path: string, repositoryName = 'app'): PluginEntityRef => ({
  kind: 'fixture.file', key: { path }, keyEdges: { parent: repository(repositoryName) },
});
const symbol = (name: string, path: string, repositoryName = 'app'): PluginEntityRef => ({
  kind: 'fixture.symbol', key: { name }, keyEdges: { file: file(path, repositoryName) },
});
const field = (name: string, path: string, repositoryName = 'app'): PluginEntityRef => ({
  kind: 'fixture.field', key: { name }, keyEdges: { symbol: symbol(`${name}-owner`, path, repositoryName) },
});

test('ALX-3329: a recorded repository is found through a chain of two or three parent roles', () => {
  const { manifest } = catalogue();
  // The direct parent still names it, and so does the file a symbol stands in.
  expect(recordedRepositoryOf(manifest, { parent: repository('repo-old') })).toBe('repo-old');
  expect(recordedRepositoryOf(manifest, symbol('createOrder', 'src/orders.ts').keyEdges ?? {})).toBe('app');
  // code.field -> code.symbol -> code.file -> code.repository: three steps, and the deepest one names the repository.
  expect(recordedRepositoryOf(manifest, field('sku', 'src/orders.ts').keyEdges ?? {})).toBe('app');
  expect(recordedRepositoryOf(manifest, field('sku', 'src/orders.ts', 'other').keyEdges ?? {})).toBe('other');
});

test('ALX-3329: open_question accepts a nested derivative inside the pins and the selected paths', () => {
  const { manifest, fileText } = catalogue();
  const inScope = (candidate: PluginEntityRef, pins = ['app'], paths = ['src']) =>
    agentTargetInScope({ manifest, fileText, pins: pins.map(id => ({ id })), withinPaths: path => paths.some(prefix => path === prefix || path.startsWith(`${prefix}/`)), candidate });
  expect(inScope(symbol('createOrder', 'src/orders.ts'))).toBe(true);
  expect(inScope(field('sku', 'src/orders.ts'))).toBe(true);
  expect(inScope(file('src/orders.ts'))).toBe(true);
});

test('ALX-3329: open_question refuses a nested derivative of an unpinned repository, an excluded file or an unselected path', () => {
  const { manifest, fileText } = catalogue();
  const inScope = (candidate: PluginEntityRef, pins = ['app'], paths = ['src']) =>
    agentTargetInScope({ manifest, fileText, pins: pins.map(id => ({ id })), withinPaths: path => paths.some(prefix => path === prefix || path.startsWith(`${prefix}/`)), candidate });
  // The file is pinned, but the file it names stands in a repository this run did not pin.
  expect(inScope(symbol('createOrder', 'src/orders.ts', 'other'))).toBe(false);
  expect(inScope(field('sku', 'src/orders.ts', 'other'))).toBe(false);
  // The declared exclusions of the file kind hide the file the derivative was read from.
  expect(inScope(symbol('leak', 'local-only/secret.ts'))).toBe(false);
  expect(inScope(field('leak', 'local-only/secret.ts'))).toBe(false);
  // The unit's selected paths bound the question too.
  expect(inScope(symbol('createOrder', 'src/orders.ts'), ['app'], ['docs'])).toBe(false);
  expect(inScope(field('sku', 'src/orders.ts'), ['app'], ['docs'])).toBe(false);
  // A file names no repository at all: it is out, while a product vertex that stands in no repository stays question-worthy.
  expect(agentTargetInScope({ manifest, fileText, pins: [{ id: 'app' }], withinPaths: () => true, candidate: { kind: 'fixture.file', key: { path: 'src/orders.ts' } } })).toBe(false);
  expect(agentTargetInScope({ manifest, fileText, pins: [], withinPaths: () => true, candidate: { kind: 'fixture.symbol', key: { name: 'product' } } })).toBe(true);
});

test('ALX-3329: a withdrawal row whose ends did not resolve names no retained fact and leaves its neighbours standing', () => {
  const retainedEdge: PluginEdgeResult = {
    kind: 'fixture.symbol-file', from: { kind: 'fixture.symbol', key: { name: 'createOrder' } }, to: file('src/orders.ts'),
  };
  // The identity the retained facts are keyed by: the edge's kind, the identities of its ends and its discriminator.
  const identity = (edge: PluginEdgeResult) => canonicalJson([edge.kind, canonicalEntity(edge.from), canonicalEntity(edge.to), edge.discriminator ?? '']);
  const retained = new Map([[identity(retainedEdge), retainedEdge]]);
  // A UID the view does not hold, a hidden entity and a malformed row keep the shape the command receives: the end stays
  // the host's own `{uid}` object, or null, and neither is an identity the retained facts can be keyed by.
  const unresolved = [
    { kind: 'fixture.symbol-file', from: { uid: '00000000-0000-4000-8000-000000000001' }, to: file('src/orders.ts') },
    { kind: 'fixture.symbol-file', from: null, to: null },
    { kind: 'fixture.symbol-file', from: { kind: 'fixture.symbol', key: { name: 'createOrder' } }, to: { uid: '00000000-0000-4000-8000-000000000002' } },
    null,
  ];
  const withheld = retainedWithdrawals([...unresolved, retainedEdge], retained);
  // The unresolved rows name nothing, the valid neighbour is still the retained fact it names, and nothing throws.
  expect(withheld).toEqual([undefined, undefined, undefined, undefined, retainedEdge]);
});
