import assert from "node:assert/strict";
import { test } from "bun:test";
import { pairingStore } from "../plugins/interface/web/src/pairing-store.ts";

test("a claimed grant expires and is not carried into a restarted server", async () => {
  const identity = () => ({ ownerId: "operator", workspaceId: "workspace", revision: "1" });
  const clock = Date.now;
  try {
    Date.now = () => 1000;
    const store = pairingStore(identity);
    const request = store.start();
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
