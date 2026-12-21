# Incremental compaction and Bash-only tools

A coding agent can spend much of a session reading the same text. A test failure might take three lines to explain, but the full log can stay in the conversation for dozens of model requests.

This repository contains two experiments I ran with Pi, a coding agent harness. **Incremental compaction** shortens new messages while keeping earlier history stable for prompt caching. **Bash-only tools** let the model write small scripts to decide what to run and which results to bring back into the conversation.

Compaction saved tokens in one trial and used more in the next. On ten editing tasks, **Bash-only cut model requests by 53% and total tokens by 40%**, yet estimated API cost rose 5.5%. Moving just the editor to the CLI lowered cost by **13.6%**. All three setups solved the same six tasks.

[Results and methods](docs/results.md) · [Run the experiments](docs/setup.md) · [Architecture](ARC.md)

## Incremental compaction

A single user request can start a loop. The model reasons, calls a tool and uses the result to decide what to do next. Pi keeps the ongoing turn in full at the **tail** of the history.

![One continuous agent loop. Turns 1 and 2 map to capsules A and B. The tool result and reasoning in turn 3 pass through unchanged while the turn is in progress.](docs/figures/capsules.svg)

The plugin can compress each completed turn into a **capsule** or wait until several turns reach a token threshold. It appends B without rewriting A, so the provider can reuse the cached beginning of the prompt. Pi keeps the original session intact.

I chose **Kimi K3** for coding because its API exposed the model's chain of thought (CoT) as text. That let **GPT-6 Luna** compress the reasoning alongside tool output. Kimi ran with high reasoning and Luna with reasoning off. The [follow-up trial](docs/results.md#incremental-compaction) also filtered terminal output and JSON before compression.

![Including the compactor, tokens fell 15.4% and estimated API cost fell 14.7% in the original trial. Both passed 5 of 10 tasks. In the follow-up, tokens rose 7.0%, cost rose 1.0% and passes rose from 4 to 5.](docs/figures/compaction.svg)

<details>
<summary>Exact token counts and estimated API costs for both models combined</summary>

| Trial | History | Uncached input | Cache reads | Cache writes | Output | Est. USD |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Original | Raw | 331,545 | 4,176,757 | 0 | 85,034 | $1.996 |
| Original | Compacted | 262,441 | 3,296,740 | 217,382 | 110,549 | $1.703 |
| Follow-up | Raw | 408,031 | 4,116,375 | 0 | 81,962 | $3.688 |
| Follow-up | Compacted | 432,648 | 4,139,383 | 245,940 | 112,143 | $3.724 |

Output includes reasoning. [Model rates and accounting](docs/results.md#token-accounting-and-api-costs) explain how the estimates were calculated.

</details>

*Tokens and costs include both models. Requests count only the coding model. Each trial has its own pricing and baseline. One missing usage record left nine complete pairs in the first trial, but all ten count toward the pass rate.*

**One IPython task accounted for all the savings.** Compaction saved 926,000 tokens on a task both agents failed. The other eight measured pairs used 220,000 extra tokens combined. In the follow-up, average context shrank by 15%, yet 22 extra model requests and the compactor's own work pushed total usage up.

## Bash as the only tool

While using Codex CLI, I noticed models reaching for `sed` even when a built-in file reader was available. I suspected that training on terminal tasks might make the command line a natural interface for coding models.

Bash gives the model a scripting language. It can use search matches to choose which lines to read, run tests only if an edit succeeds, or reduce a long log to the failures. My hypothesis was that exposing file tools as commands would help the model use that flexibility to solve more tasks or spend fewer tokens.

**GPT-6.2 Sol** ran ten editing tasks with low reasoning on Pi 1.10.0, with compaction off. Default Pi offers Bash alongside its built-in tools. The edit-only setup replaces the native editor with `pi-file-edit`. The Bash-only setup exposes a single tool, with `pi-file-read` and `pi-file-edit` available as commands.

![Across ten tasks, default Pi, edit-only CLI and Bash-only made 230, 170 and 109 model requests. They used 2.50M, 1.63M and 1.50M tokens and cost an estimated $0.813, $0.702 and $0.857. Each passed six tasks.](docs/figures/file-tools.svg)

<details>
<summary>Exact token counts and estimated API costs</summary>

| Tool setup | Passed | Model requests | Uncached input | Cached input | Output | Total tokens | Est. API cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Default Pi | 6/10 | 230 | 141,434 | 2,323,883 | 29,739 | 2,495,056 | $0.813 |
| Edit-only CLI | 6/10 | 170 | 136,522 | 1,469,764 | 28,245 | 1,634,531 | **$0.702** |
| Bash-only | 6/10 | **109** | 184,719 | 1,276,745 | 35,998 | **1,497,462** | $0.857 |

Output includes reasoning. Costs use [API rates per token category](docs/results.md#token-accounting-and-api-costs) to estimate the equivalent cost of subscription runs.

</details>

**Bash-only more than halved model requests, from 230 to 109.** It made fewer requests on every task. Sending the same history back less often saved over a million cached input tokens. But Bash-only used 31% more uncached input and 21% more output, both much more expensive per token.

**Broader reads help explain the extra input.** On Django #16263, Bash-only bundled searches with excerpts from the source and tests before the model could use the matches to narrow its reading. Across all ten tasks, Bash-only returned **42% more text** in **62% fewer tool results**.

Moving just the editor to the CLI cut requests by 26% and lowered estimated cost on nine of ten tasks. [See the cost breakdown and Django traces](docs/results.md#bash-and-file-tools).

## Try it locally

Run two fixture tasks in both modes with Bun 1.4.2. No API key or Docker required.

```sh
bun install --frozen-lockfile
bun run experiments:smoke:local
```

[Compaction plugin](pi-plugins/incremental-compaction/README.md) · [Shell tools](pi-plugins/shell-file-tools/README.md) · [Edit-heavy suite](runner/benchmarks/README.md)
