import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  agent,
  McpOverAcpCaller,
  methods,
  ndJsonStream,
  type NewSessionResponse,
} from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import type { AcpChildProcess, AcpProcessSpawner } from "../plugins/ai/acp/src/process.ts";

export type MockAcpClient = Parameters<McpOverAcpCaller["request"]>[0] & {
  request(method: string, params: unknown): Promise<unknown>;
};
export type MockAgentBehavior = (ctx: {
  promptText: string;
  mcpServerId: string;
  caller: McpOverAcpCaller;
  client: MockAcpClient;
  sessionId: string;
  notify: (update: Record<string, unknown>) => Promise<void>;
  signal: AbortSignal;
}) => Promise<{ stopReason?: string; meta?: Record<string, unknown> }>;
interface MockChildCtrl {
  child: AcpChildProcess;
  exited: () => boolean;
  signals: NodeJS.Signals[];
  forceExit: (code?: number | null) => void;
}
class FakeChild extends EventEmitter implements AcpChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: NodeJS.Signals[] = [];
  constructor(private readonly opts: { unreapable?: boolean; ignoreGrace?: boolean }) {
    super();
    this.stdin.once("finish", () => {
      if (!opts.unreapable && !opts.ignoreGrace) this.finish(0, null);
    });
  }
  finish(code: number | null, sig: NodeJS.Signals | null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    [this.exitCode, this.signalCode] = [code, sig];
    this.stdout.end();
    this.emit("exit", code, sig);
  }
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    if (this.opts.unreapable) return false;
    this.finish(null, signal);
    return true;
  }
}
const toStream = (child: FakeChild) =>
  ndJsonStream(
    new WritableStream({
      write: (c) => {
        child.stdout.write(c);
      },
    }),
    new ReadableStream({
      start: (ctl) => {
        child.stdin.on("data", (d: Uint8Array) => {
          ctl.enqueue(d);
        });
        child.stdin.on("end", () => {
          ctl.close();
        });
      },
    }),
  );
function wireAgent(
  behavior: MockAgentBehavior,
  seenPrompts: string[],
  configOptions?: NewSessionResponse["configOptions"],
) {
  const [caller, servers, cancelAc] = [
    new McpOverAcpCaller({ clientInfo: { name: "mock-agent", version: "1.0.0" } }),
    new Map<string, string>(),
    new AbortController(),
  ];
  return agent({ name: "mock-acp-agent" })
    .onNotification(methods.agent.session.cancel, () => {
      cancelAc.abort();
    })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
    .onRequest(methods.agent.session.new, (ctx) => {
      const list = ctx.params.mcpServers as { name: string; serverId?: string }[];
      servers.set("s-1", list[0]?.serverId ?? "");
      return { sessionId: "s-1", ...(configOptions === undefined ? {} : { configOptions }) };
    })
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      const text = (ctx.params.prompt as { text?: string }[])[0]?.text ?? "";
      seenPrompts.push(text);
      const notify = (update: Record<string, unknown>) =>
        ctx.client.notify(methods.client.session.update, { sessionId: ctx.params.sessionId, update } as never);
      const res = await behavior({
        promptText: text,
        mcpServerId: servers.get(ctx.params.sessionId) ?? "",
        caller,
        client: ctx.client as unknown as MockAcpClient,
        sessionId: ctx.params.sessionId,
        notify,
        signal: AbortSignal.any([ctx.signal, cancelAc.signal]),
      });
      return { stopReason: (res.stopReason ?? "end_turn") as "end_turn", ...(res.meta ? { _meta: res.meta } : {}) };
    });
}
export function createMockAcpSpawner(
  behavior: MockAgentBehavior,
  opts: {
    unreapable?: boolean;
    ignoreGrace?: boolean;
    configOptions?: NewSessionResponse["configOptions"];
    captureEnv?: (env: NodeJS.ProcessEnv) => void;
  } = {},
): { spawn: AcpProcessSpawner; children: MockChildCtrl[]; seenPrompts: string[] } {
  const [children, seenPrompts]: [MockChildCtrl[], string[]] = [[], []];
  const spawn: AcpProcessSpawner = (_cmd, _args, spawnOpts) => {
    opts.captureEnv?.(spawnOpts.env);
    const child = new FakeChild(opts);
    children.push({
      child,
      exited: () => child.exitCode !== null || child.signalCode !== null,
      signals: child.signals,
      forceExit: (code = 0) => {
        child.finish(code, null);
      },
    });
    wireAgent(behavior, seenPrompts, opts.configOptions).connect(toStream(child));
    return child;
  };
  return { spawn, children, seenPrompts };
}
