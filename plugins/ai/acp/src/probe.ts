import * as ACP from "@agentclientprotocol/sdk/unstable";
import { AiError, type AiConfigOptions } from "@madarch/contract-ai";
import { raceAbort } from "./client.ts";
import { reapChild, spawnAcpChild, toWebStreams, type AcpProcessSpawner, type AcpProfile } from "./process.ts";

function choices(session: ACP.NewSessionResponse, category: string) {
  const option = session.configOptions?.find((candidate) => candidate.category === category);
  if (option?.type !== "select") return [];
  return option.options
    .flatMap((entry) => ("options" in entry ? entry.options : [entry]))
    .map(({ value, name }) => ({ value, label: name }));
}

export async function probeAcpProfile(
  profile: AcpProfile,
  signal: AbortSignal,
  spawn?: AcpProcessSpawner,
): Promise<AiConfigOptions> {
  signal.throwIfAborted();
  const failed = new AbortController();
  const deadline = AbortSignal.any([signal, failed.signal, AbortSignal.timeout(15_000)]);
  const child = spawnAcpChild(profile, spawn, () => {
    failed.abort();
  });
  let close: (() => void) | undefined;
  try {
    const { writable, readable } = toWebStreams(child);
    const connection = ACP.client({ name: "madarch-acp" }).connect(ACP.ndJsonStream(writable, readable));
    close = () => {
      connection.close();
    };
    await raceAbort(
      connection.agent.request(ACP.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} }),
      deadline,
    );
    const session = await raceAbort(
      connection.agent.request<ACP.NewSessionResponse>(ACP.methods.agent.session.new, {
        cwd: profile.cwd ?? process.cwd(),
        mcpServers: [],
      }),
      deadline,
    );
    return { profileId: profile.id, model: choices(session, "model"), thoughtLevel: choices(session, "thought_level") };
  } catch {
    throw new AiError("provider_unavailable", "ACP profile probe failed");
  } finally {
    close?.();
    await reapChild(child, profile.graceMs, profile.termMs, profile.killMs);
  }
}
