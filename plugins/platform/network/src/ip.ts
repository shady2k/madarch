import { BlockList, isIP } from "node:net";

type IpRule = readonly [string, BlockList];

function buildList(type: "ipv4" | "ipv6", subnets: readonly (readonly [string, number])[]): BlockList {
  const list = new BlockList();
  for (const [address, prefix] of subnets) list.addSubnet(address, prefix, type);
  return list;
}

const MAPPED_V4_LIST = buildList("ipv6", [["::ffff:0:0", 96]]);
const GLOBAL_UNICAST_V6_LIST = buildList("ipv6", [["2000::", 3]]);

const IPV4_RULES: readonly IpRule[] = [
  ["ipv4-unspecified", buildList("ipv4", [["0.0.0.0", 8]])],
  [
    "ipv4-private",
    buildList("ipv4", [
      ["10.0.0.0", 8],
      ["172.16.0.0", 12],
      ["192.168.0.0", 16],
    ]),
  ],
  ["ipv4-cgnat", buildList("ipv4", [["100.64.0.0", 10]])],
  ["ipv4-loopback", buildList("ipv4", [["127.0.0.0", 8]])],
  ["ipv4-link-local-metadata", buildList("ipv4", [["169.254.0.0", 16]])],
  ["ipv4-ietf-protocol", buildList("ipv4", [["192.0.0.0", 24]])],
  [
    "ipv4-test-net",
    buildList("ipv4", [
      ["192.0.2.0", 24],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
    ]),
  ],
  ["ipv4-6to4-relay", buildList("ipv4", [["192.88.99.0", 24]])],
  ["ipv4-benchmark", buildList("ipv4", [["198.18.0.0", 15]])],
  ["ipv4-multicast", buildList("ipv4", [["224.0.0.0", 4]])],
  ["ipv4-reserved", buildList("ipv4", [["240.0.0.0", 4]])],
];

const IPV6_RULES: readonly IpRule[] = [
  ["ipv6-unspecified", buildList("ipv6", [["::", 128]])],
  ["ipv6-loopback", buildList("ipv6", [["::1", 128]])],
  ["ipv6-ipv4-compatible", buildList("ipv6", [["::", 96]])],
  ["ipv6-ipv4-translated", buildList("ipv6", [["::ffff:0:0:0", 96]])],
  [
    "ipv6-nat64",
    buildList("ipv6", [
      ["64:ff9b::", 96],
      ["64:ff9b:1::", 48],
    ]),
  ],
  ["ipv6-discard", buildList("ipv6", [["100::", 64]])],
  ["ipv6-ietf-protocol", buildList("ipv6", [["2001::", 23]])],
  [
    "ipv6-documentation",
    buildList("ipv6", [
      ["2001:db8::", 32],
      ["3fff::", 20],
    ]),
  ],
  ["ipv6-6to4", buildList("ipv6", [["2002::", 16]])],
  ["ipv6-as112", buildList("ipv6", [["2620:4f:8000::", 48]])],
  ["ipv6-srv6-local", buildList("ipv6", [["5f00::", 16]])],
  ["ipv6-unique-local", buildList("ipv6", [["fc00::", 7]])],
  ["ipv6-link-local", buildList("ipv6", [["fe80::", 10]])],
  ["ipv6-site-local", buildList("ipv6", [["fec0::", 10]])],
  ["ipv6-multicast", buildList("ipv6", [["ff00::", 8]])],
];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

function firstMatch(rules: readonly IpRule[], address: string, type: "ipv4" | "ipv6"): string | undefined {
  return rules.find(([, list]) => list.check(address, type))?.[0];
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
  if (family === 4) return firstMatch(IPV4_RULES, host, "ipv4");
  if (family !== 6) return "ip-invalid";
  if (MAPPED_V4_LIST.check(host, "ipv6")) return firstMatch(IPV4_RULES, host, "ipv6");
  const special = firstMatch(IPV6_RULES, host, "ipv6");
  if (special) return special;
  return GLOBAL_UNICAST_V6_LIST.check(host, "ipv6") ? undefined : "ipv6-non-global";
}
