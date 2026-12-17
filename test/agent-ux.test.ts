/**
 * The agent's cycle through the one operation registry (ALX-3803, live eval ALX-3700): a refused request states the
 * field and the bound it broke, a listing needs no guessed word, the write contract shows the `evidenceBase` a cited
 * row copies, and the fill's own guide names no product domain.
 *
 * These cases stand at the surfaces the agent reads — the dispatcher's refusal, the CLI's help, `describe` and the fill
 * command definitions — so a regression fails here before a live run would have to be paid for twice.
 */
import { Command } from 'commander';
import { expect, test } from 'bun:test';
import { hasSearchPhraseOrFilter } from '../src/graph/read-reference-argument.js';
import { agentSummary, FILL_PROMPT_REVISION } from '../src/fill/agent-summary.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { failure, type OperationContext } from '../src/operations/contract.js';
import { graphSearch, graphShow } from '../src/operations/graph.js';
import { describeOperation } from '../src/operations/registry.js';
import { startAgentGraph } from '../src/fill/attempt-api.js';
import { createTestDatabaseOwner } from './test-database.js';
import { configureOperationCommands } from '../src/product/graph-cli.js';

const scope: OperationContext = {
  audience: 'published', permissions: ['read', 'discover'],
  read: async () => async () => failure('SOURCE_UNAVAILABLE', 'No graph in this structural test'),
};

function errorOf(answer: unknown): { code: string; message: string; path?: string; fixHint: string } {
  return (answer as { error: { code: string; message: string; path?: string; fixHint: string } }).error;
}

test('a refused request names the field, the bound and the keys the operation accepts', async () => {
  // deep-2 walked --limit 100 down to --limit 70 without ever learning the max(50) bound (ALX-3700).
  const overLimit = errorOf((await graphSearch.dispatch(scope, { query: 'ledger', limit: 100 })).answer);
  expect(overLimit.code).toBe('INVALID_ARGUMENT');
  expect(overLimit.path).toBe('/limit');
  expect(overLimit.message).toContain('50');
  expect(overLimit.fixHint).toContain('madarch describe graph.search');

  // giga-2 sent {"entities": ...} to graph show four times, and the stub never named the key it wanted.
  const wrongKey = errorOf((await graphShow.dispatch(scope, { entities: [] })).answer);
  expect(wrongKey.code).toBe('INVALID_ARGUMENT');
  expect(wrongKey.path).toBe('/entities');
  expect(wrongKey.message).toContain('Unrecognized key');
  expect(wrongKey.message).toContain('targets');
});

test('an unknown nested key reports the keys of the object that rejected it', async () => {
  const uid = '155f9750-6f70-440f-97c3-950256355101';
  const wrongKey = errorOf((await graphShow.dispatch(scope, {
    targets: [{ kind: 'code.file', key: { path: 'docs/a.md' }, keyEdges: { repository: { uid, 'a/b~c': true } } }],
  })).answer);
  expect(wrongKey).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/targets/0/keyEdges/repository/a~1b~0c' });
  expect(wrongKey.message).toContain('Accepted keys: uid.');
  const wrongIdentityKey = errorOf((await graphShow.dispatch(scope, {
    targets: [{ kind: 'code.file', key: { path: 'docs/a.md' }, extra: true }],
  })).answer);
  expect(wrongIdentityKey).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/targets/0/extra' });
  expect(wrongIdentityKey.message).toContain('Accepted keys: kind, key, keyEdges.');
});

test('the CLI help offers reads and questions without a direct write command', async () => {
  for (const [command, shown, omitted] of [
    [['cat'], 'inclusive one-based ranges', 'put-entities'],
    [['fill', 'unit'], 'open-question', 'finish'],
  ] as const) {
    const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...command, '--help'], {
      cwd: import.meta.dir + '/..', env: { ...process.env, MADARCH_RUN_TOKEN: 'a'.repeat(64), MADARCH_API_URL: 'http://127.0.0.1:4321',
        MADARCH_RUN_ID: 'fixture-run', MADARCH_UNIT_ID: 'fixture-unit' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [status, help, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(help).toContain(shown);
    expect(help).not.toContain(omitted);
    if (command[0] === 'fill') {
      expect(help).toContain('report-problem');
      for (const name of ['put-entities', 'put-relations', 'retract-facts']) expect(help).not.toContain(name);
    }
  }
});

test('the attempt CLI describes the submission contract and prints its example', async () => {
  const owner = await createTestDatabaseOwner();
  const attempt = startAgentGraph({ owner, folder: import.meta.dir }, { runId: 'run', unitId: 'unit' });
  try {
    const { token, url, runId, unitId } = attempt.endpoint;
    const env = { ...process.env, MADARCH_RUN_TOKEN: token, MADARCH_API_URL: url, MADARCH_RUN_ID: runId, MADARCH_UNIT_ID: unitId };
    async function cli(...args: string[]) {
      const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...args], { env, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, stdout, stderr };
    }
    const help = await cli('submit', '--help');
    const described = await cli('describe', 'attempt.submit', '--json');
    expect({ code: described.code, stderr: described.stderr }, described.stdout).toEqual({ code: 0, stderr: '' });
    const { data } = JSON.parse(described.stdout);
    expect(data.input.properties.vertices.items.properties).toMatchObject({
      values: { type: 'object' }, evidence: expect.any(Object), factId: expect.any(Object),
    });
    expect(data.input.properties.end).toBeDefined();
    expect(help.code).toBe(0);
    expect(help.stdout).toContain(data.example);
    for (const field of ['vertices', 'values', 'evidence', 'factId', 'end']) expect(help.stdout).toContain(field);
    expect(help.stdout).not.toMatch(/--(?:home|product|api-url|local|token-file)\b/);
    const listed = await cli('describe', '--json');
    expect(listed.code, listed.stderr).toBe(0);
    const ids = JSON.parse(listed.stdout).data.map((operation: { id: string }) => operation.id);
    expect(ids).toContain('attempt.submit');
    expect(ids).not.toContain('graph.search');
    const refused = await cli('describe', 'graph.search', '--json');
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.stdout)).toMatchObject({ error: { code: 'OPERATION_UNAVAILABLE' } });
  } finally {
    await attempt.close();
    await owner.close();
  }
});

test('describe and --help state the limits and the shape --stdin takes', () => {
  const described = describeOperation(graphSearch).input as unknown as { properties: { limit: { maximum?: number } } };
  expect(described.properties.limit.maximum).toBe(50);

  const root = new Command('graph');
  configureOperationCommands(root, 'graph', () => {}, ['graph']);
  const help = (name: string) => root.commands.find(command => command.name() === name)!.helpInformation();
  const search = help('search').replaceAll(/\s+/g, ' ');
  expect(search).toContain('1–50');
  expect(search).toContain('top-level keys: query, mode, pathSuffix, kinds, limit, cursor');
  expect(search).toContain('--mode paths');
  expect(help('show').replaceAll(/\s+/g, ' ')).toContain('top-level keys: targets');
});

test('a phrase may be left out beside a filter, and never alone', () => {
  expect(graphSearch.input.safeParse({ mode: 'paths', pathSuffix: '.md' }).success).toBe(true);
  expect(graphSearch.input.safeParse({ kinds: ['code.file'] }).success).toBe(true);
  expect(graphSearch.input.safeParse({ mode: 'paths' }).success).toBe(true);
  expect(graphSearch.input.safeParse({ includeCatalogue: true }).success).toBe(true);
  expect(graphSearch.input.safeParse({ declaredOnly: true }).success).toBe(true);
  expect(hasSearchPhraseOrFilter({ query: 'ledger' })).toBe(true);
  expect(hasSearchPhraseOrFilter({ mode: 'paths' })).toBe(true);
  expect(hasSearchPhraseOrFilter({})).toBe(false);
  const bare = graphSearch.input.safeParse({});
  expect(bare.success).toBe(false);
  if (!bare.success) expect(bare.error.issues[0]?.message).toContain('filter');
});


test('the fill summary names the pinned reads and the batch submission contract', async () => {
  const manifest = parseKinds('kinds: {}', 'fixture.yaml', '/fixture');
  const product = {
    kind: 'product', key: { name: 'example' },
    evidence: [{ repository: '/fixture/private-product', path: '.', lineStart: 1, lineEnd: 1 }],
  };
  const guide = await agentSummary(manifest, { name: 'example', source: 'graph', line: 1, title: 'name', relations: [] }, {
    inventory: async () => new Map(),
    summaryCounts: async () => new Map([['fixture.kind', 3]]),
  }, new Map(), product);
  for (const command of ['ls', 'cat', 'grep', 'show']) expect(guide).toContain('madarch ' + command);
  expect(guide).toContain('madarch submit --stdin');
  expect(guide).toContain('as you examine sources');
  expect(guide).toContain('separate final call');
  expect(guide).toContain('"fixture.kind":3');
  expect(guide.split('\n').find(line => line.startsWith('Product context: '))).toBe(
    'Product context: {"kind":"product","key":{"name":"example"}}',
  );
  expect(guide).not.toMatch(/madarch (graph|describe|fill unit)|cursor/u);
  expect(guide).toContain('state partial and a cause');
  expect(guide).toContain('using the same submit command and the returned factId');
});

test('the fill summary tells the agent to write human-readable fields in the product language', async () => {
  const reads = {
    inventory: async () => new Map(),
    summaryCounts: async () => new Map(),
  };
  const term = { name: 'doc.term', source: 'graph', line: 1, title: 'name', relations: [],
    naming: { label: 'name', synonyms: 'synonyms' } } as const;
  const ru = await agentSummary(parseKinds('language: ru\nkinds: {}', 'fixture.yaml', '/fixture'), term, reads, new Map());
  expect(ru).toContain('Languages: {"product":"ru","catalogue":[]}');
  expect(ru).toContain('write every authored human-readable field (name, definition, descriptions, summaries, question and problem texts) in Russian (ru)');
  expect(ru).toContain('Keep verbatim quotes, source text, Markdown excerpts, and other fields that copy source content (such as content or anchors) in their original language without translation');
  expect(ru).toContain('Keep code and technical identifiers verbatim without translation');
  expect(ru).toContain('keep the original wording among the synonyms values');
  expect(ru).toContain('Translating authored human-readable wording into Russian (ru) is required; evidence must still point to the exact source lines');

  const en = await agentSummary(parseKinds('language: en\nkinds: {}', 'fixture.yaml', '/fixture'), term, reads, new Map());
  expect(en).toContain('Languages: {"product":"en","catalogue":[]}');
  expect(en).toContain('in English (en)');

  // When the manifest omits language, it defaults to English (en).
  const fallback = await agentSummary(parseKinds('kinds: {}', 'fixture.yaml', '/fixture'), term, reads, new Map());
  expect(fallback).toContain('Languages: {"product":"en","catalogue":[]}');
  expect(fallback).toContain('in English (en)');

  // A language chosen for the press overrides the product's own language.
  const overridden = await agentSummary(parseKinds('language: ru\nkinds: {}', 'fixture.yaml', '/fixture'), term, reads, new Map(), undefined, 'en');
  expect(overridden).toContain('Languages: {"product":"en","catalogue":[]}');
  expect(overridden).toContain('in English (en)');

  // An unknown language code is emitted without duplicating the code in parentheses.
  const custom = await agentSummary(parseKinds('language: ru\nkinds: {}', 'fixture.yaml', '/fixture'), term, reads, new Map(), undefined, 'fr');
  expect(custom).toContain('in fr, translating');
  expect(custom).not.toContain('fr (fr)');

  // Without a synonyms field on the kind, the summary names no synonym to keep.
  const plain = await agentSummary(parseKinds('language: ru\nkinds: {}', 'fixture.yaml', '/fixture'),
    { name: 'domain', source: 'markdown', line: 1, title: 'name', relations: [] }, reads, new Map());
  expect(plain).not.toContain('among the synonyms values');
  expect(FILL_PROMPT_REVISION).toBe('fill-agent-guide-v4');
});
