import type { Operations } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

interface McpHttp {
  handle(request: Request, scopedOps: Operations): Promise<Response>;
}

export const mcp: ServiceToken<{ readonly http: McpHttp }> = { name: "mcp", version: "1.0.0" };
