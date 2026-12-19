import type { Plugin } from "@madarch/plugin-api";

export class Supervisor {
  private failures = 0;
  private recovering = false;
  private recoveryError: unknown;
  constructor(
    private readonly replace: (plugin: Plugin) => Promise<void>,
    private readonly isLive: () => boolean,
  ) {}

  watch(failure: Promise<unknown>, plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): void {
    const recover = async (): Promise<void> => {
      if (this.isLive()) await this.recover(plugin, wait, limit);
    };
    void failure.then(recover, recover).catch((error: unknown) => {
      this.recoveryError = error;
    });
  }

  state(): { recovering: boolean; failures: number; error?: unknown } {
    return {
      recovering: this.recovering,
      failures: this.failures,
      ...(this.recoveryError ? { error: this.recoveryError } : {}),
    };
  }

  async recover(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void> {
    if (this.recovering) throw new Error("Recovery already running");
    if (!Number.isInteger(limit) || limit < 1 || limit > 5) throw new Error("Invalid recovery limit");
    this.recovering = true;
    try {
      while (this.failures < limit) {
        await wait(2 ** this.failures);
        if (!this.isLive()) throw new Error("Kernel is stopped");
        try {
          await this.replace(plugin);
          this.failures = 0;
          return;
        } catch {
          this.failures++;
        }
      }
      throw new Error("Recovery attempts exhausted");
    } finally {
      this.recovering = false;
    }
  }
}
