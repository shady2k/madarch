import { redactValue } from "@madarch/ai-run-support";
import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import * as ACP from "@agentclientprotocol/sdk/unstable";
import { adaptSessionUpdate, type EventDraft, extractUsageSample } from "./events.ts";
import { createScopedMcp } from "./mcp.ts";
import * as P from "./process.ts";
const safePrompt = (goal: string, ctx: A.AiProviderOpenInput["context"]) =>
  JSON.stringify(redactValue({ goal, context: ctx }));
export const acpErrorCode = (error: Error | undefined): AiError["code"] =>
  error instanceof AiError ? error.code : error instanceof ACP.RequestError ? "protocol_error" : "transport_error";
const deny = () => Promise.reject(ACP.RequestError.methodNotFound("denied"));
export const raceAbort = <T>(work: Promise<T>, sig: AbortSignal): Promise<T> => {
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
  contextWindow?: A.AiContextWindow;
  obs: A.AiRunObserver;
  seq: () => number;
  chain: Promise<void>;
  fatalErr: AiError["code"] | undefined;
  sessionId?: string;
  child?: P.AcpChildProcess;
  mcpClose?: () => Promise<void>;
  sendCancel?: () => Promise<void>;
  sendNotify?: (message: string) => Promise<void>;
  promptActive?: boolean;
  inNotifyPrompt?: boolean;
  pendingNotify?: string | undefined;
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
const shouldEmit = (draft: EventDraft | undefined, fromNotify: boolean): draft is EventDraft =>
  draft !== undefined && !(fromNotify && draft.kind === "message");
const push = (s: RunCtx, ac: AbortController, params: object) => {
  const fromNotify = Boolean(s.inNotifyPrompt);
  s.chain = s.chain.then(async () => {
    try {
      const { draft, sample, contextWindow } = adaptSessionUpdate(params);
      if (sample) s.samples.push(sample);
      if (contextWindow) s.contextWindow = contextWindow;
      // Do not merge message chunks from a turn-boundary warning prompt into the main turn JSON stream.
      if (shouldEmit(draft, fromNotify)) await emit(s, draft);
    } catch (e) {
      s.fatalErr ??= acpErrorCode(e instanceof Error ? e : undefined);
      ac.abort(e);
    }
  });
};
const openConn = (s: RunCtx, mcp: ACP.McpOverAcpProvider, ac: AbortController, sp?: P.AcpProcessSpawner) => {
  s.child = P.spawnAcpChild(s.profile, sp, (err) => {
    const code = err.code === "ENOENT" ? "provider_unavailable" : "transport_error";
    const fail = new AiError(code, "ACP child spawn failed");
    s.fatalErr ??= fail.code;
    ac.abort(fail);
  });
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
async function applyConfig(
  conn: ReturnType<typeof openConn>,
  input: RunCtx["input"],
  created: ACP.NewSessionResponse,
  sig: AbortSignal,
): Promise<void> {
  const config = [
    ["model", input.model],
    ["thought_level", input.thoughtLevel],
  ] as const;
  for (const [key, value] of config) {
    if (!value) continue;
    const option = created.configOptions?.find(
      (candidate) => candidate.type === "select" && candidate.category === key,
    );
    if (option) {
      await raceAbort(
        conn.agent.request(ACP.methods.agent.session.setConfigOption, {
          sessionId: created.sessionId,
          configId: option.id,
          value,
        }),
        sig,
      );
    } else if (key === "model") {
      await raceAbort(conn.agent.request("session/set_model", { sessionId: created.sessionId, modelId: value }), sig);
    } else {
      throw new AiError("provider_error", "ACP reasoning option unavailable");
    }
  }
}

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
  const scoped = createScopedMcp(mcp, conn.agent, s.input.tools, s.input.mcpGrant, () => s.sessionId);
  s.mcpClose = scoped.close;
  const mcpServers = [scoped.registration.declaration];
  const created = await raceAbort(
    conn.agent.request<ACP.NewSessionResponse>(ACP.methods.agent.session.new, { cwd, mcpServers }),
    sig,
  );
  s.sessionId = created.sessionId;
  await applyConfig(conn, s.input, created, sig);
  s.sendCancel = () => conn.agent.notify(ACP.methods.agent.session.cancel, { sessionId: created.sessionId });
  const sendBoundaryNotify = async (message: string) => {
    if (s.cancelled || sig.aborted) return;
    s.promptActive = true;
    s.inNotifyPrompt = true;
    try {
      const notifyResp = await raceAbort(
        conn.agent.request<ACP.PromptResponse>(ACP.methods.agent.session.prompt, {
          sessionId: created.sessionId,
          prompt: [{ type: "text" as const, text: safePrompt(message, {}) }],
        }),
        sig,
      );
      const notifySample = extractUsageSample(notifyResp._meta);
      if (notifySample) {
        s.samples.push(notifySample);
        await emit(s, { kind: "usage", usage: notifySample });
      }
    } finally {
      await raceAbort(s.chain, sig).catch(() => undefined);
      s.inNotifyPrompt = false;
      s.promptActive = false;
    }
  };
  s.sendNotify = async (message: string) => {
    if (s.cancelled || sig.aborted) return;
    // ACP allows one active session/prompt at a time; queue warnings for the next turn boundary.
    if (s.promptActive) {
      s.pendingNotify = message;
      return;
    }
    await sendBoundaryNotify(message);
  };
  await emit(s, { kind: "started" });
  const prompt = [{ type: "text" as const, text: safePrompt(s.input.goal, s.input.context) }];
  s.promptActive = true;
  let resp: ACP.PromptResponse;
  try {
    resp = await raceAbort(
      conn.agent.request<ACP.PromptResponse>(ACP.methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt,
      }),
      sig,
    );
  } finally {
    s.promptActive = false;
  }
  const sample = extractUsageSample(resp._meta);
  if (sample) {
    s.samples.push(sample);
    await emit(s, { kind: "usage", usage: sample });
  }
  await s.chain;
  if (s.pendingNotify && !s.cancelled && !sig.aborted && resp.stopReason !== "cancelled") {
    const queued = s.pendingNotify;
    s.pendingNotify = undefined;
    // Best-effort turn-boundary delivery; rejection must not fail an already completed main turn.
    await sendBoundaryNotify(queued).catch(() => undefined);
  }
  return resp.stopReason;
}
