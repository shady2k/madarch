import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import * as ACP from "@agentclientprotocol/sdk/unstable";
import { adaptSessionUpdate, type EventDraft, extractUsageSample } from "./events.ts";
import { createScopedMcp } from "./mcp.ts";
import * as P from "./process.ts";
const SK =
  /password|passwd|passphrase|secret|authorization|api.?key|cookie|credential|private.?key|access.?token|auth.?token|refresh.?token|session.?token|bearer|capability|grant/i;
const safePrompt = (goal: string, ctx: Readonly<Record<string, unknown>>) =>
  JSON.stringify({ goal, context: ctx }, (k, v: unknown) => (k && SK.test(k) ? "[REDACTED]" : v));
const deny = () => Promise.reject(ACP.RequestError.methodNotFound("denied"));
const raceAbort = <T>(work: Promise<T>, sig: AbortSignal): Promise<T> => {
  if (sig.aborted) return Promise.reject(new AiError("cancelled", "ACP session cancelled"));
  const ab = Promise.withResolvers<T>();
  const on = () => {
    ab.reject(new AiError("cancelled", "ACP session cancelled"));
  };
  sig.addEventListener("abort", on, { once: true });
  work.catch(() => undefined);
  return Promise.race([work, ab.promise]).finally(() => {
    sig.removeEventListener("abort", on);
  });
};
export type RunCtx = {
  profile: P.AcpProfile;
  input: A.AiProviderOpenInput;
  samples: A.AiUsageSample[];
  obs: A.AiRunObserver;
  seq: () => number;
  chain: Promise<void>;
  updateErr: unknown;
  sessionId?: string;
  child?: P.AcpChildProcess;
  mcpClose?: () => Promise<void>;
  sendCancel?: () => Promise<void>;
  connClose?: () => void;
  cancelled: boolean;
  cancelReason?: string;
};
const emit = (s: RunCtx, d: EventDraft) =>
  Promise.resolve(
    s.obs.onEvent(
      Object.freeze({ ...d, runId: s.input.runId, sequence: s.seq(), timestamp: new Date().toISOString() }),
    ),
  );
const push = (s: RunCtx, ac: AbortController, params: unknown) => {
  s.chain = s.chain.then(async () => {
    try {
      const { draft, sample } = adaptSessionUpdate(params);
      if (sample) s.samples.push(sample);
      if (draft) await emit(s, draft);
    } catch (e) {
      s.updateErr ??= e;
      ac.abort(e);
    }
  });
};
const openConn = (s: RunCtx, mcp: ACP.McpOverAcpProvider, ac: AbortController, sp?: P.AcpProcessSpawner) => {
  s.child = P.spawnAcpChild(s.profile, sp);
  const st = P.toWebStreams(s.child);
  const conn = ACP.client({ name: "madarch-acp" })
    .onRequest(ACP.MCP_MESSAGE_METHOD, mcp.handleRequest)
    .onRequest(ACP.methods.client.session.requestPermission, () => ({ outcome: { outcome: "cancelled" } }))
    .onRequest(ACP.methods.client.fs.readTextFile, deny)
    .onRequest(ACP.methods.client.fs.writeTextFile, deny)
    .onRequest(ACP.methods.client.terminal.create, deny)
    .onNotification(ACP.methods.client.session.update, (ctx) => {
      push(s, ac, ctx.params);
    })
    .connect(ACP.ndJsonStream(st.writable, st.readable));
  s.connClose = () => {
    conn.close();
  };
  return conn;
};
export async function executeAcpPrompt(
  s: RunCtx,
  ac: AbortController,
  sig: AbortSignal,
  sp?: P.AcpProcessSpawner,
): Promise<string> {
  const [mcp, cwd] = [new ACP.McpOverAcpProvider(), s.profile.cwd ?? process.cwd()];
  const conn = openConn(s, mcp, ac, sp);
  await raceAbort(
    conn.agent.request(ACP.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} }),
    sig,
  );
  const onR = (r: A.AiAuditReceipt) => {
    s.chain = s.chain.then(() => emit(s, { kind: "tool-update", tool: r.tool, receipt: r }));
  };
  const scoped = createScopedMcp(mcp, conn.agent, s.input.tools, s.input.mcpGrant, () => s.sessionId, onR);
  s.mcpClose = scoped.close;
  const mcpServers = [scoped.registration.declaration as unknown as ACP.McpServer];
  const created = await raceAbort(
    conn.agent.request<ACP.NewSessionResponse>(ACP.methods.agent.session.new, { cwd, mcpServers }),
    sig,
  );
  s.sessionId = created.sessionId;
  s.sendCancel = () => conn.agent.notify(ACP.methods.agent.session.cancel, { sessionId: created.sessionId });
  await emit(s, { kind: "started" });
  const prompt = [{ type: "text" as const, text: safePrompt(s.input.goal, s.input.context) }];
  const resp = await raceAbort(
    conn.agent.request<ACP.PromptResponse>(ACP.methods.agent.session.prompt, { sessionId: created.sessionId, prompt }),
    sig,
  );
  const sample = extractUsageSample(resp._meta);
  if (sample) {
    s.samples.push(sample);
    await emit(s, { kind: "usage", usage: sample });
  }
  return resp.stopReason;
}
