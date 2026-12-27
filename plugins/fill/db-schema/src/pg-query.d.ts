declare module "pg-query-emscripten" {
  const initialize: new () => Promise<{ parse(sql: string): unknown }>;
  export default initialize;
}
