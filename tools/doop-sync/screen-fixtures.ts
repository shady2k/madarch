import assert from "node:assert/strict";
import fixtures from "../../design/doop-screen-fixtures.json";
import { callApp } from "../../test-support/app-server.ts";

async function loginCookie(origin: string) {
  const login = await fetch(`${origin}/api/auth/local`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(login.status === 204 && cookie, `Fixture login returned ${String(login.status)}`);
  return cookie;
}

export function substituteIds(value: string, ids: ReadonlyMap<string, string>, encode: (id: string) => string): string {
  return value.replace(/\{([\w-]+)\}/g, (_, key: string) => {
    const id = ids.get(key);
    if (!id) throw new Error(`Unknown seed ID '${key}'`);
    return encode(id);
  });
}

export async function seedScreens(origin: string) {
  const cookie = await loginCookie(origin);
  const ids = new Map<string, string>([["repo-root", process.cwd()]]);
  for (const { input, operation, saveId } of fixtures) {
    const args = substituteIds(JSON.stringify(input), ids, (id) => JSON.stringify(id).slice(1, -1));
    const result = await callApp(origin, ["invoke", operation, args], cookie);
    assert.equal(result.status, 0, `${operation}: ${JSON.stringify(result.output)}`);
    if (saveId) {
      const output = result.output as { value?: { entity?: { id?: string }; id?: string } };
      const id = output.value?.entity?.id ?? output.value?.id;
      assert.ok(id, `${operation} did not return a record ID`);
      ids.set(saveId, id);
    }
  }
  return { cookie, ids };
}
