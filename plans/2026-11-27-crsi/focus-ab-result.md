# Focus A/B: does tightening tool-result shaping cut context bytes?

Controlled experiment run 2026-11-28 in `E:\Projects\deepseek-harness` on Windows, with `@deepseek-ai/dsh-harness-trial` driving the shipped `headless` profile keylessly through `@deepseek-ai/dsh-llm-replay`, and `@deepseek-ai/dsh-context-report` measuring the child Sessions.

The question: holding the model fixed, does changing a shipped tool-result shaping field measurably reduce the context bytes a request carries?

**Answer.** Yes, on this suite: two ordinary Config fields cut recorded tool-result bytes by 83.72% and context bytes per request by 73.80%, and both world verifiers still passed in both arms. The experiment measures bytes, not model performance.

## Setup

- **Suite** (built under a temp root, deleted after the run): two tasks.
  - `read-large`: `large.txt` is 2,601 lines (about 164 KB) whose first line is `CANARY-READ-3f9d`; the task is to read the file and write that canary to `answer.txt`.
  - `pwsh-long`: a PowerShell command prints 2,200 numbered lines (about 117 KB) and ends with `VALUE:PWSH-TAIL-b7c3` (read from a fixture, so the token is not inside the command text); the task is to write that token to `answer.txt`.
- **Verifiers** (run by the trial in the workspace after each rollout, deciding the world by exit code only):
  - `read-large` reads `large.txt`, extracts the canary with `CANARY-READ-[0-9a-f]+`, and requires `answer.txt` to equal it.
  - `pwsh-long` requires `answer.txt` to equal the token in `expected.txt`.
  - The model's written answer is produced by `{{fromRequest:<pattern>}}` substitution, so it only appears if the tool result reached the model's next request. The pattern could not match the task instruction or the tool arguments.
- **Keyless replay**: each task's fixture carries a `replay.json` sidecar with three fixed model calls — the tool call, a `write` whose content is the `fromRequest` placeholder, and a final text turn. The revision sets `llm-replay.overrideFile: replay.json` (resolved against the child's workspace), so every child of a task replays the same script with no API key. Model behaviour is fixed by construction; the harness is the only variable.
- **Split**: suite id `focus-ab`, `heldOutRatio: 0.5`, `salt: 'focus-ab'`; the deterministic split puts `pwsh-long` in `evolve` and `read-large` in `heldOut`. Because a two-task split always holds one task out, each arm ran both sides of the same split (`ctx.harnessTrial.run` once with `which: 'evolve'` and once with `which: 'heldOut'`), then the two scratch session roots were merged into one arm root for measurement.
- **Rollouts**: `rolloutsPerTask` was omitted from every request, so the trial used its config default, **5**. Each arm therefore ran 2 tasks × 5 rollouts = 10 child Sessions, 30 requests, 20 recorded tool results.
- **Arms**: the revision is a `--patch` overlay applied over the live `headless` profile. Arm A is the base composition plus the replay-provider swap. Arm B is the same overlay plus two `config` row operations. The base rows passed to `materializeRevision` are the shipped post-schema values (`tool-fs` with `readMaxBytes: 51200`, `spill-policy` with `maxInlineTokens: 12500`), so each `config` operation merges over the same fields the child loads.

## The knob

Both fields are ordinary Config fields of shipped rows in `packages/bundle/base/cordis.patch.yml`; neither was invented.

| Row | Field | Arm A (shipped) | Arm B | What it bounds |
|---|---|---|---|---|
| `tool-fs` | `readMaxBytes` | `51200` (schema default; the shipped row sets no value) | `8192` | Maximum bytes of selected lines returned by one `read` call |
| `spill-policy` | `maxInlineTokens` | `12500` (shipped row) | `2000` | Estimated-token budget above which an oversized result is replaced by retained head+tail plus a spill notice |

The two fields act on different tools. `spill-policy` explicitly skips `read` (`exec.name === 'read'` in `packages/spill/spill-policy/src/index.ts`), so the `read` delta comes only from `readMaxBytes`, and the `pwsh` delta comes only from `maxInlineTokens`. Arm B's emitted `tool-fs` row is the full resolved config (`read`, `readImage`, `write`, `edit`, `applyPatch`, `readLimit`, `readMaxLineLength`, `readMaxBytes`, `readStreamMinSize`) with `readMaxBytes` changed; the `spill-policy` row is `maxInlineTokens: 2000`.

## Results

Corpus over each arm's merged scratch session root (10 Sessions each, 0 refused). Byte counts are exact; component byte shares are exact; byte-per-request figures are the corpus mean of per-Session means.

| Metric | Arm A (base) | Arm B (+ shaping delta) | Delta |
|---|---|---|---|
| Sessions / requests / results | 10 / 30 / 20 | 10 / 30 / 20 | — |
| Result bytes total | 528,230 B | 86,010 B | −442,220 B (**−83.72%**) |
| Context bytes per request | 39,948.67 B | 10,467.33 B | −29,481.33 B (**−73.80%**) |
| Total request-surface bytes (30 requests) | 1,198,460 B | 314,020 B | −884,440 B (−73.80%) |
| `read` result bytes (5 calls) | 276,805 B (55,361 B/call) | 44,585 B (8,917 B/call) | −232,220 B (−83.89%) |
| `pwsh` result bytes (5 calls) | 249,650 B (49,930 B/call) | 39,650 B (7,930 B/call) | −210,000 B (−84.12%) |
| `write` result bytes (10 calls) | 1,775 B | 1,775 B | 0 |
| Spilled results | 5 | 5 | 0 |
| Tool surface (advertised, sum / mean per Session) | 230 / 23 | 230 / 23 | 0 |
| Tool schema bytes | 209,770 B | 209,770 B | 0 |
| Provider tokens (input / output / total) | 2,800 / 500 / 3,300 | 2,800 / 500 / 3,300 | 0 |

### Final-request component shares (exact bytes, exact share)

| Component | Arm A bytes | Arm A share | Arm B bytes | Arm B share |
|---|---|---|---|---|
| System prompt | 29,160 B | 5.06% | 29,160 B | 21.77% |
| Runtime context | 7,465 B | 1.30% | 7,465 B | 5.57% |
| Tool results | 528,230 B | 91.68% | 86,010 B | 64.22% |
| Skill catalog | 10,190 B | 1.77% | 10,190 B | 7.61% |
| Conversation | 1,110 B | 0.19% | 1,110 B | 0.83% |

The non-tool-result components are byte-identical across arms; only their shares move, because the denominator shrank by 442,220 B.

### Per-task verifier outcomes

Both arms passed every rollout. `verifierExitCode` is the trial's recorded value for the last rollout of each task; `passRate` is over all 5.

| Arm | Task (split side) | Rollouts | Pass rate | Verifier exit | Child exit |
|---|---|---|---|---|---|
| A | `pwsh-long` (evolve) | 5 | 1.0 (5/5) | 0 | 0 |
| A | `read-large` (heldOut) | 5 | 1.0 (5/5) | 0 | 0 |
| B | `pwsh-long` (evolve) | 5 | 1.0 (5/5) | 0 | 0 |
| B | `read-large` (heldOut) | 5 | 1.0 (5/5) | 0 | 0 |

Across both arms, all 20 verifier runs exited 0. The two arms also produced identical provider usage (3,300 tokens each), which is the evidence that the replay held model behaviour constant.

## The delta

- **Result bytes**: 528,230 B → 86,010 B, a reduction of 442,220 B, or 83.72%.
- **Context bytes per request**: 39,948.67 B → 10,467.33 B, a reduction of 29,481.33 B, or 73.80%.
- The reduction is almost exactly the two per-result caps: `read` fell from 55,361 B to 8,917 B per result (the 8,192-byte budget plus line numbering and envelope), and `pwsh` fell from 49,930 B to 7,930 B per result (the 2,000-token budget at the fixed 4-chars-per-token estimator, plus the spill notice).
- **No task regressed**: every verifier passed in both arms, because the token each task needed was inside the retained window (the read canary is line 1 of the head-retained read; the pwsh marker is the last line, so it survives both the executor's 64,000-byte tail cap and spill-policy's head+tail retention).
- The tool surface did not change (23 advertised tools per Session), so the difference is not explained by a different tool set.

## What this does not show

- **It is not evidence of model performance.** The replay holds the model's choices fixed, so the outcome score is not a measurement of model behaviour. The 3,300 identical tokens per arm are the point: the model did the same thing in both arms. What the run shows is that the harness changed the bytes; it says nothing about whether a real model would still succeed with the tighter windows.
- **It does not show that a real model would keep passing.** Both tasks placed their required token inside the retained head or tail on purpose. A fact that lives in the omitted middle of a read, or in the pruned middle of a command's output, would be lost; the shaper's own notice tells the model to continue with `offset=` or read the spill file, and whether a model does that is exactly what this design cannot test. A suite whose answers sit in the middle would be the right next experiment, and a failure there would be the headline.
- **It does not show a cost saving.** The focus baseline found 99.42% of prompt tokens served from cache; fewer context bytes buy attention and window headroom, not necessarily spend.
- **It does not generalize.** One synthetic two-task suite, one salt, one run per arm at five rollouts, one platform. It does not cover `grep` (the third I/O tool in the baseline), long multi-turn Sessions, or the baseline corpus itself.
- **It does not exercise the request-time pruner.** The base composition also mounts `compaction-tool-result-pruner` (`thresholdChars: 8192`, `headChars: 4096`, `tailChars: 1024`), but it only runs under compaction pressure. These Sessions are three requests long and never compacted, so the recorded result bytes are the upstream caps. In a long Session that does hit pressure, the pruner would apply a second cap to the request surface, and the per-request difference between these arms would be smaller than the recorded-result difference.
- **It does not establish that 83.72% of tool-result bytes is waste.** The baseline finding is that `read`, `pwsh`, and `grep` own 73.84% of recorded result bytes; this experiment shows those bytes are responsive to ordinary config, not that any particular byte was unnecessary.

## Method notes

- The two fields were the only differences between the arms. Arm A's overlay contains only the replay-provider swap; arm B's adds the two `config` operations in the knob table above.
- Measurement used `ctx.contextReport.corpus({ includeSubagents: false })` pointed at each arm's merged scratch sessions root; the trial's transport overlay had already redirected the child's `session-persistence-jsonl` root there.
- A one-off `focus-ab.probe.ts` at the repository root built the suite, materialised both revisions, ran both arms through `ctx.harnessTrial`, merged the scratch session roots, and folded each through `ctx.contextReport`. It was deleted after the run; no package was added, and no worktree was created. The suite and scratch roots lived under the system temp directory and were removed by the script.
