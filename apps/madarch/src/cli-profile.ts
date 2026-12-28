import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "madarch", "cli-profiles");
type Profile = { origin: string; token: string; expiresAt: string };

const INVALID_PROFILE = "Invalid CLI profile. Run madarch connect again.";
async function readJson(file: ReturnType<typeof Bun.file>): Promise<Partial<Profile> | null> {
  try {
    return (await file.json()) as Partial<Profile> | null;
  } catch {
    throw new Error(INVALID_PROFILE);
  }
}
function parseProfile(value: Partial<Profile> | null): Profile {
  const { origin, token, expiresAt } = value ?? {};
  if (typeof origin !== "string" || typeof token !== "string" || typeof expiresAt !== "string")
    throw new Error(INVALID_PROFILE);
  try {
    return { origin: serverOrigin(origin), token, expiresAt };
  } catch {
    throw new Error(INVALID_PROFILE);
  }
}
export async function readProfile(adapter: "cli" | "mcp" = "cli"): Promise<Profile | undefined> {
  const file = Bun.file(join(configDir(), adapter === "cli" ? "active.json" : "mcp.json"));
  if (!(await file.exists())) return undefined;
  return parseProfile(await readJson(file));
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
  throw new Error("Use HTTPS for a public API origin");
}

const hasExtra = (url: URL) => url.username || url.password || url.pathname !== "/" || url.search || url.hash;

function isIpv4Address(hostname: string): boolean {
  const parts = hostname.split(".");
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

export function isLocalHostname(hostname: string) {
  if (["localhost", "[::1]", "::1"].includes(hostname)) return true;
  if (!isIpv4Address(hostname)) return false;
  const [first, second] = hostname.split(".");
  switch (first) {
    case "127":
    case "10":
      return true;
    case "172":
      return Number(second) >= 16 && Number(second) <= 31;
    case "192":
      return second === "168";
    default:
      return false;
  }
}

export function allowsHttp(hostname: string) {
  return isLocalHostname(hostname) || process.env.MADARCH_ALLOW_INSECURE_HTTP === "1";
}
