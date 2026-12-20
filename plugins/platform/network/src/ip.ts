import { isIP } from "node:net";

type CidrRule = readonly [number, number, string];
type Prefix6Rule = readonly [number, number, number, string];

const IPV4_RULES: readonly CidrRule[] = [
  [0x00000000, 8, "ipv4-unspecified"],
  [0x0a000000, 8, "ipv4-private"],
  [0x64400000, 10, "ipv4-cgnat"],
  [0x7f000000, 8, "ipv4-loopback"],
  [0xa9fe0000, 16, "ipv4-link-local-metadata"],
  [0xac100000, 12, "ipv4-private"],
  [0xc0000000, 24, "ipv4-ietf-protocol"],
  [0xc0000200, 24, "ipv4-test-net"],
  [0xc0a80000, 16, "ipv4-private"],
  [0xc6120000, 15, "ipv4-benchmark"],
  [0xc6336400, 24, "ipv4-test-net"],
  [0xcb007100, 24, "ipv4-test-net"],
  [0xe0000000, 4, "ipv4-multicast"],
  [0xf0000000, 4, "ipv4-reserved"],
];

const IPV6_RULES: readonly Prefix6Rule[] = [
  [0xffff, 0x0064, 0xff9b, "ipv6-nat64"],
  [0xffff, 0x2001, 0x0000, "ipv6-teredo"],
  [0xffff, 0x2001, 0x0db8, "ipv6-documentation"],
  [0x0000, 0x2002, 0x0000, "ipv6-6to4"],
  [0x0000, 0xfc00, 0x0000, "ipv6-unique-local"],
  [0x0000, 0xfe80, 0x0000, "ipv6-link-local"],
  [0x0000, 0xfec0, 0x0000, "ipv6-site-local"],
  [0x0000, 0xff00, 0x0000, "ipv6-multicast"],
];

const IPV6_MASKS: Readonly<Record<number, number>> = {
  0x2002: 0xffff,
  0xfc00: 0xfe00,
  0xfe80: 0xffc0,
  0xfec0: 0xffc0,
  0xff00: 0xff00,
};

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

function parseIpv4(raw: string): number | undefined {
  const parts = raw.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (n > 255) return undefined;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function classifyIpv4Int(value: number): string | undefined {
  for (const [base, bits, reason] of IPV4_RULES) {
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    if ((value & mask) === (base & mask)) return reason;
  }
  return undefined;
}

function parseHextets(parts: readonly string[]): number[] | undefined {
  const out: number[] = [];
  for (const part of parts) {
    if (part.includes(".")) {
      const v4 = parseIpv4(part);
      if (v4 === undefined) return undefined;
      out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return undefined;
    out.push(Number.parseInt(part, 16));
  }
  return out;
}

function splitIpv6Parts(raw: string): readonly [string[], string[], boolean] | undefined {
  const halves = raw.toLowerCase().split("::");
  if (halves.length > 2) return undefined;
  const compressed = halves.length === 2;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = compressed && halves[1] ? halves[1].split(":") : [];
  return [left, right, compressed];
}

function expandIpv6(raw: string): readonly number[] | undefined {
  const split = splitIpv6Parts(raw);
  if (!split) return undefined;
  const [leftParts, rightParts, compressed] = split;
  const left = parseHextets(leftParts);
  const right = parseHextets(rightParts);
  if (!left || !right) return undefined;
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (!compressed && missing !== 0)) return undefined;
  return [...left, ...Array.from<number>({ length: missing }).fill(0), ...right];
}

function embeddedIpv4(hextets: readonly number[]): number {
  return (((hextets[6] ?? 0) << 16) | (hextets[7] ?? 0)) >>> 0;
}

const isAllZero = (hextets: readonly number[], end: number): boolean =>
  hextets.slice(0, end).every((part) => part === 0);

const isMappedOrTranslated = (h: readonly number[]): boolean =>
  (isAllZero(h, 5) && h[5] === 0xffff) || (isAllZero(h, 4) && h[4] === 0xffff && h[5] === 0);

function classifyMappedIpv6(h: readonly number[]): string | undefined {
  if (isMappedOrTranslated(h)) return classifyIpv4Int(embeddedIpv4(h));
  if (!isAllZero(h, 6)) return undefined;
  const low = embeddedIpv4(h);
  if (low === 0) return "ipv6-unspecified";
  if (low === 1) return "ipv6-loopback";
  return classifyIpv4Int(low) ?? "ipv6-ipv4-compatible";
}

function matchPrefix6(h0: number, h1: number, rule: Prefix6Rule): boolean {
  const [h1Mask, want0, want1] = rule;
  if (h1Mask !== 0) return h0 === want0 && h1 === want1;
  const h0Mask = IPV6_MASKS[want0] ?? 0xffff;
  return (h0 & h0Mask) === want0;
}

const isDiscardPrefix = (h: readonly number[]): boolean => h[0] === 0x0100 && h.slice(1, 4).every((part) => part === 0);

function classifyIpv6Prefix(h: readonly number[]): string | undefined {
  if (isDiscardPrefix(h)) return "ipv6-discard";
  const matched = IPV6_RULES.find((rule) => matchPrefix6(h[0] ?? 0, h[1] ?? 0, rule));
  return matched?.[3];
}

export function stripHostBrackets(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase().replace(/\.+$/, "");
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

export function isBlockedHostname(hostname: string): boolean {
  const clean = stripHostBrackets(hostname);
  return BLOCKED_HOSTNAMES.has(clean) || clean.endsWith(".localhost");
}

export function classifyBlockedIp(raw: string): string | undefined {
  const host = stripHostBrackets(raw);
  if (host.includes("%")) return "ipv6-zone-id";
  const family = isIP(host);
  if (family === 4) {
    const parsed = parseIpv4(host);
    return parsed === undefined ? "ipv4-invalid" : classifyIpv4Int(parsed);
  }
  if (family !== 6) return "ip-invalid";
  const hextets = expandIpv6(host);
  return hextets ? (classifyMappedIpv6(hextets) ?? classifyIpv6Prefix(hextets)) : "ipv6-invalid";
}
