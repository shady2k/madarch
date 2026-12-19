import type { ServiceToken } from "@madarch/plugin-api";

export interface Principal {
  readonly id: string;
}
export interface Operations {
  list(): readonly string[];
  describe(name: string): string | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}
export const operations: ServiceToken<Operations> = { name: "operations.v1" };
