/**
 * ELK's worker module has no declaration of its own: `elkjs` ships `elk-worker.d.ts`, whose `Worker` type is a
 * self-reference that says nothing about the module. The layout loads this file only when a picture is first laid out,
 * and drives it through the API's `workerFactory`, so the one shape it needs is declared here.
 */
declare module 'elkjs/lib/elk-worker.min.js' {
  export const Worker: new (url?: string) => unknown;
  export default Worker;
}
