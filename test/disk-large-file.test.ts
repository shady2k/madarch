import { operations } from '../src/operations/registry.js';
/**
 * A repository's own generated source can outweigh the one message a plugin request may take: the disk producer keeps a
 * file's text as immutable evidence, the text travels inside one atomic group the host never splits, and a file past the
 * bound stopped the whole file stage — every dependent kind stayed `skipped` (ALX-2871, madarch-47vw.28). This file holds
 * the repair: a file whose own facts outgrow the bound stands on its Git tree row, exactly as a binary blob does, its text
 * stays readable by blob id (decision 0037), and every request keeps fitting one message.
 */
import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HOST_LIMITS } from '../src/plugin/host-limits.js';
import type { PluginFactsOperation, PluginPrecondition } from '../src/plugin/protocol.js';
import { lineReader, protocolMessageProblem } from '../src/plugin/wire.js';
import { applyPluginFacts, recordedOperationDrafts } from '../src/graph/graph-writes.js';
import { producerFacts } from '../src/graph/producer-facts.js';
import { readEvidenceStates } from '../src/graph/evidence-read.js';
import { readKindAssertions } from '../src/graph/records.js';
import { closureHashOf, closureOf } from '../src/plugin/closure.js';
import { snapshotClosure } from '../src/plugin/snapshot.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';
import { TEST_SOURCE_UID } from './write-capability-fixture.js';
import { extract as diskExtract } from '../plugins/disk/main.js';
import { GROUP_BYTES } from '../plugins/disk/partition.js';
import diskContract from '../plugins/disk/contract.json';
import { PLUGIN_MESSAGE_BYTES, reconcileFacts, reconciliationBatches, type OwnFacts, type ContractDeclaration, type EntityRef, type FactsOperation, type UnitResult } from '../src/plugin-sdk.js';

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

async function fixture(work: (repo: { root: string; pin: string; git: (...args: string[]) => string }) => Promise<void>, largeText = GENERATED_TEXT): Promise<void> {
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
    writeFileSync(join(root, LARGE), largeText);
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

const FILE_EDGES = [
  { kind: 'code.contains', from: 'code.repository', to: 'code.file' },
  { kind: 'code.contains', from: 'code.directory', to: 'code.file' },
  { kind: 'code.file-directory', from: 'code.file', to: 'code.directory' },
  { kind: 'code.blob-about', from: 'code.blob', to: 'code.file' },
] as const;

const unit = (root: string, pin: string, keys?: readonly { path: string }[]): Unit => ({
  unitId: 'disk:code.file#fixture',
  kind: 'code.file',
  key: {},
  inputs: {
    repositories: [{ repository: 'fixture', root, commit: pin, url: '' }],
    edgeOutputs: FILE_EDGES,
    contract: OUTPUTS,
    ...(keys === undefined ? {} : { keys }),
  },
} as unknown as Unit);

const fileOf = (result: UnitResult, path: string) => (result.vertices ?? []).find(one => one.kind === 'code.file' && one.key['path'] === path);
const blobOf = (result: UnitResult, digest: unknown) => (result.vertices ?? []).find(one => one.kind === 'code.blob' && one.key['digest'] === digest);

/** The requests the SDK forms for one answer, weighed as it writes them. */
function requestsOf(result: UnitResult, keys: readonly { path: string }[]): { operation: FactsOperation; bytes: number }[] {
  const kindUnit = { unitId: 'files-large', kind: 'code.file', key: {}, inputs: { keys } };
  const writes = reconcileFacts(result, { vertices: [], edges: [] }, {}, { kind: 'code.file', keys }, new Set(['code.blob']));
  return [...reconciliationBatches(writes, OUTPUTS, kindUnit)].map(operation => {
    const request = { jsonrpc: '2.0', id: 'plugin-2', method: 'facts.apply', params: { unitId: kindUnit.unitId, input: { key: `reconcile-${'0'.repeat(64)}`, operation } } };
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

type ApplyRequest = { operation: PluginFactsOperation; preconditions?: readonly PluginPrecondition[] };

async function wireRequests(
  held: Unit,
  graph: { read: () => Promise<OwnFacts>; apply: (params: ApplyRequest) => Promise<unknown> },
  entry: string,
): Promise<{ bytes: number; params: ApplyRequest }[]> {
  const child = Bun.spawn([process.execPath, entry], {
    env: { ...process.env }, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit',
  });
  const send = (message: object) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    child.stdin.flush();
  };
  const requests: { bytes: number; params: ApplyRequest }[] = [];
  const limit = DEFAULT_HOST_LIMITS.maxMessageBytes;
  const reader = lineReader(limit);
  try {
    for await (const chunk of child.stdout) {
      const messages: { bytes: number; value: unknown }[] = [];
      reader.push(chunk, message => messages.push(message),
        bytes => { throw new Error(`${import.meta.path}: host refused a ${bytes}-byte line (limit ${limit})`); });
      for (const { value, bytes } of messages) {
        const operation = value as { method?: string; params?: { unitId?: string; input?: unknown } };
        const application = operations.find(entry => entry.stdio !== undefined && entry.id === operation.method);
        const problem = application === undefined ? protocolMessageProblem(value)
          : operation.params?.unitId === held.unitId && application.input.safeParse(operation.params.input).success
            ? undefined : 'invalid application request';
        if (problem !== undefined) throw new Error(`${import.meta.path}: invalid SDK message: ${problem}`);
        const message = value as { method?: string; id?: string; params: { input: ApplyRequest }; error?: unknown; result?: UnitResult };
        switch (message.method) {
          case 'introduce':
            send({ id: message.id, result: {} });
            send({ id: 'run', method: 'unit', params: { unit: held } });
            break;
          case 'graph.ownFacts':
            send({ id: message.id, result: await graph.read() });
            break;
          case 'facts.apply':
            requests.push({ bytes, params: message.params.input });
            await graph.apply(message.params.input);
            send({ id: message.id, result: 1 });
            break;
          default:
            if (message.id === 'run') {
              if (message.error !== undefined) throw new Error(`${import.meta.path}: SDK unit failed: ${JSON.stringify(message.error)}`);
              expect(message.result?.end.state).toBe('complete');
              return requests;
            }
        }
      }
    }
    throw new Error(`${import.meta.path}: disk exited before completing the SDK unit`);
  } finally {
    child.stdin.end();
    child.kill();
    await child.exited;
  }
}

/** Boundary turns run on the graph already holding the previous version of this file. */
async function checkWireBoundary(
  root: string,
  git: (...args: string[]) => string,
  fill: (commit: string) => ReturnType<typeof wireRequests>,
): Promise<void> {
  const keys = [{ path: LARGE }];
  const prefix = '// ' + 'é"\\\t'.repeat(2_000);
  const measure = async (size: number) => {
    const text = prefix + 'x'.repeat(size);
    writeFileSync(join(root, LARGE), text);
    git('add', LARGE);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', `text with ${size} ASCII bytes`);
    const commit = git('rev-parse', 'HEAD');
    const held = unit(root, commit, keys);
    const result = await diskExtract(held, context());
    return { text, commit, retained: blobOf(result, digestOf(text))?.values?.['content'] === text };
  };
  // The JSON string alone sets the upper bound. The fixture's file facts fit comfortably in the initial 8 KiB gap.
  let dropped = GROUP_BYTES - Buffer.byteLength(JSON.stringify(prefix));
  let kept = dropped - 8_192;
  expect((await measure(kept)).retained).toBe(true);
  expect((await measure(dropped)).retained).toBe(false);
  while (kept + 1 < dropped) {
    const middle = Math.floor((kept + dropped) / 2);
    if ((await measure(middle)).retained) kept = middle;
    else dropped = middle;
  }
  const retained = await measure(kept);
  const fallback = await measure(dropped);
  expect(retained.retained).toBe(true);
  expect(fallback.retained).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(fallback.text)) - Buffer.byteLength(JSON.stringify(retained.text))).toBe(1);
  expect(Buffer.byteLength(JSON.stringify(retained.text))).toBeGreaterThan(Buffer.byteLength(retained.text));

  const sentText = await fill(retained.commit);
  const sentRow = await fill(fallback.commit);
  const row = JSON.stringify([[LARGE, git('rev-parse', `HEAD:${LARGE}`)]]);
  for (const [sent, content] of [[sentText, retained.text], [sentRow, row]] as const) {
    const digest = digestOf(content);
    const vertices = sent.flatMap(request => request.params.operation.vertices ?? []);
    const publishedEdges = sent.flatMap(request => request.params.operation.edges ?? []);
    const terms = sent.flatMap(request => request.params.preconditions ?? []);
    expect(fileOf({ vertices, end: { state: 'complete' } }, LARGE)?.evidence?.target.key['digest']).toBe(digest);
    expect(blobOf({ vertices, end: { state: 'complete' } }, digest)?.values?.['content']).toBe(content);
    expect(publishedEdges.some(edge => edge.kind === 'code.blob-about' && edge.from.key['digest'] === digest && edge.to.key['path'] === LARGE)).toBe(true);
    expect(terms).toContainEqual(expect.objectContaining({
      subject: expect.objectContaining({ sort: 'vertex', kind: 'code.file', key: { path: LARGE } }),
      recordedSequence: expect.stringMatching(/^\d+$/),
    }));
    expect(terms.some(term => term.subject.kind === 'code.blob-about' && term.recordedSequence !== undefined)).toBe(true);
    expect(terms.some(term => term.subject.kind === 'code.blob-about' && term.recordedSequence === undefined)).toBe(true);
    for (const request of sent) expect(request.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
  }

  // Count the entire per-file publication on the wire. The retained-text policy leaves room under the
  // host limit for the reconciliation envelope, including when the SDK sends the blob separately.
  const bytes = (sent: typeof sentText) => sent.map(request => request.bytes);
  console.info(JSON.stringify({ retainedFileBytes: Buffer.byteLength(retained.text), retained: bytes(sentText), fallback: bytes(sentRow) }));
  expect(bytes(sentText).reduce((sum, part) => sum + part, 0)).toBeLessThanOrEqual(GROUP_BYTES);
  expect(sentRow.flatMap(request => request.params.operation.vertices ?? [])
    .some(vertex => vertex.kind === 'code.blob' && vertex.key['digest'] === digestOf(fallback.text))).toBe(false);
}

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

test('disk upgrades keep the old proof current and publish both sides of the text boundary', async () => {
  const text = '// ' + 'x'.repeat(1_009_997);
  await fixture(async ({ root, git }) => {
    const scratch = mkdtempSync(join(tmpdir(), 'disk-upgrade-fill-'));
    const product = join(scratch, 'product');
    seedRepositoryPlugins(product);
    const declared = readKinds(product);
    if (!declared.present) throw new Error(`${product}:1: the stock repository catalogue is missing`);
    const stock = graphContractOf(declared.manifest);
    const kinds = new Set(['code.repository', 'code.directory', 'code.file', 'code.blob']);
    const contract = {
      ...stock, vertex: stock.vertex.filter(vertex => kinds.has(vertex.name)),
      edge: stock.edge.flatMap(edge => {
        const from = edge.from.filter(kind => kinds.has(kind));
        const to = edge.to.filter(kind => kinds.has(kind));
        return from.length === 0 || to.length === 0 ? [] : [{ ...edge, from, to }];
      }),
    };
    const owner = await createTestDatabaseOwner({ graphContract: contract });
    try {
      const disk = join(import.meta.dir, '../plugins/disk');
      const previousDisk = join(scratch, 'old-disk');
      cpSync(disk, previousDisk, { recursive: true, dereference: true });
      for (const name of ['glob.ts', 'package.json', 'bun.lock', 'node_modules']) rmSync(join(previousDisk, name), { recursive: true, force: true });
      writeFileSync(join(previousDisk, 'plugin.json'), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy/disk-plugin.json.txt')));
      writeFileSync(join(previousDisk, 'reader.ts'), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy/disk-reader.ts.txt')));
      for (const name of ['main.ts', 'partition.ts']) {
        writeFileSync(join(previousDisk, name), readFileSync(join(import.meta.dir, 'fixtures/alx2935', `disk-${name}.txt`)));
      }
      const previousClosure = closureOf(previousDisk);
      const previous = await snapshotClosure(previousClosure, scratch, 'previous');
      // The same historical extractor runs against the current SDK in this comparison.
      // The release fixture hash guards the old bytes independently of this protocol cutover.
      expect(closureHashOf(previousClosure.files.map(file => file.path.endsWith('madarch-plugin-sdk/index.ts')
        ? { ...file, sha256: 'bb46af44eb07dd169f063cda0a2c1a4bb5d6a59a49ceac66deaf3af347e70291' } : file)))
        .toBe('a8c3232721381f80e1012019f854cd35123c325f48328756b441eada99a62ecb');
      const candidate = await snapshotClosure(closureOf(disk), scratch, 'candidate');

      const apply = ({ operation }: ApplyRequest) => owner.transaction('write', tx =>
        applyPluginFacts(tx, contract, recordedOperationDrafts(operation, { plugin: 'disk', version: '1.0.0' })));
      const repository = { kind: 'code.repository', key: { name: 'fixture' } };
      await apply({ operation: { vertices: [repository, ...['src', 'vendor'].map(path => ({
        kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repository },
      }))] } });
      const keys = [{ path: LARGE }, { path: SMALL }];
      const edgeKinds = [...new Set(FILE_EDGES.map(edge => edge.kind))];
      const fill = (commit: string, keys: readonly { path: string }[], folder = candidate.folder) => wireRequests(unit(root, commit, keys), {
        read: () => producerFacts(owner, contract, TEST_SOURCE_UID, ['code.file'], edgeKinds,
          { kind: 'code.file', keys, ownedEdges: FILE_EDGES }),
        apply,
      }, join(folder, 'entry.ts'));

      const inspect = () =>
        owner.transaction('snapshot', async tx => {
          const at = (await tx.query<{ at: string }>('SELECT clock_timestamp()::text AS at')).rows[0]!.at;
          const files = await readKindAssertions(tx, 'vertex', 'code.file', ['blob', 'bytes'],
            { contract, validAt: at, recordedAt: at, includeEvidence: true });
          const file = files.find(row => row.key['path'] === LARGE)!;
          const neighbor = files.find(row => row.key['path'] === SMALL)!;
          const proofs = file.selectedAssertions.flatMap(assertion => assertion.evidenceAttachments.filter(attachment => attachment.key['digest'] !== undefined).map(attachment => ({
            assertion, targetUid: attachment.targetUid, locator: JSON.parse(attachment.locator).locator, digest: attachment.key['digest'],
          })));
          expect(proofs.map(proof => proof.assertion.property)).toEqual(expect.arrayContaining(['blob', 'bytes']));
          expect(new Set(proofs.map(proof => proof.digest))).toEqual(new Set([digestOf(text)]));
          const contextIds = [...new Set(proofs.map(proof => proof.assertion.context))];
          const states = await readEvidenceStates(tx, contract, proofs, { validAt: at, recordedAt: at, contexts: contextIds },
            { edgeKind: 'code.blob-about', direction: 'from' });
          for (const state of states) expect(state).toMatchObject({ currentApplicability: 'current', historicalValidity: 'valid', availability: 'available' });
          return {
            selector: { validAt: at, recordedAt: at, contexts: contextIds }, proofs, states,
            uid: file.uid, assertions: proofs.map(proof => proof.assertion.id).sort(), neighbor: neighbor.values['blob'],
          };
        });

      await fill(git('rev-parse', 'HEAD'), keys, previous.folder);
      const before = await inspect();
      writeFileSync(join(root, SMALL), 'export const small = 2;\n');
      git('add', SMALL);
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Change only the neighbor');
      const upgrade = await fill(git('rev-parse', 'HEAD'), keys);
      expect(upgrade.some(({ params }) => params.operation.vertices?.some(vertex =>
        vertex.kind === 'code.blob' && vertex.key['digest'] === digestOf(text)))).toBe(false);
      const after = await inspect();
      expect(after.uid).toBe(before.uid);
      expect(after.assertions).toEqual(before.assertions);
      expect(after.neighbor).toBe(git('rev-parse', `HEAD:${SMALL}`));
      expect(after.neighbor).not.toBe(before.neighbor);
      await checkWireBoundary(root, git, commit => fill(commit, [{ path: LARGE }]));
      const historical = await owner.transaction('snapshot', tx => readEvidenceStates(tx, contract, before.proofs,
        before.selector, { edgeKind: 'code.blob-about', direction: 'from' }));
      expect(historical).toEqual(before.states);
    } finally {
      await owner.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  }, text);
}, 30_000);
