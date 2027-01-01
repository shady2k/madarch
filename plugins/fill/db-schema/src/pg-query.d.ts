declare module "pg-query-emscripten" {
  const initialize: new () => Promise<{
    parse(sql: string): import("@madarch/contract-object").JsonValue;
    scan(sql: string): {
      tokens: { size(): number; get(index: number): { start: number; text: string }; delete(): void };
    };
  }>;
  export default initialize;
}
