/**
 * Two saves of the product's settings that overlap both survive (audit ALX-3155, finding 1, task madarch-guehn).
 * `writer.json` is one whole JSON object, and each save reads it, changes its own field and writes it back whole, so
 * without one critical section around the read, the change and the commit the later write stores the record it read
 * before the other and one field is gone — while both answers say `ok: true` and a person's soft pause silently ends.
 *
 * The rest of the file holds the one owner's contract around that section: the roles go through the same owner, a
 * record left empty is removed, a save wakes the pages that show it, and the settings of an older release are read as
 * they were stored.
 */
import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { MANIFEST_FILE, PRODUCT_SCHEMA_VERSION } from '../src/product/manifest.js';
import { DEFAULT_EDITORIAL_REQUESTS_PER_PAGE, MAX_EDITORIAL_REQUESTS } from '../src/knowledge/editorial.js';
import type { ChangeNotice } from '../src/knowledge/model.js';

/**
 * A product whose manifest is all a settings save reads: no store is opened, and nothing here is a graph. The agent it
 * offers is a stand-in script on PATH, because choosing one is a settings save like any other.
 */
function settingsProduct(options: { legacy?: Record<string, unknown> } = {}): { product: KnowledgeProduct; file: string; folder: string } {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-settings-race-'));
  writeFileSync(join(folder, MANIFEST_FILE), `schemaVersion: ${PRODUCT_SCHEMA_VERSION}\nid: race\nname: race\n`);
  const file = join(folder, 'store', 'race', 'writer.json');
  if (options.legacy !== undefined) {
    mkdirSync(join(folder, 'store', 'race'), { recursive: true });
    writeFileSync(file, `${JSON.stringify(options.legacy)}\n`);
  }
  const adapter = join(folder, 'codex-acp');
  writeFileSync(adapter, '#!/bin/sh\nexit 99\n');
  chmodSync(adapter, 0o700);
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: join(folder, 'store'), env: { HOME: folder, PATH: folder } });
  return { product, file, folder };
}

test('two settings saved at once both survive, and both answers say so', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    const [pause, editorial] = await Promise.all([
      product.setPauseAfterTokens(111),
      product.setEditorialRequestsPerPage(1),
    ]);
    expect(pause).toEqual({ ok: true, value: 111 });
    expect(editorial).toEqual({ ok: true, value: 1 });
    // The public read path, which is what the settings page shows, holds both fields.
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBe(111);
    expect(view.bounds.editorialRequestsPerPage).toBe(1);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pauseAfterTokens: 111, editorialRequestsPerPage: 1 });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('fifty rounds of overlapping saves never drop a field', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    for (let round = 1; round <= 50; round += 1) {
      const answers = await Promise.all([
        product.setPauseAfterTokens(round),
        product.setEditorialRequestsPerPage(round % 7),
      ]);
      expect(answers).toEqual([{ ok: true, value: round }, { ok: true, value: round % 7 }]);
    }
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBe(50);
    expect(view.bounds.editorialRequestsPerPage).toBe(1);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pauseAfterTokens: 50, editorialRequestsPerPage: 1 });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a save that fails its validation writes nothing, even beside a save that succeeds', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    const [refused, saved] = await Promise.all([
      product.setPauseAfterTokens(0),
      product.setEditorialRequestsPerPage(3),
    ]);
    expect(refused).toMatchObject({ ok: false, status: 400 });
    expect(saved).toEqual({ ok: true, value: 3 });
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBeNull();
    expect(view.bounds.editorialRequestsPerPage).toBe(3);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ editorialRequestsPerPage: 3 });
    // The editorial bound is refused by name as well, at both ends of its range, and nothing is written.
    for (const value of [-1, MAX_EDITORIAL_REQUESTS + 1]) {
      const refusedBound = await product.setEditorialRequestsPerPage(value);
      expect(refusedBound).toMatchObject({ ok: false, status: 400 });
      // The refusal names the setting and its file, as a reader is told what to change.
      expect(refusedBound).toMatchObject({ message: expect.stringContaining(`${file}:1: editorialRequestsPerPage`) });
    }
    // Both ends of the range are settings a person may keep.
    for (const value of [0, MAX_EDITORIAL_REQUESTS]) expect(await product.setEditorialRequestsPerPage(value)).toEqual({ ok: true, value });
    expect(await product.setEditorialRequestsPerPage(3)).toEqual({ ok: true, value: 3 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ editorialRequestsPerPage: 3 });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a role change beside a settings save keeps both: they share one record', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    const [pause, cleared] = await Promise.all([
      product.setPauseAfterTokens(64),
      product.chooseAgent(null, false),
    ]);
    expect(pause).toEqual({ ok: true, value: 64 });
    expect(cleared).toEqual({ ok: true, agent: null });
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBe(64);
    expect(view.chosenAgent).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pauseAfterTokens: 64 });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('switching the pause off removes only the pause, and the save wakes the pages that show it', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    const notices: ChangeNotice[] = [];
    const stop = product.changes.subscribe((notice) => { notices.push(notice); });
    try {
      expect(await product.setPauseAfterTokens(111)).toEqual({ ok: true, value: 111 });
      expect(notices).toHaveLength(1);
      await product.setEditorialRequestsPerPage(4);
      expect(notices).toHaveLength(2);
      expect(await product.setPauseAfterTokens(null)).toEqual({ ok: true, value: null });
      expect(notices).toHaveLength(3);
    } finally {
      stop();
    }
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBeNull();
    expect(view.bounds.editorialRequestsPerPage).toBe(4);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ editorialRequestsPerPage: 4 });
    // The pause is off by default, so removing the last setting would leave nothing to save: an empty record is removed
    // too (the roles' own case below).
    expect(await product.setEditorialRequestsPerPage(DEFAULT_EDITORIAL_REQUESTS_PER_PAGE)).toEqual({ ok: true, value: DEFAULT_EDITORIAL_REQUESTS_PER_PAGE });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the cap and the retries a preparation starts from are saved beside the pause, and an old hard cap is not one', async () => {
  // ALX-3946: the form's two bounds are product settings. A `tokenCap` an older release stored as a hard cap is not a
  // suggestion for the next preparation, so the form's own keys are `runTokenCap` and `runRetries`.
  const { product, file, folder } = settingsProduct({ legacy: { tokenCap: 500 } });
  try {
    expect(await product.setPauseAfterTokens(111)).toEqual({ ok: true, value: 111 });
    expect(await product.setRunTokenCap(300_000)).toEqual({ ok: true, value: 300_000 });
    expect(await product.setRunRetries(0)).toEqual({ ok: true, value: 0 });
    const view = await product.settingsView();
    expect(view.pauseAfterTokens).toBe(111);
    expect(view.tokenCap).toBe(300_000);
    expect(view.retries).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pauseAfterTokens: 111, runTokenCap: 300_000, runRetries: 0, tokenCap: 500 });
    // Null is no limit and the engine's own retries: the keys leave the record, and nothing stored reads as a bound.
    expect(await product.setRunTokenCap(null)).toEqual({ ok: true, value: null });
    expect(await product.setRunRetries(null)).toEqual({ ok: true, value: null });
    expect(await product.settingsView()).toMatchObject({ tokenCap: null, retries: null });
    for (const [save, value] of [[product.setRunTokenCap, 0], [product.setRunTokenCap, 1.5], [product.setRunRetries, -1], [product.setRunRetries, 2.5]] as const) {
      expect(await save.call(product, value) as { ok: boolean }).toMatchObject({ ok: false, status: 400 });
    }
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the writer\'s settings of an older release are read as they were stored, and the roles keep them', async () => {
  // An older release stored the writer's pair at the top level and a hard cap as `tokenCap`; the pair is what the
  // choice reads, and a setting this method does not own is kept beside the roles it writes.
  const { product, file, folder } = settingsProduct({ legacy: { agent: 'codex', model: 'fixture-model', reasoning: 'low', tokenCap: 500 } });
  try {
    expect(await product.chooseAgent('codex', false)).toEqual({ ok: true, agent: { id: 'codex', label: expect.any(String) } });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ agent: 'codex', model: 'fixture-model', reasoning: 'low', tokenCap: 500 });
    for (const role of ['classification', 'analysis', 'editing'] as const) {
      expect(await product.chooseRole(role, 'codex')).toMatchObject({ ok: true, role });
    }
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      agent: 'codex', model: 'fixture-model', reasoning: 'low', tokenCap: 500,
      roles: { classification: { agent: 'codex' }, analysis: { agent: 'codex' }, editing: { agent: 'codex' } },
    });
    // A record left with nothing in it is removed, not stored as an empty object.
    for (const role of ['classification', 'analysis', 'editing'] as const) {
      expect(await product.chooseRole(role, null)).toMatchObject({ ok: true, role, pair: null });
    }
    expect(await product.chooseAgent(null, false)).toEqual({ ok: true, agent: null });
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ tokenCap: 500 });
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a record with nothing left is removed whole', async () => {
  const { product, file, folder } = settingsProduct({ legacy: { roles: { analysis: { agent: 'codex' } } } });
  try {
    expect(await product.chooseRole('analysis', null)).toMatchObject({ ok: true, role: 'analysis', pair: null });
    expect(existsSync(file)).toBe(false);
    // Nothing is left to read, and the settings page still answers its defaults.
    const view = await product.settingsView();
    expect(view.chosenAgent).toBeNull();
    expect(view.pauseAfterTokens).toBeNull();
    expect(view.bounds.editorialRequestsPerPage).toBe(DEFAULT_EDITORIAL_REQUESTS_PER_PAGE);
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a stored bound of an older release that this program refuses is an error naming the file', async () => {
  const { product, folder } = settingsProduct({ legacy: { editorialRequestsPerPage: MAX_EDITORIAL_REQUESTS + 1 } });
  try {
    await expect(product.settingsView()).rejects.toThrow(':1: editorialRequestsPerPage is the most revision requests one page may receive');
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a stored bound of 0 and one at the top of the range are settings, not refusals', async () => {
  for (const stored of [0, MAX_EDITORIAL_REQUESTS]) {
    const { product, folder } = settingsProduct({ legacy: { editorialRequestsPerPage: stored } });
    try {
      expect((await product.settingsView()).bounds.editorialRequestsPerPage).toBe(stored);
    } finally {
      await product.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

test('switching off the only setting leaves an empty record stored, and clearing the agent wakes once', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    expect(await product.setPauseAfterTokens(111)).toEqual({ ok: true, value: 111 });
    expect(await product.setPauseAfterTokens(null)).toEqual({ ok: true, value: null });
    // The bound setters store the record they own, empty or not: removing the file is the roles' own rule below.
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({});
    const notices: ChangeNotice[] = [];
    const stop = product.changes.subscribe((notice) => { notices.push(notice); });
    try {
      expect(await product.chooseAgent(null, false)).toEqual({ ok: true, agent: null });
      // One save is one notice: the roles notify their own save once, and the owner adds nothing.
      expect(notices).toHaveLength(1);
    } finally {
      stop();
    }
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a bound that is not a whole number is refused by the save and by the read', async () => {
  const stored = settingsProduct({ legacy: { editorialRequestsPerPage: 'three' } });
  try {
    await expect(stored.product.settingsView()).rejects.toThrow(':1: editorialRequestsPerPage is the most revision requests one page may receive');
  } finally {
    await stored.product.close();
    rmSync(stored.folder, { recursive: true, force: true });
  }
  const fresh = settingsProduct();
  try {
    for (const value of ['3', 1.5, Number.NaN]) {
      expect(await fresh.product.setEditorialRequestsPerPage(value as unknown as number)).toMatchObject({ ok: false, status: 400 });
    }
    expect(existsSync(fresh.file)).toBe(false);
  } finally {
    await fresh.product.close();
    rmSync(fresh.folder, { recursive: true, force: true });
  }
});

test('clearing a record that was never saved is no error: there is nothing to remove', async () => {
  const { product, file, folder } = settingsProduct();
  try {
    expect(existsSync(file)).toBe(false);
    expect(await product.chooseAgent(null, false)).toEqual({ ok: true, agent: null });
    expect(existsSync(file)).toBe(false);
  } finally {
    await product.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
