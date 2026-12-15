# Observation relay

The `repository/` directory is a one-file TypeScript repository for the fill
walk. Copy that directory, initialize Git in the copy, and commit `relay.ts`
before connecting it to a product. This reference sits outside the input tree
so the fill has to read the source.

| Expected fact | Evidence in `relay.ts` |
| --- | --- |
| `Station` with identifier `field-station` is the instrument that submits an observation. | Lines 1–2 |
| `Station` with identifier `review-station` is the receiving workspace. | Lines 4–5 |
| `Reading` with identifier `reading` carries the originating instrument and a temperature in Celsius. | Lines 7–8 |
| `forward` rejects non-finite temperatures and routes valid ones to the receiving workspace's queue. | Lines 10–13 |

There are no declared business domains. Both concepts labelled Station have
distinct definitions and source ranges. A subsequent definition edit should
preserve each identifier and its entity address. The source leaves sampling
frequency unspecified.
