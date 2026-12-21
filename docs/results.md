# Pi benchmark results

[Compaction](#incremental-compaction) · [File tools](#bash-and-file-tools) · [API rates](#token-accounting-and-api-costs) · [Run records](#run-records)

## Incremental compaction

**One failed task accounted for all the savings.** IPython #14943 saved 925,837 tokens. The other eight measured pairs used 219,613 more.

![Compaction cut tokens by 15.4% in the original trial and added 7.0% in the follow-up.](figures/compaction.svg)

In the follow-up with terminal and JSON filters, average context shrank by 15.3%. **22 extra requests** and the compactor's own usage outweighed that saving.

<details>
<summary>Trial totals, runtime and grading</summary>

| Measure | Original raw | Original compacted | Follow-up raw | Follow-up compacted |
| --- | ---: | ---: | ---: | ---: |
| Local passes across 10 tasks | 5 | 5 | 4 | 5 |
| Pairs with token totals | 9 | 9 | 10 | 10 |
| Main requests in those pairs | 245 | 242 | 245 | 267 |
| Main tokens | 4,593,336 | 3,361,334 | 4,606,368 | 4,259,431 |
| Compressor tokens | 0 | 525,778 | 0 | 670,683 |
| **Total tokens** | **4,593,336** | **3,887,112** | **4,606,368** | **4,930,114** |
| Estimated API cost | $1.996 | $1.703 | $3.688 | $3.724 |

- Both trials used the same ten issues and selected held-out tests. Missing compactor usage excluded Haystack #9688 from the original token and cost totals.
- Original runtime across ten tasks rose from 39m 41s to 49m 21s. Model downloads and cache state complicated follow-up timing.
- The extra follow-up pass came from Haystack #9748. Keeping an error message on one line satisfied a test's regular expression.

</details>

<details>
<summary>Models and capsule settings</summary>

- Kimi K3 (high reasoning) exposed reasoning text through OpenRouter. GPT-6 Luna (reasoning off) compressed it alongside tool output. Both used temperature zero.
- With `thresholdTokens: 0`, Pi could compress the initial message separately, then each response with its completed tool results. Luna saw only the new segment. Pi appended each [capsule](../README.md#incremental-compaction) to preserve the cached prefix.
- Pi kept the raw segment when compression failed, 26 times in the original trial and five times in the follow-up.

</details>

### Where the tokens went

Changes include both models. Negative values indicate savings against raw history.

![Token and cost changes by task. In the follow-up, pyinfra #1413 used 303,000 more tokens but cost $0.172 less.](figures/tasks.svg)

<details>
<summary>Exact token counts by task</summary>

| Issue | Original raw | Compacted | Follow-up raw | Compacted |
| --- | ---: | ---: | ---: | ---: |
| haystack #9688 | Excluded | Excluded | **312,218** | 456,808 |
| haystack #9699 | 199,366 | **139,095** | **133,077** | 201,499 |
| haystack #9748 | 232,914 | **181,485** | **85,220** | 178,766 |
| pyinfra #1413 | 988,073 | **947,311** | **1,503,187** | 1,805,865 |
| pyinfra #1414 | **129,712** | 371,477 | **128,051** | 223,772 |
| pyinfra #1409 | **102,913** | 141,925 | **66,576** | 152,544 |
| ipython #14943 | 1,986,052 | **1,060,215** | 1,115,786 | **1,090,869** |
| ipython #14966 | 623,049 | **492,007** | 944,962 | **402,968** |
| freezegun #582 | **45,966** | 136,203 | **55,449** | 132,346 |
| fastmcp #1632 | **285,291** | 417,394 | **261,842** | 284,677 |

</details>

## Bash and file tools

**Bash-only made fewer requests on all ten tasks. Edit-only CLI cost less on nine.** All setups passed the same six tasks.

![Model requests fell from 230 to 170 with edit-only CLI and 109 with Bash-only. Estimated costs were $0.813, $0.702 and $0.857 respectively.](figures/file-tools.svg)

### Why Bash-only cost 5.5% more

Each uncached input token cost 20 times as much as a cache read. Each output token cost 100 times as much.

| Bash-only vs default Pi | Token change | Estimated cost change |
| --- | ---: | ---: |
| Cache reads | −1,047,138 | −$0.1047 |
| Uncached input | +43,285 | +$0.0866 |
| Output | +6,259 | +$0.0626 |
| **Total** | **−997,594** | **+$0.0444** |

<details>
<summary>Exact usage, cache reuse and tool output</summary>

| Tool setup | Requests | Uncached input | Cache reads | Output | Total tokens | Est. API cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Default Pi | 230 | 141,434 | 2,323,883 | 29,739 | 2,495,056 | $0.8126 |
| Edit-only CLI | 170 | 136,522 | 1,469,764 | 28,245 | 1,634,531 | $0.7025 |
| Bash-only | 109 | 184,719 | 1,276,745 | 35,998 | 1,497,462 | $0.8571 |

All 509 requests reported usage and zero cache writes. Each of the 479 follow-ups reused the previous prompt length minus three tokens.

| Setup | Tool results | Median characters | Total characters |
| --- | ---: | ---: | ---: |
| Default Pi | 261 | 802 | 390,270 |
| Edit-only CLI | 184 | 1,144 | 371,185 |
| Bash-only | 99 | 3,407 | 554,867 |

Ordinary shell commands produced the 15 largest Bash results. The largest (24 KiB, 736 lines) fit within Pi's 50 KiB and 2,000 line limits.

</details>

<details>
<summary>Models, tools and grading</summary>

GPT-6.2 Sol (low reasoning) ran each of [ten editing tasks](../configs/experiments/file-tools-edit-heavy.json) once per setup on Pi 1.10.0. Compaction was off. Local grading required all selected held-out tests to pass.

| Mode | Tools available to the model |
| --- | --- |
| Default Pi | Native read, edit, write, grep, find, ls and Bash |
| Edit-only CLI | Default tools except native edit. The agent calls `pi-file-edit` from Bash. |
| Bash-only CLI | Bash with `pi-file-read`, `pi-file-edit` and shell utilities |

The CLI uses Pi's editing algorithm. Tool availability and model instructions varied together.

</details>

### Django #16263

This task had the largest cost increase. On the Sol repeat, default Pi searched for two methods, then read 125 lines. Bash-only requested **six excerpts from source and tests** alongside the search, before seeing the matches.

| Characters before first edit | Default Pi | Bash-only |
| --- | ---: | ---: |
| GPT-6.2 Sol | 29,858 | 47,403 |
| Sol repeat | 33,728 | 58,388 |
| GPT-6.3 Astra | 14,020 | 34,401 |

<details>
<summary>Estimated cost per run and test results</summary>

| Full run | Default Pi | Bash-only |
| --- | ---: | ---: |
| GPT-6.2 Sol | $0.0659 | $0.1016 |
| Sol repeat | $0.0761 | $0.1013 |
| GPT-6.3 Astra | $0.1092 | $0.1816 |

Both setups passed 118 of 120 tests in each repeat. The repeats used low reasoning and the same snapshot and grader. Suite totals exclude both repeats.

</details>

## Token accounting and API costs

Estimated USD per million tokens. Output includes reasoning. Totals use unrounded values and include failed tasks.

| Model and run | Uncached input | Cache reads | Cache writes | Output |
| --- | ---: | ---: | ---: | ---: |
| Kimi K3, original | $1.70 | $0.17 | Unused | $8.50 |
| Kimi K3, follow-up | $3.00 | $0.30 | Unused | $15.00 |
| GPT-6 Luna, compaction | $0.10 | $0.01 | $0.125 | $0.50 |
| GPT-6.2 Sol, file tools | $2.00 | $0.10 | Unused | $10.00 |

Kimi rates came from Pi's catalog for the original trial and OpenRouter for the follow-up. Compare each trial with its own baseline. File tool costs estimate API equivalents for subscription runs.

<details>
<summary>Compaction usage by model</summary>

| Trial | History | Model | Uncached input | Cache reads | Cache writes | Output | Est. USD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Original | Raw | Kimi | 331,545 | 4,176,757 | 0 | 85,034 | $1.996 |
| Original | Compacted | Kimi | 261,715 | 3,017,180 | 0 | 82,439 | $1.659 |
| Original | Compacted | Luna | 726 | 279,560 | 217,382 | 28,110 | $0.044 |
| Follow-up | Raw | Kimi | 408,031 | 4,116,375 | 0 | 81,962 | $3.688 |
| Follow-up | Compacted | Kimi | 431,847 | 3,743,841 | 0 | 83,743 | $3.675 |
| Follow-up | Compacted | Luna | 801 | 395,542 | 245,940 | 28,400 | $0.049 |

Eight follow-up responses reported more reasoning tokens than output tokens. Kimi totals use Pi's preserved `source_totals`. Luna totals use `usage.aux` and `aux_estimated_usd`.

</details>

## Run records

<details>
<summary>Revisions and local evidence</summary>

Paths are relative to `artifacts/experiments/` on the experiment host. For runs with local changes, use the recorded source hashes and suite snapshots.

| Experiment | Recorded revision | Local evidence or tracked configuration |
| --- | --- | --- |
| Original | `20e9f32` with local changes | `ten-task-high-results-20260925/summary.json` and `time-analysis.md` |
| Filter follow-up | `fbf816d` with local changes in some runs | `ten-task-payload-v2-20260925/analysis/trajectory-analysis.json` |
| Edit-heavy, Pi 1.10.0 | `87f8f66` with local changes | `sol62-low-pi110/edit-heavy-10.json`, `token-metrics.csv`, and `batch-f82d296f-fd04-4bca-b42a-0498e43bee61/report.json` in the same directory |
| Django #16263 repeat | `87f8f66` with local changes | `django-16263-sol62-astra63/comparison.csv`, `sol.json`, `astra.json`, and the two batch reports |

</details>
