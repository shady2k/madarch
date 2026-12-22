import { homedir } from "node:os";
import { join } from "node:path";

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "madarch", "cli-profiles");
export type Profile = { origin: string; token: string; expiresAt: string };

export async function readProfile(): Promise<Profile | undefined> {
  const file = Bun.file(join(configDir(), "active.json"));
  if (!(await file.exists())) return undefined;
  const value = (await file.json()) as Partial<Profile> | null;
  if (typeof value?.origin !== "string" || typeof value.token !== "string" || typeof value.expiresAt !== "string")
    throw new Error("Invalid CLI profile. Run madarch connect again.");
  return { origin: serverOrigin(value.origin), token: value.token, expiresAt: value.expiresAt };
}

export async function saveProfile(profile: Profile) {
  const dir = configDir();
  const temp = Bun.file(join(dir, `.profile-${crypto.randomUUID()}`));
  await Bun.write(temp, JSON.stringify(profile), { mode: 0o600, createPath: true });
  try {
    await Bun.write(Bun.file(join(dir, "active.json")), temp, { mode: 0o600 });
  } finally {
    await temp.unlink();
  }
}

export function serverOrigin(raw: string) {
  const url = URL.parse(raw);
  if (!url || hasExtra(url)) throw new Error("Expected an API origin without credentials, path or query");
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return url.origin;
  throw new Error("Use HTTPS for a non-loopback API origin");
}

const hasExtra = (url: URL) => url.username || url.password || url.pathname !== "/" || url.search || url.hash;
