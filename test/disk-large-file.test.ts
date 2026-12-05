/**
 * A repository's own generated source can outweigh the one message a plugin request may take: the disk producer keeps a
 * file's text as immutable evidence, the text travels inside one atomic group the host never splits, and a file past the
 * bound stopped the whole file stage — every dependent kind stayed `skipped` (ALX-2871, madarch-47vw.28). This file holds
 * the repair: a file whose own facts outgrow the bound stands on its Git tree row, exactly as a binary blob does, its text
 * stays readable by blob id (decision 0037), and every request keeps fitting one message.
 */
import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extract as diskExtract } from '../plugins/disk/main.js';
import { GROUP_BYTES } from '../plugins/disk/partition.js';
import diskContract from '../plugins/disk/contract.json';
import { PLUGIN_MESSAGE_BYTES, reconcileFacts, reconciliationBatches, type ContractDeclaration, type EntityRef, type FactsOperation, type UnitResult } from '../src/plugin-sdk.js';

// The shipped declarations are JSON: their field types are its strings, and the packer reads their shapes alone.
const OUTPUTS = diskContract.outputs as unknown as ContractDeclaration;

type Unit = Parameters<typeof diskExtract>[0];
type Context = Parameters<typeof diskExtract>[1];

const LARGE = 'vendor/generated.mjs';
const SMALL = 'src/small.ts';
const SMALL_TEXT = 'export const small = 1;\n';
const GENERATED_BYTES = 1_512_000;
const GENERATED_TEXT = `// generated${'x'.repeat(GENERATED_BYTES)}\n`;
const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

async function fixture(work: (repo: { root: string; pin: string; git: (...args: string[]) => string }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'disk-large-file-'));
  const previousGit = process.env['MADARCH_TOOL_GIT'];
  const executable = Bun.which('git');
  if (executable === null) throw new Error('git is required');
  process.env['MADARCH_TOOL_GIT'] = executable;
  const git = (...args: string[]) => {
    const result = Bun.spawnSync([executable, '-C', root, ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`${import.meta.path}:1: git ${args.join(' ')} failed: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  try {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'vendor'), { recursive: true });
    writeFileSync(join(root, SMALL), SMALL_TEXT);
    // The size of the vendored file that stopped the acceptance fill of ALX-2871: past the host's one message.
    writeFileSync(join(root, LARGE), GENERATED_TEXT);
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'A generated source past one message');
    await work({ root, pin: git('rev-parse', 'HEAD'), git });
  } finally {
    if (previousGit === undefined) delete process.env['MADARCH_TOOL_GIT'];
    else process.env['MADARCH_TOOL_GIT'] = previousGit;
    rmSync(root, { recursive: true, force: true });
  }
}

const context = (): Context => ({ signal: new AbortController().signal, progress() {}, graph: { files: async () => [], value: async () => '' } } as unknown as Context);

const unit = (root: string, pin: string, keys?: readonly { path: string }[]): Unit => ({
  kind: 'code.file',
  inputs: {
    repositories: [{ repository: 'fixture', root, commit: pin, url: '' }],
    edgeOutputs: [
      { kind: 'code.contains', from: 'code.repository', to: 'code.file' },
      { kind: 'code.contains', from: 'code.directory', to: 'code.file' },
      { kind: 'code.file-directory', from: 'code.file', to: 'code.directory' },
      { kind: 'code.blob-about', from: 'code.blob', to: 'code.file' },
    ],
    contract: OUTPUTS,
    ...(keys === undefined ? {} : { keys }),
  },
} as unknown as Unit);

const fileOf = (result: UnitResult, path: string) => (result.vertices ?? []).find(one => one.kind === 'code.file' && one.key['path'] === path);
const blobOf = (result: UnitResult, digest: unknown) => (result.vertices ?? []).find(one => one.kind === 'code.blob' && one.key['digest'] === digest);

/** The facts one file publishes, weighed as the producer weighs them: its vertex, its text, and the edges placing it. */
function factsWeigh(result: UnitResult, path: string): number {
  const vertex = fileOf(result, path);
  if (vertex === undefined) throw new Error(`${import.meta.path}:1: no code.file vertex for ${path}`);
  const support = (result.vertices ?? []).filter(one => one.kind === 'code.blob' && one.key['digest'] === vertex.evidence?.target.key['digest']);
  const placed = (result.edges ?? []).filter(edge => edge.kind === 'code.contains' || edge.kind === 'code.file-directory');
  return Buffer.byteLength(JSON.stringify([vertex, ...support, ...placed]));
}

/** The requests the SDK forms for one answer, weighed as it writes them. */
function requestsOf(result: UnitResult, keys: readonly { path: string }[]): { operation: FactsOperation; bytes: number }[] {
  const kindUnit = { unitId: 'files-large', kind: 'code.file', key: {}, inputs: { keys } };
  const writes = reconcileFacts(result, { vertices: [], edges: [] }, {}, { kind: 'code.file', keys }, new Set(['code.blob']));
  return [...reconciliationBatches(writes, OUTPUTS, kindUnit)].map(operation => {
    const request = { jsonrpc: '2.0', id: 'plugin-2', method: 'facts.apply', params: { unitId: kindUnit.unitId, key: `reconcile-${'0'.repeat(64)}`, operation } };
    return { operation, bytes: Buffer.byteLength(JSON.stringify(request)) };
  });
}

test('a file whose text outstays the group bound stands on its Git tree row, and every request fits one message', async () => {
  await fixture(async ({ root, pin, git }) => {
    const row = JSON.stringify([[LARGE, git('rev-parse', `${pin}:${LARGE}`)]]);
    const result = await diskExtract(unit(root, pin, [{ path: SMALL }, { path: LARGE }]), context());
    expect(result.end?.state).toBe('complete');
    expect((result.vertices ?? []).filter(one => one.kind === 'code.file').map(one => String(one.key['path'])).sort()).toEqual([LARGE, SMALL].sort());
    // The text past the bound is not retained: the file stands on its tree row, and the row is the support published.
    expect(blobOf(result, digestOf(GENERATED_TEXT))).toBeUndefined();
    expect(fileOf(result, LARGE)!.evidence?.target.key['digest']).toBe(digestOf(row));
    expect(blobOf(result, digestOf(row))?.values?.['content']).toBe(row);
    // The file is still the file it was: same size, form, blob id, language and pinned commit; its text reads by blob id.
    expect(fileOf(result, LARGE)!.values).toMatchObject({ form: 'text', bytes: Buffer.byteLength(GENERATED_TEXT), blob: git('rev-parse', `${pin}:${LARGE}`), language: 'JavaScript' });
    expect(fileOf(result, LARGE)!.evidence).toMatchObject({ commit: pin, path: LARGE });
    // The control inside the same answer: a file within the bound keeps its own text as evidence, byte for byte.
    expect(fileOf(result, SMALL)!.evidence?.target.key['digest']).toBe(digestOf(SMALL_TEXT));
    expect(blobOf(result, digestOf(SMALL_TEXT))?.values?.['content']).toBe(SMALL_TEXT);
    // The refusal of ALX-2871 was this request: one atomic group of the text, past the host's one message.
    const requests = requestsOf(result, [{ path: SMALL }, { path: LARGE }]);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(request.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
    // The text of this file alone would not fit: the fixture really stands past the limit it reproduces.
    expect(Buffer.byteLength(JSON.stringify(GENERATED_TEXT))).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
  });
}, 60_000);

test('the retained text stops exactly at the group bound: inside it the text is evidence, one byte past it is the row', async () => {
  await fixture(async ({ root }) => {
    const git = (...args: string[]) => {
      const answer = Bun.spawnSync([process.env['MADARCH_TOOL_GIT']!, '-C', root, ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
      if (answer.exitCode !== 0) throw new Error(`${import.meta.path}:1: git ${args.join(' ')} failed: ${answer.stderr.toString()}`);
      return answer.stdout.toString().trim();
    };
    const measure = async (size: number): Promise<{ result: UnitResult; weigh: number; retained: boolean }> => {
      const text = 'y'.repeat(size);
      writeFileSync(join(root, LARGE), text);
      git('add', '-A');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', `text of ${String(size)} bytes`);
      const pin = git('rev-parse', 'HEAD');
      const result = await diskExtract(unit(root, pin, [{ path: LARGE }]), context());
      return { result, weigh: factsWeigh(result, LARGE), retained: blobOf(result, digestOf(text))?.values?.['content'] === text };
    };
    // Retention only shrinks as the text grows, so the last retained size is found by search and the case stands on it.
    let kept = 1_024;
    let dropped = GROUP_BYTES + 4_096;
    expect((await measure(kept)).retained).toBe(true);
    expect((await measure(dropped)).retained).toBe(false);
    while (kept + 1 < dropped) {
      const middle = Math.floor((kept + dropped) / 2);
      if ((await measure(middle)).retained) kept = middle;
      else dropped = middle;
    }
    const size = kept;
    const atTheBound = await measure(size);
    expect(atTheBound.retained).toBe(true);
    expect(atTheBound.weigh).toBeLessThanOrEqual(GROUP_BYTES);
    expect((await measure(size + 1)).retained).toBe(false);
    // Exactly at the bound the text is retained whole: its digest answers the text and nothing stands on the tree row.
    expect(fileOf(atTheBound.result, LARGE)!.evidence?.target.key['digest']).toBe(digestOf('y'.repeat(size)));
    expect(blobOf(atTheBound.result, digestOf('y'.repeat(size)))?.values?.['content']).toBe('y'.repeat(size));
    // One byte more and the same file stands on its tree row: the facts fall back inside the bound they left.
    const past = await measure(size + 1);
    expect(past.weigh).toBeLessThanOrEqual(GROUP_BYTES);
    expect(fileOf(past.result, LARGE)!.evidence?.target.key['digest']).toBe(digestOf(JSON.stringify([[LARGE, git('rev-parse', `HEAD:${LARGE}`)]])));
    expect(blobOf(past.result, digestOf('y'.repeat(size + 1)))).toBeUndefined();
    // The answer the host would have refused now travels: the text stayed one byte past the promoted bound, which is
    // still far below one message, so the whole answer is one request that fits.
    for (const request of requestsOf(past.result, [{ path: LARGE }])) expect(request.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
  });
}, 60_000);

test('a published repository inventory keeps riding beside the file, and the file cites its own tree row', async () => {
  await fixture(async ({ root, pin, git }) => {
    const repository = await diskExtract({ ...unit(root, pin), kind: 'code.repository' }, context());
    const inventory = (repository.edges ?? []).find(edge => edge.kind === 'code.blob-about' && edge.to.kind === 'code.repository')!.from as EntityRef;
    expect(blobOf(repository, inventory.key['digest'])?.values?.['content']).toBeString();
    const result = await diskExtract({ ...unit(root, pin, [{ path: LARGE }]), inputs: { ...(unit(root, pin, [{ path: LARGE }]).inputs as object), inventoryDigests: { fixture: inventory.key['digest'] } } } as unknown as Unit, context());
    // With the inventory published, the placement edge stands on it: where a file sits belongs to the tree.
    expect((result.edges ?? []).filter(edge => edge.kind === 'code.contains').every(edge => edge.evidence?.target.key['digest'] === inventory.key['digest'])).toBe(true);
    // What the file itself is stands on its own row, published here with the edge that ties it to the file — the same
    // support a binary blob stands on, never a text of its own.
    const row = JSON.stringify([[LARGE, git('rev-parse', `${pin}:${LARGE}`)]]);
    expect(fileOf(result, LARGE)!.evidence?.target.key['digest']).toBe(digestOf(row));
    expect(blobOf(result, digestOf(row))?.values?.['content']).toBe(row);
    expect((result.edges ?? []).some(edge => edge.kind === 'code.blob-about' && String(edge.from.key['digest']) === digestOf(row) && edge.to.kind === 'code.file' && edge.to.key['path'] === LARGE)).toBe(true);
    expect(fileOf(result, LARGE)!.values?.['blob']).toBe(git('rev-parse', `${pin}:${LARGE}`));
    for (const request of requestsOf(result, [{ path: LARGE }])) expect(request.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
  });
}, 60_000);

test('a sibling that moves leaves an unchanged large file citing the same file-level evidence', async () => {
  await fixture(async ({ root, pin, git }) => {
    // The inventory is what the repository unit publishes; the file unit is handed its digest the way the host does.
    const inventoryOf = async (commit: string): Promise<{ digest: string; content: string }> => {
      const repository = await diskExtract({ ...unit(root, commit), kind: 'code.repository' }, context());
      const inventory = (repository.edges ?? []).find(edge => edge.kind === 'code.blob-about' && edge.to.kind === 'code.repository')!.from as EntityRef;
      const digest = String(inventory.key['digest']);
      return { digest, content: String(blobOf(repository, digest)?.values?.['content']) };
    };
    const filesOf = async (commit: string): Promise<UnitResult> => {
      const held = unit(root, commit, [{ path: LARGE }, { path: SMALL }]);
      const inventory = await inventoryOf(commit);
      return await diskExtract({ ...held, inputs: { ...(held.inputs as object), inventoryDigests: { fixture: inventory.digest } } } as unknown as Unit, context());
    };
    const first = await filesOf(pin);
    const firstInventory = await inventoryOf(pin);
    const row = JSON.stringify([[LARGE, git('rev-parse', `${pin}:${LARGE}`)]]);
    expect(fileOf(first, LARGE)!.evidence?.target.key['digest']).toBe(digestOf(row));
    // Only the sibling moves. The inventory answers for the whole tree, so it moves; the large file does not.
    writeFileSync(join(root, SMALL), 'export const small = 2;\n');
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'a sibling moves');
    const second = await filesOf(git('rev-parse', 'HEAD'));
    const secondInventory = await inventoryOf(git('rev-parse', 'HEAD'));
    expect(secondInventory.digest).not.toBe(firstInventory.digest);
    // The placement evidence moved with the inventory, and the file's own evidence did not: the same row, cited again.
    expect((second.edges ?? []).filter(edge => edge.kind === 'code.contains').map(edge => String(edge.evidence?.target.key['digest']))).not.toContain(digestOf(row));
    expect(fileOf(second, LARGE)!.evidence?.target).toEqual(fileOf(first, LARGE)!.evidence?.target);
    expect(fileOf(second, LARGE)!.evidence?.target.key['digest']).toBe(digestOf(row));
    // What makes that evidence current is the support the fill publishes again: the row and the edge to its file.
    expect(firstInventory.content).not.toBe(secondInventory.content);
    expect(blobOf(second, digestOf(row))?.values?.['content']).toBe(row);
    expect((second.edges ?? []).some(edge => edge.kind === 'code.blob-about' && String(edge.from.key['digest']) === digestOf(row) && edge.to.kind === 'code.file' && edge.to.key['path'] === LARGE)).toBe(true);
    // The bytes the evidence names are the unchanged file's own, still readable from the pinned blob by its id.
    const pinned = String(fileOf(second, LARGE)!.values?.['blob']);
    const bytes = Bun.spawnSync([process.env['MADARCH_TOOL_GIT']!, '-C', root, 'cat-file', 'blob', pinned], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
    expect(bytes.exitCode).toBe(0);
    expect(bytes.stdout.toString()).toBe(GENERATED_TEXT);
    for (const request of requestsOf(second, [{ path: LARGE }, { path: SMALL }])) expect(request.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
  });
}, 60_000);
