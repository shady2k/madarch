import assert from "node:assert/strict";
import { test } from "bun:test";
import { pairingStore } from "../plugins/interface/web/src/pairing-store.ts";

test("a claimed grant expires and is not carried into a restarted server", async () => {
  const identity = () => ({ ownerId: "operator", workspaceId: "workspace", revision: "1" });
  const clock = Date.now;
  try {
    Date.now = () => 1000;
    const store = pairingStore(identity);
    const request = await store.start();
    assert.ok(request);
    assert.equal(await store.claim(request.claim), undefined);
    assert.equal(store.approve(request.code), true);
    const grant = await store.claim(request.claim);
    assert.ok(grant);
    assert.equal(await store.claim(request.claim), undefined);
    assert.equal(await pairingStore(identity).authenticate(grant.token), undefined);
    const access = await store.authenticate(grant.token);
    assert.ok(access);
    assert.equal(access.live(), true);
    Date.now = () => Date.parse(grant.expiresAt);
    assert.equal(access.live(), false);
    assert.equal(await store.authenticate(grant.token), undefined);
  } finally {
    Date.now = clock;
  }
});

test("approved rotation preserves agent identity and invalidates the previous token", async () => {
  const store = pairingStore(() => ({ ownerId: "operator", workspaceId: "workspace", revision: "1" }));
  const start = async (previous?: string) => {
    const request = await store.start("cli", previous);
    assert.ok(request);
    assert.equal(store.approve(request.code), true);
    const grant = await store.claim(request.claim);
    assert.ok(grant);
    return grant.token;
  };
  const oldToken = await start();
  const oldGrant = await store.authenticate(oldToken);
  assert.ok(oldGrant);
  const newToken = await start(oldToken);
  assert.equal(oldGrant.live(), false);
  assert.equal(await store.authenticate(oldToken), undefined);
  assert.equal((await store.authenticate(newToken))?.principalId, oldGrant.principalId);
  assert.equal(store.revoke(oldGrant.principalId), true);
  assert.equal(await store.authenticate(newToken), undefined);
});
