# Shared Pi usage mapping

`@incremental-compaction/usage/pi` exports `mapPiUsage`,
`PI_USAGE_MAPPING_VERSION` (`pi-usage/v2`) and `SUPPORTED_PI_VERSION` (`1.10.0`). Historical records from Pi `0.86.1` remain supported.
This is a pure domain utility with no dependency on core, Pi runtime, sinks,
pricing or exporters. The main and auxiliary adapters can use the same mapping
without changing their existing source-field names.

```ts
const { source_usage, ...mapping } = mapPiUsage(response.usage, {
  piVersion: VERSION,
  successful: response.stopReason === "stop",
});
// Main adapter:
const payload = { pi_usage: source_usage, ...mapping };
// Auxiliary adapters can keep usage_reported: source_usage instead.
```

The caller decides whether an outcome was successful for usage reporting. The
main adapter includes `length` and `toolUse` as completed outputs; that does not
imply task success. `source_usage` is an independent JSON snapshot preserving
numbers, costs, optional JSON fields and field presence. `undefined` properties
are omitted as in JSON; explicit null stays null. Missing source is null. Cycles,
nonfinite numbers, class instances and other non-JSON values cannot be recorded
losslessly: the mapper returns `invalid_source_usage` with null source and
normalized values. It does not silently turn such values into zeros or modify
the caller's object. Producers still rely on core redaction before persistence.

The mapping uses Pi's nonoverlapping `input`, `cacheRead`, `cacheWrite` and
`output` fields. `reasoning` is a subset of output; `cacheWrite1h` is a subset of
cacheWrite. It retains `totalTokens` rather than replacing it with a sum.
Derived prompt total is input + cacheRead + cacheWrite; cache hits are cacheRead;
cache misses are input + cacheWrite. Missing components produce null derivatives.
Reported costs remain in source evidence and are never recomputed here.

`usage_status` and `usage_issues` describe domain validation:

- `complete`: the six required token fields are present and consistent.
- `incomplete`: required fields are missing/null; available normalized fields remain usable as partial evidence.
- `invalid`: token counts are negative, fractional or unsafe; subsets or totals contradict each other; or source cannot be represented in JSON. Structurally valid source evidence is retained, normalized usage is null.
- `unavailable`: no source, unsupported Pi version, or an unsuccessful request with Pi's initialized all-zero token report. Source is retained when available.

`usage_validation_scope: pi_usage_fields` explicitly limits the claim. Fixture
qualification of Pi field mapping does not certify a provider's raw responses,
provider adapter accuracy, retries, or benchmark eligibility. The runner owns
those gates. The six required fields conservatively include cacheWrite and
reasoning; provider-specific exceptions need their own verified contract, and
missing values are never assumed to be zero. `cacheWrite1h` is optional.

Unknown Pi versions retain source with `usage_mapping_version: null` and no
normalized view. Corrections require a new mapping version; analysis can create
new projections from immutable source evidence. No existing JSONL is rewritten.

Run `bun run check` at the repository root. Fixtures cover source preservation,
missing fields, cache hits/misses/writes, reasoning subsets, invalid domains,
unknown versions, failed zero usage and equivalent main/auxiliary input shapes.

`@incremental-compaction/usage/errors` extracts an HTTP status from a leading Pi
error status (for example `402: ...`) and maps it to an allowlisted category and
fixed diagnostic summary. Unknown formats retain a null status and `unknown`
category. It never returns provider response text, headers, URLs, or prompts.
Main and auxiliary producers use `provider_error`; runner artifacts retain the
same structured diagnostic alongside a redacted `errorMessage`. Langfuse projects
these fields into error status and observation metadata. Classification comes
from Pi's error string, not a captured raw HTTP response.

`cost_estimate` copies validated Pi USD costs with `source: pi_model_pricing`
and `estimated: true`. Its `details` contains input, output (including reasoning),
input_cache_read, input_cache_write and total. Missing/invalid costs are null;
failed requests with unverified zero usage have no estimate. No prices are
recomputed. Langfuse receives the estimate on generation spans only.
