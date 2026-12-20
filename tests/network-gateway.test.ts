import { expect, test } from "bun:test";
import { NetworkError, type NetworkErrorCode } from "../packages/contracts/network/src/index.ts";
import {
  classifyBlockedIp,
  createNetworkGateway,
  type NetworkTransport,
  type NetworkTransportRequest,
  type NetworkTransportResponse,
  type ResolvedAddress,
} from "../plugins/platform/network/src/index.ts";

const PUBLIC_IP: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const encoder = new TextEncoder();

function mockTransport(
  handler: (req: NetworkTransportRequest) => NetworkTransportResponse | Promise<NetworkTransportResponse>,
): { transport: NetworkTransport; calls: NetworkTransportRequest[] } {
  const calls: NetworkTransportRequest[] = [];
  return {
    calls,
    transport: {
      send(req) {
        calls.push(req);
        return Promise.resolve(handler(req));
      },
    },
  };
}

const resolveMap =
  (map: Record<string, readonly ResolvedAddress[]>) =>
  (host: string): Promise<readonly ResolvedAddress[]> =>
    Promise.resolve(map[host] ?? []);

async function expectCode(promise: Promise<unknown>, code: NetworkErrorCode): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).code).toBe(code);
    return;
  }
  throw new Error(`Expected NetworkError(${code})`);
}

test("classifyBlockedIp blocks private, loopback, link-local, metadata, and mapped IPv6", () => {
  const blocked = [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.5.4",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "64:ff9b::127.0.0.1",
    "2002:7f00:0001::",
    "fc00::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
  ];
  for (const ip of blocked) expect(classifyBlockedIp(ip)).toBeDefined();
});

test("classifyBlockedIp allows public IPv4 and IPv6 addresses", () => {
  expect(classifyBlockedIp("93.184.216.34")).toBeUndefined();
  expect(classifyBlockedIp("1.1.1.1")).toBeUndefined();
  expect(classifyBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBeUndefined();
  expect(classifyBlockedIp("::ffff:93.184.216.34")).toBeUndefined();
});

test("blocks DNS resolving to private or mixed public+private records", async () => {
  const { transport, calls } = mockTransport(() => ({ status: 200, headers: {}, body: new Uint8Array() }));
  const gw = createNetworkGateway({
    transport,
    resolveHost: resolveMap({
      "internal.example": [{ address: "10.0.0.5", family: 4 }],
      "mixed.example": [PUBLIC_IP, { address: "169.254.169.254", family: 4 }],
    }),
  });
  await expectCode(gw.request({ url: "https://internal.example/hook" }), "SSRF_BLOCKED");
  await expectCode(gw.request({ url: "https://mixed.example/hook" }), "SSRF_BLOCKED");
  await expectCode(gw.request({ url: "https://localhost/admin" }), "SSRF_BLOCKED");
  await expectCode(gw.request({ url: "https://metadata.google.internal/computeMetadata/v1/" }), "SSRF_BLOCKED");
  expect(calls).toHaveLength(0);
});

test("blocks http by default and prevents caller override when disabled", async () => {
  const { transport } = mockTransport(() => ({ status: 200, headers: {}, body: new Uint8Array() }));
  const gw = createNetworkGateway({
    transport,
    allowHttp: false,
    resolveHost: resolveMap({ "a.example": [PUBLIC_IP] }),
  });
  await expectCode(gw.request({ url: "http://a.example/x", allowHttp: true }), "PROTOCOL_BLOCKED");
  await expectCode(gw.request({ url: "file:///etc/passwd" }), "PROTOCOL_BLOCKED");
  await expectCode(gw.request({ url: "https://user:pass@a.example/x" }), "INVALID_URL");
});

test("pins validated DNS address and logs redacted URL without secrets", async () => {
  const logs: Array<{ message: string; fields?: Readonly<Record<string, unknown>> }> = [];
  const { transport, calls } = mockTransport(() => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: encoder.encode('{"ok":true}'),
  }));
  const gw = createNetworkGateway(
    { transport, resolveHost: resolveMap({ "hook.example": [PUBLIC_IP] }), now: () => 1_000 },
    { log: (message, fields) => logs.push({ message, ...(fields ? { fields } : {}) }) },
  );
  const res = await gw.request({
    url: "https://hook.example/events?token=topsecret",
    method: "POST",
    headers: { Authorization: "Bearer secret-123" },
    body: "payload-secret",
  });
  expect(res.status).toBe(200);
  expect(calls[0]?.pinned).toEqual(PUBLIC_IP);
  const logged = JSON.stringify(logs);
  expect(logged).toContain("https://hook.example/events");
  expect(logged).not.toContain("topsecret");
  expect(logged).not.toContain("secret-123");
  expect(logged).not.toContain("payload-secret");
});

test("blocks SSRF redirects and strips sensitive headers across origins", async () => {
  const { transport, calls } = mockTransport((req) => {
    if (req.url.hostname === "a.example") {
      return { status: 302, headers: { location: "https://b.example/target" }, body: new Uint8Array() };
    }
    if (req.url.hostname === "evil.example") {
      return { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data" }, body: new Uint8Array() };
    }
    return { status: 200, headers: {}, body: encoder.encode("done") };
  });
  const gw = createNetworkGateway({
    transport,
    resolveHost: resolveMap({ "a.example": [PUBLIC_IP], "b.example": [PUBLIC_IP], "evil.example": [PUBLIC_IP] }),
  });
  const res = await gw.request({
    url: "https://a.example/start",
    method: "POST",
    headers: { Authorization: "Bearer token", "X-Madarch-Signature": "sha256=abc", "X-Trace": "1" },
    body: "hello",
  });
  expect(res.redirects).toBe(1);
  expect(calls[1]?.method).toBe("GET");
  expect(calls[1]?.body).toBeUndefined();
  expect(calls[1]?.headers.authorization).toBeUndefined();
  expect(calls[1]?.headers["x-madarch-signature"]).toBeUndefined();
  expect(calls[1]?.headers["x-trace"]).toBe("1");
  await expectCode(gw.request({ url: "https://evil.example/go" }), "SSRF_BLOCKED");
});

test("enforces redirect limit, body limit, timeout, and caller abort", async () => {
  const loopTransport = mockTransport(() => ({
    status: 307,
    headers: { location: "https://loop.example/next" },
    body: new Uint8Array(),
  })).transport;
  const gw = createNetworkGateway({
    transport: loopTransport,
    maxRequestBytes: 5,
    maxRedirects: 2,
    resolveHost: resolveMap({ "loop.example": [PUBLIC_IP] }),
  });
  await expectCode(gw.request({ url: "https://loop.example/start" }), "TOO_MANY_REDIRECTS");
  await expectCode(gw.request({ url: "https://loop.example/start", body: "123456" }), "REQUEST_TOO_LARGE");

  const slowTransport: NetworkTransport = {
    send: (req) =>
      new Promise((_resolve, reject) => {
        req.signal.addEventListener("abort", () => {
          const reason: unknown = req.signal.reason;
          reject(reason instanceof Error ? reason : new Error("aborted"));
        });
      }),
  };
  const slowGw = createNetworkGateway({
    transport: slowTransport,
    resolveHost: resolveMap({ "slow.example": [PUBLIC_IP] }),
  });
  await expectCode(slowGw.request({ url: "https://slow.example/wait", timeoutMs: 15 }), "TIMEOUT");
  const controller = new AbortController();
  controller.abort("stopped");
  await expectCode(slowGw.request({ url: "https://slow.example/wait", signal: controller.signal }), "ABORTED");
});
