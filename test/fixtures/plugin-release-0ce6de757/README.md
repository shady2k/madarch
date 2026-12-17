The archive contains the complete shipped plugin source tree from madarch
0ce6de757. It was captured with `git archive 0ce6de757 plugins | gzip -n`.
The lock was captured from the product commit that installed that build's
bundle (af94c44). Git tree e0291bc3c887bc6ba7a079c40448578d73f280ea
matches the installed sources byte for byte. Dependencies are not installed
in a product repository and are absent from this archive.

The migration fingerprints in `src/plugin/bundled-predecessors.json` use
the source paths and raw bytes of this capture, the captured 917462379
fixture, and the two captured December bundles with source trees
628e8510734b8e57f1e67fbf5a2638 (3e12e8648) and
bd867193fd6516ea0ebeb6323f687ffc3c85acca (1c046c3f8 and 71ee76534).
The latter two locks come from the original 15 December product and
the 17 December product bundle update, respectively. The locks come from
the installed products, so they include the SDK and dependencies shipped
with those builds. They are never recalculated with a newer build.
