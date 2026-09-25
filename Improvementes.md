# Compaction pipeline improvements

## Priority: reliable compression output

The ten-task experiment completed on 2026-09-25 recorded **26 failed compression
attempts out of 269 (9.7%)** across the selected incremental runs. Address these
failures before evaluating further compression optimizations.

Configuration: Kimi K3 with high reasoning; Luna with no reasoning; temperature
0; compression before every request (threshold 0); no additional history context;
JSON output contract; auxiliary output limit 4,096 tokens.

Evidence: `artifacts/experiments/ten-task-high-results-20260925/compression-failures.json`.
The selected runs, configurations, and provenance are recorded in the same
directory's `summary.json`, `manifest.json`, and `pair-validation.json`. Artifacts
are intentionally ignored by Git.

### Observed failure modes

Counts classify each attempt by its primary failure; an output can contain more
than one formatting defect.

| Primary failure | Attempts | Description |
| --- | ---: | --- |
| Stray JSON key without a value | 20 | A bare `"text"` appears before `"keep":true` or a replacement value. |
| Extra closing braces or brackets | 2 | Incorrect nesting or extra delimiters makes the JSON invalid. |
| Incorrect block type | 2 | The model returns `"type":"keep"` instead of the original block type. |
| Unescaped quotes | 1 | Quotes within replacement text terminate its JSON string. |
| Provider error | 1 | No usable response; error details were redacted, so the underlying cause is unknown. Usage is unknown, not zero. |

The dominant malformed output was:

```text
{"id":"m1b0","type":"text","text","keep":true}
```

The required form was:

```json
{"id":"m1b0","type":"text","keep":true}
```

**None of these failures hit the output limit.** The 25 returned responses ended
with `stop`, using 98–559 output tokens, well below the 4,096-token limit. These
were syntax/schema failures rather than truncation.

### Current impact

The parser rejects the entire compression result when any block is invalid.
Consequently, one malformed block also discards usable replacements for other
blocks in the same response. The plugin retains the original tail unchanged,
finalizes that range, and does not retry it. This preserves the source history
but wastes the auxiliary call and loses the potential context savings.

### Follow-up work

- Evaluate a simpler output contract, including XML-like delimiters with stable
  block IDs. This could avoid JSON string escaping, but IDs, boundaries, literal
  content, and delimiter collisions still require validation. Improvement is
  unproven until tested.
- Reduce confusion between block type and the action to retain original content.
  Keep tool IDs and other immutable metadata under programmatic control.
- Add focused regression fixtures for every observed failure mode. Use recorded
  failures to assess candidate formats before running paid end-to-end comparisons.
- Improve failure diagnostics: distinguish syntax errors, schema/type errors,
  and provider errors instead of recording only `pipeline_failed`. Preserve safe
  diagnostic detail without persisting secrets.
- Preserve the no-retry behavior for failed tails. Do not silently repair literal
  source content or weaken identity validation to make malformed output pass.
- Compare failure rate, fidelity, token usage, and latency on the development
  subset; freeze the chosen pipeline before evaluating an untouched larger set.

This note documents observed failures and proposed work; it does not change the
pipeline or claim an improvement.

### Prompt revision implemented

The auxiliary system prompt now makes replacement and retention mutually
exclusive complete forms, explicitly requires a colon/value for every property,
keeps `type` independent from the retain action, and supplies valid examples for
retaining thinking/text blocks and escaping quoted text, newlines and backslashes.
The final check covers inventory, property count, escaping and balanced containers.
Tests validate all response examples with the production parser. This targets the
observed formatting failures; reduction in actual model failures is not yet measured.
