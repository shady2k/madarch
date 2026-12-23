const pendingMs = 5 * 60_000;
const grantMs = 24 * 60 * 60_000;
const mint = () => crypto.randomUUID();
const key = () => mint() + mint();
const digest = async (value: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toHex();

type Identity = { workspaceId: string; revision: string; ownerId: string };
type Adapter = "cli" | "mcp";
type Pending = { adapter: Adapter; code: string; expires: number; access?: Identity };
type Grant = Identity & { adapter: Adapter; principalId: string; expires: number };
const same = (a: Identity, b?: Identity) =>
  b?.workspaceId === a.workspaceId && b.revision === a.revision && b.ownerId === a.ownerId;

function prune(map: Map<string, { expires: number }>) {
  const now = Date.now();
  for (const [id, row] of map) if (row.expires <= now) map.delete(id);
}
export function pairingStore(identity: () => Identity | undefined) {
  const [pending, grants] = [new Map<string, Pending>(), new Map<string, Grant>()];
  return {
    start(adapter: Adapter = "cli") {
      prune(pending);
      if (!identity() || pending.size >= 32) return undefined;
      const claim = key();
      const code = mint();
      pending.set(claim, { adapter, code, expires: Date.now() + pendingMs });
      return { code, claim };
    },
    approve(code: string) {
      prune(pending);
      const access = identity();
      const entry = [...pending.values()].find((row) => row.code === code && !row.access);
      if (!entry || !access) return false;
      entry.access = access;
      return true;
    },
    async claim(claim: string) {
      const token = key();
      const hash = await digest(token);
      prune(grants);
      prune(pending);
      const entry = pending.get(claim);
      if (!entry?.access || !same(entry.access, identity()) || grants.size >= 128) return undefined;
      pending.delete(claim);
      const expires = Date.now() + grantMs;
      grants.set(hash, { ...entry.access, principalId: `${entry.adapter}:${mint()}`, adapter: entry.adapter, expires });
      return { token, expiresAt: new Date(expires).toISOString() };
    },
    async authenticate(token: string) {
      const hash = await digest(token);
      prune(grants);
      const row = grants.get(hash);
      if (!row || !same(row, identity())) return undefined;
      return { ...row, live: () => Date.now() < row.expires && same(row, identity()) };
    },
  };
}
