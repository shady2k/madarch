import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebFixture } from "./web-fixture.ts";

const dir = await mkdtemp(join(tmpdir(), "madarch-web-locales-"));
const overlay = join(dir, "locales.json");
const port = 17827;
const { start, stop } = createWebFixture(port, false, overlay);
beforeAll(start);
afterAll(async () => {
  await stop();
  await rm(dir, { recursive: true, force: true });
});

test("serves a valid locale overlay and rejects invalid namespace and entry values", async () => {
  const url = `http://127.0.0.1:${String(port)}/api/locales`;
  const value = { web: { "fr-CA": { title: "Espace" } } };
  await Bun.write(overlay, JSON.stringify(value));
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(value);
  for (const invalid of [{ web: null }, { web: [] }, { web: { "fr-CA": { title: 1 } } }]) {
    await Bun.write(overlay, JSON.stringify(invalid));
    expect((await fetch(url)).status).toBe(503);
  }
});
