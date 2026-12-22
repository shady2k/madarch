# Kernel plugin status

`kernel.plugins()` returns a new array of status snapshots from the current
activation. Staged replacements are not visible before publication. Each item has:

- `id`: the plugin's manifest ID.
- `state`: `pending`, `loading`, `active`, `failed`, `unloading`, or `disposed`.
- `missingRequires`: for `pending`, the unmet requirements, formatted as
  `name@minimumVersion` (`1.0.0` for an unversioned declaration); otherwise `undefined`.
  Incompatible declared provider versions still reject activation during graph validation.
- `errors`: startup and cleanup errors from that plugin, or `undefined` if none
  were recorded. These values are for trusted host diagnostics, not public logs.

Watch `plugin.status` in `kernel.observability.logs` for transitions. Its fields
include `plugin`, `previous` and `state`, never raw errors. The journal records
staged and retiring fibers as well as the current activation.

- **Initial start:** `kernel.plugins()` shows `failed` during the corresponding
  transition and `disposed` with startup and cleanup errors after rollback.
- **Replacement:** `kernel.plugins()` continues to show the current activation.
  In a host `plugin.status` subscriber, read `kernel.plugins("candidate")` at
  the `failed` transition to inspect the candidate's errors by plugin ID. This
  view exists only while a replacement is staged; once it rejects, the promise
  carries the failure, the candidate view is empty, and the old activation remains.

`kernel.health()` keeps its existing shape and checks, including required
published services. `Plugin` still has one entry point (`setup`), with cleanup
registered through reversible effects.
