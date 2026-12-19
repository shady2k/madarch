import type { Plugin } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";

export class Lifecycle {
  private readonly composition = new Composition();
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  start(plugins: readonly Plugin[]): Promise<void> {
    this.starting ??= this.load(plugins);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[]): Promise<void> {
    try {
      for (const plugin of plugins) {
        if (this.stopped) break;
        await this.composition.start(plugin);
      }
      await this.composition.settle();
    } catch (error) {
      await this.composition.stop();
      throw error;
    }
  }

  ready(): boolean {
    return this.composition.ready();
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.composition.stop();
  }
}
