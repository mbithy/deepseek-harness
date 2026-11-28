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

## The readMaxBytes ladder

Measured 2026-11-28 in the same checkout, by the same keyless construction as the experiment above: `@deepseek-ai/dsh-harness-trial` driving the shipped `headless` profile through `@deepseek-ai/dsh-llm-replay`, with `@deepseek-ai/dsh-context-report` folding each arm's child Sessions. Two questions: what `tool-fs.readMaxBytes` at 24576, 16384 and 8192 saves against the 51200 default, and whether a fact in the omitted middle of a `read` is recovered.

### Arms and suite

`spill-policy.maxInlineTokens` was fixed at 2000 in every arm, so `readMaxBytes` is the only variable. Suite id `focus-ab`, `heldOutRatio: 0.5`, `salt: 'focus-ab'`; the deterministic split puts `read-large` and `read-midfile` in `heldOut` and `pwsh-long` in `evolve`. Each arm ran both sides at 5 rollouts per task: 15 child Sessions, 50 requests, 35 recorded results, 15 verifier runs.

`read-large` and `pwsh-long` are the two tasks from the experiment above, rebuilt to the recorded geometry: a 2,601-line, 166,464-byte file whose first line is `CANARY-READ-3f9d`, and a 2,200-line, 121,000-byte command output whose last line is the token read from a fixture. `read-midfile` is new: `large-mid.txt` is 576 lines of 127 characters (73,728 B) with `CANARY-MID-9c4a` on line 288, the exact midpoint.

The midpoint placement forces a larger file than "three times the 8192 cap". A midpoint fact is omitted only while the cap is below **half** the file's bytes, so omitting it at 24576 requires a file over 49,152 B. 73,728 B (nine times the 8192 cap) ends line 288 at byte 36,863 — beyond the 24576 cap with room to spare, and still inside the 51200 default's window. The observed windows are exactly the arithmetic: 8192 shows lines 1-64, 16384 shows 1-128, 24576 shows 1-192, 51200 shows 1-400.

The replay script for `read-midfile` is `read` → `read` with `offset: 256` → `write` whose content is `{{fromRequest:CANARY-MID-[0-9a-f]+}}` → final text. The second call is the recovery the task asks about. One fixed script has to serve all four caps, so it jumps to line 256 rather than following each cap's own footer (`offset=` 65, 129, or 193); line 256 is 32 lines before the fact, so the recovered page contains it at every cap.

**The spill-file variant was not representable, so it was not run.** `spill-policy` returns the decision untouched for `exec.name === 'read'` (`packages/spill/spill-policy/src/index.ts:136`), deliberately, so a truncated read cannot become a read → spill → read loop (`packages/spill/spill-policy/tests/spill-policy.spec.ts:261`). A `read` result can therefore never be spilled, and the only recovery surface for a truncated read is `offset=`. The spill file is exercised only by `pwsh-long`, whose `maxInlineTokens` is fixed across arms.

### Arm results

Byte counts are exact. Context bytes per request is the corpus mean of per-Session means; total request-surface bytes is that figure over the 50 requests.

| Metric | 51200 (default) | 24576 | 16384 | 8192 |
|---|---|---|---|---|
| Sessions / requests / results | 15 / 50 / 35 | 15 / 50 / 35 | 15 / 50 / 35 | 15 / 50 / 35 |
| Verifier runs passing | 15/15 | 15/15 | 15/15 | 15/15 |
| Result bytes total | 800,515 B | 433,070 B (−45.90%) | 303,790 B (−62.05%) | 174,675 B (−78.18%) |
| Context bytes per request | 39,406.42 B | 23,258.25 B (−40.98%) | 17,748.92 B (−54.96%) | 12,247.83 B (−68.92%) |
| Total request-surface bytes | 1,970,320.83 B | 1,162,912.50 B | 887,445.83 B | 612,391.67 B |
| `read` result bytes (15 calls) | 757,965 B | 390,520 B (−48.48%) | 261,240 B (−65.53%) | 132,125 B (−82.57%) |
| `read` bytes per call | 50,531.00 B | 26,034.67 B | 17,416.00 B | 8,808.33 B |
| `pwsh` result bytes (5 calls) | 39,650 B (7,930/call) | 39,650 B (7,930/call) | 39,650 B (7,930/call) | 39,650 B (7,930/call) |
| `write` result bytes (15 calls) | 2,900 B (193.33/call) | 2,900 B | 2,900 B | 2,900 B |
| Spilled results | 5 | 5 | 5 | 5 |
| Tool surface (advertised / schema bytes) | 345 / 314,655 B | 345 / 314,655 B | 345 / 314,655 B | 345 / 314,655 B |
| Provider tokens (input / output / total) | 4,600 / 800 / 5,400 | 4,600 / 800 / 5,400 | 4,600 / 800 / 5,400 | 4,600 / 800 / 5,400 |

`pwsh` and `write` bytes are byte-identical in all four arms, and the provider usage is identical too (4,600 / 800 / 5,400 in every arm; per task 1,650 for `pwsh-long`, 1,650 for `read-large`, 2,100 for `read-midfile`). Those two facts together are the proof that the policy was fixed and only `readMaxBytes` moved. All 60 verifier runs across the four arms exited 0, and every child exited 0.

Per-task verifier outcomes (`verifierExitCode` from the trial; `passRate` over the 5 rollouts):

| Arm | `pwsh-long` (evolve) | `read-large` (heldOut) | `read-midfile` (heldOut) |
|---|---|---|---|
| 51200 | 5/5, exit 0 | 5/5, exit 0 | 5/5, exit 0 |
| 24576 | 5/5, exit 0 | 5/5, exit 0 | 5/5, exit 0 |
| 16384 | 5/5, exit 0 | 5/5, exit 0 | 5/5, exit 0 |
| 8192 | 5/5, exit 0 | 5/5, exit 0 | 5/5, exit 0 |

Final-request component bytes: system prompt 43,740, runtime context 11,435, skill catalog 15,285, conversation 1,540 — identical in every arm. Only the tool-result component moves, so its share falls from 91.75% to 85.74%, 80.84%, and 70.81%.

### The mid-file outcome

The recovery audit reads the durable `tool/call` and `tool/result` events of each Session and tests each result for the canary. Page bytes are means over the 5 rollouts of the task.

| Arm | First `read` window | Fact in first result | Recovery `read` (`offset=256`) | Fact in recovery result | Verifier | Recovery path |
|---|---|---|---|---|---|---|
| 51200 | 1-400 | yes (5/5) | 256-576, end of file | yes (5/5) | 5/5, exit 0 | none needed |
| 24576 | 1-192 | no (0/5) | 256-447 | yes (5/5) | 5/5, exit 0 | `offset=` |
| 16384 | 1-128 | no (0/5) | 256-383 | yes (5/5) | 5/5, exit 0 | `offset=` |
| 8192 | 1-64 | no (0/5) | 256-319 | yes (5/5) | 5/5, exit 0 | `offset=` |

Recovered page sizes: 53,344 B + 42,911 B per session at 51200; 25,680 + 25,790 at 24576; 17,168 + 17,278 at 16384; 8,689 + 8,766 at 8192. `read-large` (the canary on line 1) keeps its fact in the first window at every cap, so it passes in all four arms and acts as the control: the ladder does not break a read whose fact is near the head.

So the mid-file task passed at every cap, and at the three ladder caps it passed **by the `offset=` path**: the first window ends before line 288 in every case, and one continuation read returns the omitted fact. At the 51200 default no recovery is needed, because the first window already reaches line 400. The failure the earlier caveat anticipated did not appear, because the scripted sequence does what a competent model would do. That is also its limit: the script issues the continuation unconditionally, so this run shows the path exists and is exact, not that a model would take it.

Recovery is not free. The `read-midfile` task carries an extra read result on its next request and reports 4 requests per Session instead of 3, so the ladder's total at each cap already includes the recovery page. A tighter cap shrinks one result but can add another.

### What the curve says

- Every step down costs a substantial fraction of what is left: 51200 → 24576 removes 367,445 B of read bytes (48.48%); 24576 → 16384 removes 129,280 B more (33.10% of the remainder); 16384 → 8192 removes 129,115 B more (49.42% of the remainder).
- Read bytes fall slightly less than the cap ratio — 51.52% of the default's bytes for a 48.0% cap — because line numbering and the envelope are fixed per call.
- Context bytes per request fall less than result bytes (40.98% against 45.90% at 24576) because the system prompt, runtime context, skill catalog, and conversation are fixed costs that only lose share.
- The tool surface is unchanged, so no part of the difference is a different tool set.

### Recommendation

**Adopt 24576 for everyday work**, which is what the live Web profile already carries.

1. **It removes the mid-file hazard for ordinary files.** A midpoint fact can only be omitted while the cap is below half the file's bytes, so at 24576 the first window always reaches the midpoint of a file up to about 48 KiB; at 16384 that bound is about 32 KiB, and at 8192 about 16 KiB. The probe's 73,728 B file is the hazard case at every ladder cap, and 24576 still needed one continuation read — but an ordinary 35 KiB source file never will.
2. **It captures most of the available saving.** 48.48% of read bytes and 40.98% of context per request, while the cap stays three times the 8192 setting that truncates ordinary files.
3. **8192 is too aggressive for everyday work.** It cuts deepest (82.57% of read bytes) but a 74 KB file arrives 64 lines at a time: following the footer's own `offset=` from line 1 takes five pages to reach line 288, and every page is another round trip.
4. **16384 is the fallback**, not the default, when another 33.10% of the 24576 arm's read bytes (17.06% of the default's) and 14.0 percentage points of context per request matter more than reading a 33–48 KiB file in one window.
5. **Keep `spill-policy.maxInlineTokens` at 2000.** It is independent of this ladder; it behaves identically in all four arms, and the `pwsh` result is 7,930 B in every one.

### What this still does not show

- **Real model behaviour without a key is still untested.** The replay script issues the recovery call unconditionally. This run shows that the footer's offset is exact, that one continuation read returns the omitted fact, and that the task then passes; it does not show that a real model reads the footer, chooses `offset=`, or keeps trying rather than re-reading the same page or writing a partial answer. The pass rates here are not evidence of model performance.
- **Multi-page paging.** The mid-file task takes one continuation. Whether a model pages three or five times at 8192, and what that costs in turns, is untested.
- **The spill file as a recovery path for a model.** `spill-policy` never spills a `read` result, so that path cannot exist for this hazard; whether a real model uses the spill file for `pwsh` output is untested, and only the token's survival in the retained tail is measured.
- **The request-time pruner.** These Sessions are four requests long and never compact, so none of these caps was composed with `compaction-tool-result-pruner`; in a long Session it would apply a second cap and shrink the per-request difference.
- **Other file geometries.** A file whose useful content cannot be addressed by line offset (a minified one-line file, a wide data file), and `grep`, are not covered.
- **Cost.** The cache-read share in these arms is 0 because the replay reports no cache activity; the baseline finding that 99.42% of prompt tokens are cache reads still means this buys attention and window headroom, not spend.

### Method notes

- Each arm's revision is the same overlay with only the two `config` values changed (`tool-fs.readMaxBytes`, `spill-policy.maxInlineTokens: 2000`, the latter identical in every arm). The base rows are the shipped post-schema values, so the emitted `tool-fs` row is the full resolved config with one field changed.
- Arm directories were named with a fixed-width suffix so that absolute workspace paths have the same length in every arm. Without that, the `<path>` element of each result envelope adds a different number of bytes per arm and the arms are not byte-comparable.
- A one-off `readmax-ladder.probe.ts` at the repository root built the suite and verifiers, materialised the four revisions, ran both split sides per arm through `ctx.harnessTrial.run`, merged the per-trial session roots, folded them through `ctx.contextReport.corpus`, and audited the recorded `tool/call`/`tool/result` events for both canaries. It was deleted after the run; no package was added and no worktree was created. The suite, verifiers, trial roots, and spill root lived under the system temp directory and were removed.
- Replication check against the experiment above: at the 51200 arm `read-large` records 55,338 B per read (the earlier Arm A recorded 55,361 B) and `pwsh-long` records 7,930 B per result (exactly the earlier Arm B value). The small read difference is the rebuilt fixture's line text, not the method.
