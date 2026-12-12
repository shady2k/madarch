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
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { hasSearchPhraseOrFilter } from '../src/graph/read-reference-argument.js';
import { fillCommands } from '../src/fill/commands/dispatch.js';
import { fillWorkspaceGuide } from '../src/fill/attempt-api.js';
import { failure, type OperationContext } from '../src/operations/contract.js';
import { graphSearch, graphShow } from '../src/operations/graph.js';
import { describeOperation } from '../src/operations/registry.js';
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

test('the CLI help shows how to turn pinned text into a citation', async () => {
  for (const command of [['fill', 'unit', 'put-entities'], ['fill', 'unit', 'put-relations']]) {
    const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...command, '--help'], {
      cwd: `${import.meta.dir}/..`, env: { ...process.env, MADARCH_RUN_TOKEN: 'fixture' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [status, help, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(help).toContain(`Usage: madarch ${command.join(' ')} [options]`);
    expect(help.replaceAll(/\s+/g, ' ')).toContain('madarch cat --json');
    expect(help).toContain('{ ...data.files[0].evidenceBase, lineStart: 1, lineEnd: 1 }');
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

test('the fill guide names the pinned path commands and the current write handoff', () => {
  const guide = fillWorkspaceGuide();
  for (const command of ['ls', 'cat', 'grep', 'show', 'fill unit finish']) expect(guide).toContain('madarch ' + command);
  expect(guide).not.toMatch(/madarch (graph|describe)|cursor/u);
  expect(guide).not.toMatch(/payment/i);
});

test('the write contract shows the evidenceBase a cited row copies', () => {
  const contract = {
    ...EMPTY_CONTRACT,
    vertex: [{ name: 'fixture.topic', table: 'k_fixture_topic', capability: 'fixture', key: ['name'], fields: [{ name: 'name', type: 'text' as const }] }],
  };
  const commands = fillCommands({
    contract, revision: 'fixture', primary: { kind: 'fixture.topic', fields: ['name'] },
    relations: [], canRetract: false, canAsk: false, execute: async () => ({}),
  });
  const putEntities = commands.get('put_entities')?.definition;
  expect(putEntities?.description).toContain('evidenceBase');
  expect(JSON.stringify(putEntities?.inputSchema)).toContain('evidenceBase');
});
