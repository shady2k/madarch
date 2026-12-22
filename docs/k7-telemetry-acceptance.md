# K7 telemetry acceptance

Set `MADARCH_TELEMETRY_FILE` to a local file path to enable JSONL export in the app. The host appends
to the specified file and requests log access only when that path is configured. New files are created
with mode `0600`.

## Static gates

- Add `["plugins/platform/telemetry", "@madarch/plugin-telemetry", "createTelemetry", API, {}, TO]` to
  `SPECS` in `gates/policy.ts`. The host wiring imports exactly the public entry through `APP_INT`.
  Only `apps/madarch/src/telemetry.ts` may import `node:fs` in the app.
- In `.dependency-cruiser.cjs` add a boundary with source `^plugins/platform/telemetry/` and allowed targets
  matching only `own("plugins/platform/telemetry")` and `API`. Add a rule from the same source to `API`
  using `dependencyTypesNot: ["type-only"]` to reject runtime edges.
- Set `depWhitelist["plugins/platform/telemetry"] = []` and
  `packageMaxLines["plugins/platform/telemetry"] = 180` in `gates/limits.json`.

| Passing fixture                                                | Failing fixture                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| SDK public entry imported as a type                            | Runtime SDK import, SDK deep import, kernel import, or sibling plugin import, each tested independently |
| Public entry exports only `createTelemetry`                    | Same entry with a second export                                                                         |
| App imports the public factory once the app enables the plugin | App imports telemetry by a relative filesystem path                                                     |
| Manifest declares only the workspace SDK dependency            | Same manifest with an extra external npm dependency                                                     |
| 180 counted package lines                                      | 181 counted package lines                                                                               |
| Writer injected through the factory                            | Direct `console.log` or `process.stdout.write`                                                          |

Apply the fixtures through the existing gate harness and keep the existing direct-output restrictions.

## Integration scenarios after the grant is wired

Use real `createKernel` and `createTelemetry`, with the host supplying `observeLogs` per plugin. Use a temporary
local JSONL file per generation and unique message markers. Use deferred promises to signal setup entry,
publication, entry into `use`, cleanup and release. Assert deliveries by marker and generation, since startup
and shutdown may themselves record diagnostics. Dispose the kernel and release barriers in test cleanup.

| Phase and synchronization                                                                                                   | Assertions                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Block initial setup after telemetry setup has run and emit a marker before releasing readiness                              | No delivery. Once startup completes, a new marker arrives once.                                                    |
| Hold an old `use` call and block replacement setup after telemetry setup                                                    | Marker arrives once at the old writer only.                                                                        |
| Release candidate setup and observe publication via a new `use` seeing the candidate service, while the old call stays held | A marker emitted by the old call arrives once at the new writer only. Old cleanup count is zero.                   |
| Release old `use` and await old cleanup                                                                                     | New markers still arrive once at the new writer only. Old cleanup count is one.                                    |
| Reject a candidate after it registered its effect and await replacement failure                                             | Candidate cleanup count is one. Both during setup and after rejection, markers arrive once at the old writer only. |
| Hold live `use`, call `stop`, then emit from that held call before releasing it                                             | No new writes. After releasing `use` and awaiting stop, active cleanup count is one.                               |

Additional cases on a live generation:

- Start a probe plugin without the grant and assert its context has no log stream. Pass a writer to telemetry
  without granting telemetry access, emit a marker and assert zero calls.
- In the injected writer, read the diagnostic journal and assert it already contains the delivered marker.
  Write the line to the local file. Split by physical newline, require a final newline and parse each line
  independently. Include an embedded newline in the message and nested sensitive fields. Assert the parsed
  values preserve the message and show the redaction marker, and the original sensitive values never appear.
- In separate cases, throw synchronously or return a rejected promise from the writer for a selected marker.
  Assert the failure metric increases by one, the marker persists in the journal, a second granted subscriber
  receives it once, and the kernel serves another request. Wait on handling of the controlled rejection
  before inspecting the asynchronous metric. Repeat with a serialization failure from a BigInt field.
