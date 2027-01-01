import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isLocalHostname, readProfile, saveProfile, serverOrigin } from "../apps/madarch/src/cli-profile.ts";

void test("CLI and MCP profiles validate persisted JSON before returning the profile", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "madarch-profile-"));
  const prev = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  t.after(async () => {
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prev;
    await rm(home, { recursive: true, force: true });
  });

  assert.equal(await readProfile(), undefined);
  const profile = { origin: "https://example.com/", token: "test-token", expiresAt: "2030-01-01T00:00:00Z" };
  await saveProfile(profile, "mcp");
  assert.deepEqual(await readProfile("mcp"), { ...profile, origin: "https://example.com" });
  assert.equal(await readProfile(), undefined);

  const dir = join(home, "madarch", "cli-profiles");
  for (const json of [
    "{",
    "null",
    "[]",
    "{}",
    JSON.stringify({ ...profile, token: 1 }),
    JSON.stringify({ ...profile, origin: "bad" }),
  ]) {
    await writeFile(join(dir, "active.json"), json);
    await assert.rejects(readProfile(), { message: "Invalid CLI profile. Run madarch connect again." });
  }
});

const LOCAL_HOSTS = [
  "localhost",
  "::1",
  "[::1]",
  "127.0.0.0",
  "127.0.0.1",
  "127.255.255.255",
  "10.0.0.0",
  "10.1.2.3",
  "10.255.255.255",
  "172.16.0.0",
  "172.20.10.5",
  "172.31.255.255",
  "192.168.0.0",
  "192.168.0.25",
  "192.168.255.255",
];

const NON_LOCAL_HOSTS = [
  "",
  "0.0.0.0",
  "1.1.1.1",
  "8.8.8.8",
  "9.255.255.255",
  "11.0.0.0",
  "100.64.0.1",
  "126.255.255.255",
  "128.0.0.0",
  "169.254.1.1",
  "172.15.255.255",
  "172.32.0.0",
  "192.167.255.255",
  "192.169.0.0",
  "127.0.0.256",
  "127.256.0.1",
  "192.168.1.999",
  "10.0.0.1000",
  "127.00.0.1",
  "127.0.0.01",
  "010.0.0.1",
  "172.016.0.1",
  "192.168.00.1",
  "127.0.0.00",
  "+127.0.0.1",
  "127.+0.0.1",
  "127.-1.0.1",
  "-127.0.0.1",
  " 127.0.0.1",
  "127.0.0.1 ",
  "127. 0.0.1",
  "127.0.0.1\n",
  "127.0.0.1.",
  ".127.0.0.1",
  "127..0.1",
  "127.0.0",
  "127.0.0.1.1",
  "127.0.0.1:7823",
  "127.0.0.1/24",
  "0x7f.0.0.1",
  "127.0.0.a",
  "127.0.0.1e0",
  "LOCALHOST",
  "localhost.",
  " localhost",
  "localhost ",
  "localhost.example.com",
  "evil.localhost",
  " ::1",
  "::1 ",
  "[::1]:7823",
  "::2",
  "[::2]",
  "fe80::1",
  "[fe80::1]",
  "::ffff:127.0.0.1",
  "[::ffff:127.0.0.1]",
  "example.com",
];

void test("isLocalHostname accepts only exact loopback and RFC1918 IPv4 hosts", () => {
  for (const host of LOCAL_HOSTS) assert.equal(isLocalHostname(host), true, `expected local: ${JSON.stringify(host)}`);
  for (const host of NON_LOCAL_HOSTS)
    assert.equal(isLocalHostname(host), false, `expected non-local: ${JSON.stringify(host)}`);
});

void test("serverOrigin enforces HTTPS for non-local HTTP origins", () => {
  const prev = process.env.MADARCH_ALLOW_INSECURE_HTTP;
  delete process.env.MADARCH_ALLOW_INSECURE_HTTP;
  try {
    assert.equal(serverOrigin("http://localhost:7823"), "http://localhost:7823");
    assert.equal(serverOrigin("http://127.0.0.1:7823"), "http://127.0.0.1:7823");
    assert.equal(serverOrigin("http://[::1]:7823"), "http://[::1]:7823");
    assert.equal(serverOrigin("http://192.168.0.25:7823"), "http://192.168.0.25:7823");
    assert.equal(serverOrigin("https://example.com"), "https://example.com");
    assert.throws(() => serverOrigin("http://example.com"), /Use HTTPS/);
    assert.throws(() => serverOrigin("http://172.32.0.1:7823"), /Use HTTPS/);
    assert.throws(() => serverOrigin("http://192.169.0.1:7823"), /Use HTTPS/);
  } finally {
    if (prev === undefined) delete process.env.MADARCH_ALLOW_INSECURE_HTTP;
    else process.env.MADARCH_ALLOW_INSECURE_HTTP = prev;
  }
});
