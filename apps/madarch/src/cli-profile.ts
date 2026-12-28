import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "madarch", "cli-profiles");
type Profile = { origin: string; token: string; expiresAt: string };

const INVALID_PROFILE = "Invalid CLI profile. Run madarch connect again.";
async function readJson(file: { json(): Promise<unknown> }): Promise<Partial<Profile> | null> {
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

const IPV4_OCTET = /^(?:0|[1-9]\d{0,2})$/;
const LOOPBACK_HOSTS = new Set(["localhost", "[::1]", "::1"]);

function parseIpv4(hostname: string): readonly [number, number] | undefined {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((p) => !IPV4_OCTET.test(p))) return undefined;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? [nums[0] ?? -1, nums[1] ?? -1] : undefined;
}

function isLocalIpv4(first: number, second: number): boolean {
  if (first === 127 || first === 10) return true;
  if (first === 172) return second >= 16 && second <= 31;
  return first === 192 && second === 168;
}

export function isLocalHostname(hostname: string) {
  if (LOOPBACK_HOSTS.has(hostname)) return true;
  const octets = parseIpv4(hostname);
  return octets ? isLocalIpv4(octets[0], octets[1]) : false;
}

export function allowsHttp(hostname: string) {
  return isLocalHostname(hostname) || process.env.MADARCH_ALLOW_INSECURE_HTTP === "1";
}
