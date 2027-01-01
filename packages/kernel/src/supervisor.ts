import type { Plugin } from "@madarch/plugin-api";
import type { AdmittedPlugin } from "./lifecycle.ts";

type KernelValue = object | string | number | boolean | bigint | symbol | null | undefined;

export class Supervisor {
  private failures = 0;
  private recovering = false;
  private ongoing: Promise<void> | undefined;
  private recoveryError: KernelValue;
  constructor(
    private readonly admit: (plugin: Plugin) => AdmittedPlugin,
    private readonly replace: (plugin: AdmittedPlugin) => Promise<void>,
    private readonly isLive: () => boolean,
  ) {}

  watch(signal: () => Promise<unknown>, plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): void {
    const watch = async (): Promise<void> => {
      while (this.isLive()) {
        await signal().catch(() => {});
        if (!this.isLive()) return;
        await this.retry(plugin, wait, limit);
      }
    };
    void watch().catch((error: unknown) => {
      if (this.isLive()) this.recoveryError = error as KernelValue;
    });
  }

  private async retry(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void> {
    while (this.isLive()) {
      const ongoing = this.ongoing;
      if (!ongoing) return this.recover(plugin, wait, limit);
      try {
        await ongoing;
        return;
      } catch {
        continue;
      }
    }
  }

  state(): { recovering: boolean; failures: number; error?: KernelValue } {
    return {
      recovering: this.recovering,
      failures: this.failures,
      ...(this.recoveryError !== undefined ? { error: this.recoveryError } : {}),
    };
  }

  private async attempt(plugin: AdmittedPlugin): Promise<boolean> {
    try {
      await this.replace(plugin);
      this.failures = 0;
      this.recoveryError = undefined;
      return true;
    } catch (error) {
      if (!this.isLive()) throw error;
      this.failures++;
      return false;
    }
  }

  recover(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void> {
    if (this.ongoing) return Promise.reject(new Error("Recovery already running"));
    const operation = this.run(plugin, wait, limit);
    this.ongoing = operation;
    void operation.then(
      () => {
        if (this.ongoing === operation) this.ongoing = undefined;
      },
      () => {
        if (this.ongoing === operation) this.ongoing = undefined;
      },
    );
    return operation;
  }

  private async run(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid recovery limit");
    this.recovering = true;
    this.failures = 0;
    this.recoveryError = undefined;
    try {
      if (!this.isLive()) throw new Error("Kernel is stopped");
      const admitted = this.admit(plugin);
      while (this.failures < limit) {
        await wait(2 ** this.failures);
        if (!this.isLive()) throw new Error("Kernel is stopped");
        if (await this.attempt(admitted)) return;
      }
      throw new Error("Recovery attempts exhausted");
    } finally {
      this.recovering = false;
    }
  }
}
