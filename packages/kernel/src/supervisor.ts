import type { Plugin } from "@madarch/plugin-api";

export class Supervisor {
  private failures = 0;
  private recovering = false;
  constructor(
    private readonly replace: (plugin: Plugin) => Promise<void>,
    private readonly isLive: () => boolean,
  ) {}

  state(): { recovering: boolean; failures: number } {
    return { recovering: this.recovering, failures: this.failures };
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
