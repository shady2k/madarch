import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "madarch", "cli-profiles");
type Profile = { origin: string; token: string; expiresAt: string };

export async function readProfile(adapter: "cli" | "mcp" = "cli"): Promise<Profile | undefined> {
  const file = Bun.file(join(configDir(), adapter === "cli" ? "active.json" : "mcp.json"));
  if (!(await file.exists())) return undefined;
  const value = (await file.json()) as Partial<Profile> | null;
  if (typeof value?.origin !== "string" || typeof value.token !== "string" || typeof value.expiresAt !== "string")
    throw new Error("Invalid CLI profile. Run madarch connect again.");
  return { origin: serverOrigin(value.origin), token: value.token, expiresAt: value.expiresAt };
}

export async function saveProfile(profile: Profile, adapter: "cli" | "mcp" = "cli") {
  const dir = configDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.profile-${crypto.randomUUID()}`);
  const file = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(profile));
    } finally {
      await file.close();
    }
    await fs.rename(temp, join(dir, adapter === "cli" ? "active.json" : "mcp.json"));
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export function serverOrigin(raw: string) {
  const url = URL.parse(raw);
  if (!url || hasExtra(url)) throw new Error("Expected an API origin without credentials, path or query");
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && allowsHttp(url.hostname)) return url.origin;
  throw new Error("Use HTTPS for a non-loopback API origin");
}

const hasExtra = (url: URL) => url.username || url.password || url.pathname !== "/" || url.search || url.hash;

export function allowsHttp(hostname: string) {
  return ["127.0.0.1", "[::1]", "localhost"].includes(hostname) || process.env.MADARCH_ALLOW_INSECURE_HTTP === "1";
}
