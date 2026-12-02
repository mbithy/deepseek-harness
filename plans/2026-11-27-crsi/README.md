# Self-Improvement Memory for DSH: impact assessment and implementation plan

Target paper: *Self-Improvement Memory Enables Continual Recursive Self-Improvement*, arXiv:2611.18856v1, 13 Nov 2026. Xin Yu, Fei Xia, Jiaqi Pan, Youbao Tang, Chengzhi Liu, Adams Yu, Sicong Jiang, Yanfei Chen, Lingzhou Xue, Ting Yu. Google Cloud AI, Google DeepMind, Google Cloud AI Research, Pennsylvania State University. CC BY 4.0.

## Contents

- [1. Verdict](#1-verdict)
- [2. What the paper actually claims, in numbers](#2-what-the-paper-actually-claims-in-numbers)
- [3. Where the evidence is weaker than the framing](#3-where-the-evidence-is-weaker-than-the-framing)
- [4. What is genuinely new](#4-what-is-genuinely-new)
- [5. Why DSH is the right substrate](#5-why-dsh-is-the-right-substrate)
- [6. What DSH lacks that the paper takes for granted](#6-what-dsh-lacks-that-the-paper-takes-for-granted)
- [7. Six improvements on the research](#7-six-improvements-on-the-research)
- [8. Delivered plans](#8-delivered-plans)
- [9. Verified versus assumed](#9-verified-versus-assumed)
- [10. Status at 2026-11-30](#10-status-at-2026-11-30)

-----

## 1. Verdict

**Impactful as a direction. Modest as a technique. Unusually well matched to DSH, but not in the form the paper ships.**

The paper names and formalises a real problem that DSH is already living through: harness configuration that was tuned for one model and one task distribution stops being right when either changes, and the configuration alone does not explain itself. That framing is worth adopting.

The measured effect is real but bounded. On the paper's strongest study ten independent paired runs give +2.36 points on a base of 18.36, which is about +12.8% relative over continuing without memory. Six of the ten conditions outside that study have n=1, and one of them (Gemini 4 Argon) goes the other way.

The reason to build is not the +2.36. It is this: **the paper takes for granted an ability DSH does not have at all, namely measuring whether a harness composition is better.** DSH has performance gates and recorded-transcript replay, and no scored task suite, no candidate composition object, no isolated evaluation, and no durable record of a harness edit. Without that substrate the paper's mechanism cannot even be tested here, and every other improvement claim about DSH configuration is unfalsifiable.

So the plan inverts the paper. It builds the measurable candidate loop first and treats the improvement memory as that loop's audit log, because that is also the paper's own dependency order: a memory of past fixes is worthless to an optimizer that cannot tell whether its last fix worked.

**Recommendation: adopt the problem framing and the record's structure; build the measurement substrate as the primary product; run the memory on top; fix six specific weaknesses in the research while doing so.**

## 2. What the paper actually claims, in numbers

Setup: four domains (coding, text classification, agentic workspace, engineering design). Ten optimisation rounds, five candidate proposals per round, five rollouts per task. Source RSI uses Claude Opus 5.5; the target policy, proposer, and selector are Gemini 3.8 Flash. Four conditions share matched starting harnesses, round counts, and candidate budgets: Cold Start (seed harness, no memory), Harness Transfer (source-evolved harness, no memory), Problem-Only Memory (harness plus root-cause names only), and Full SIM (harness plus the complete record, updated during target optimisation).

| Result | Number |
|---|---|
| Paired coding study, ten independent source runs | SIM wins 9/10; mean 21.70 vs 19.33 from a shared start of 18.36; mean advantage **+2.36**; 95% CI [1.05, 3.68]; t(9)=4.06; signed-rank p=0.003; d_z=1.28 |
| Cross-dataset continuation (6 settings) | Full SIM highest in all six; **+2.43 to +4.35** over Harness Transfer |
| Cross-model Opus→Gemini (4 domains) | Full SIM highest in all four; **+3.60 to +11.33** over Harness Transfer; workspace 68.41 → 84.75 vs 73.42 |
| Model-generation chain, TB2.1 | Gemini 3.5 Flash +3.5, 3.8 Flash +1.6, **4 Argon −0.8** versus fresh RSI |
| Source transfer is not automatically positive | Opus-evolved harness starts below the Gemini seed in every domain (deficit 0.60 to 5.48). A text-classification harness starts at 72.92 against the seed's 75.72. |
| Problem-Only versus Harness Transfer | −1.82 to +2.40. The sign is unstable across settings. |

The structural claim, which is the important one, is that **the harness alone under-explains itself**. An evolved 275-line completion interlock carries no record of why it exists, so the no-memory continuation in the paper's own case study repairs it four times, twice for deadlocks it did not cause, and attributes it to its own first round when it was inherited from the source run.

## 3. Where the evidence is weaker than the framing

These are the reasons the plan does not simply reimplement the paper.

1. **No compute-matched control.** Full SIM injects the entire memory into both the proposer and selector system prompts ("Both read all entries without retrieval or truncation"). The comparison matches rounds and candidate count, never proposer context or token spend. Some unknown share of the gain is "the optimiser had more context", not "the optimiser had this record".

2. **Pre-registration is never ablated.** Every attempt records `predicted` before evaluation and `fixed`/`missed` after. That is a distinct mechanism from memory: it forces a falsifiable commitment and removes post-hoc rationalisation. The Full-SIM versus Problem-Only cut varies six fields at once, so the paper cannot say whether the prediction discipline or the retained outcomes drive the result.

3. **The record is unverified self-report.** `what`, `files`, `passed`, `total`, `fixed`, `missed` are written by the optimiser into one JSON file. Nothing recomputes them. A wrong entry persists and biases every later round, and the paper's own F.2 case shows entries whose predictions stayed unresolved.

4. **Unbounded memory does not scale.** Whole-record injection is cache-hostile and stops working past a few dozen problems. The paper treats the absence of retrieval as a design choice rather than a limit.

5. **No cost reporting whatsoever.** Not one condition reports tokens or wall-clock. A 2-point gain at five times the cost is a bad trade and the reader cannot tell which they are looking at.

6. **Held-out integrity is procedural.** The ethics section recognises that a self-modifying harness could satisfy an evaluator without solving the task, then enforces it by saying the authors kept held-out feedback away from the optimisation agents. That is an organisational claim, not a mechanism.

7. **Memory is per campaign, not per installation.** `carried_from` links one source run to one target run, and the artifact is one JSON file per run. The paper's own framing (continual) implies a store that accumulates across many campaigns and many models. The artifact does not.

8. **Interface compatibility is doing unexamined work.** "Compatible executable interface" is a precondition in every transfer experiment and is never defined. What makes two harnesses interface-compatible is exactly the property that determines whether an attempt can be replayed at all.

## 4. What is genuinely new

Adopt these, and give the paper credit for them.

- **The problem, named and controlled.** Continual harness optimisation under model drift and data drift, with a clean three-way control: cold start, carried harness, carried harness plus memory.
- **Memory for the optimiser, not for the policy.** The record conditions the agent that edits the harness, never the agent solving the task. This is correct scoping and it avoids contaminating task context.
- **Attempts are grouped by root-cause hypothesis, not by edit.** This is the structural insight. It makes "the diagnosis transfers, the implementation does not" representable, which is precisely the completion-gate case. An edit-keyed history cannot express it.
- **Unsuccessful and reverted attempts are kept, with unresolved predictions retained.** The P8 record keeps a blocking attempt that later edits changed, so the search history survives the harness changing under it.
- **The empirical demonstration that transfer without memory can be worse than not transferring.** 73.42 versus 75.92 and 68.41 versus 73.89 are concrete, negative, and useful.

## 5. Why DSH is the right substrate

Three of the four things the paper needs already exist here.

**A durable, typed, replayable record of every model request, tool call, and result.** `SessionEventMap` (`packages/core/session/src/types.ts:287`) with the model-visible-implies-logged invariant enforced by the compiler, the runtime commit path, the generated persistence catalog, and the restore refusal. The paper hand-records `what`/`files`/`passed`/`total`; DSH already has the ground truth those fields are trying to approximate.

**A declarative harness.** A DSH composition is ordered patch layers of `PatchOptions` (`packages/boot/app-boot/src/index.ts:556`), bundles, agent presets, skills, and volatile settings. There is no Python middleware to patch into a `terminus_2.py`. An "edit" is a row operation, which means it is diffable, machine-checkable, attributable to a component, and reversible.

**A composition toolkit.** `plugin_manager` installs and enables bundles. `config_editor` validates a complete candidate before touching disk (`packages/boot/config-editor/src/index.ts:91-114`). `cordisInspect` gives an optimiser a read-only view of its own live surface. The preset registry already retains revisions of a composition by reference, which is the only existing precedent for keeping a candidate around.

Plus orchestration and cost control the paper would have needed anyway: `ctx.subagents` with an awaitable `delivery: 'caller'` activation, `ctx.workflowEngine` for fan-out, `token-meter` for usage, and `ctx.sandbox` for confinement.

## 6. What DSH lacks that the paper takes for granted

- **No scored task suite.** `test:snapshot` replays recorded transcripts deterministically and `benchmarks/` measures latency and memory. Neither answers "did this composition do the task better". The single task-level fixture in the repository is one key-gated boolean e2e test.
- **No candidate composition.** There is one live profile per process. No object represents "a composition that is not running", no diff between two compositions, and no rollback as a unit.
- **No isolated evaluation.** Nothing can boot a candidate and run tasks against it.
- **No durable record of a harness edit.** No session event records a plugin install, enablement, or config change. The resulting composition is not reconstructable from the log, which violates the repository's own invariant for model-visible state.
- **No memory of the improvement process.** The closest analogues are the `goal` durable fact with its rendered round prompt and `ralph`'s per-round handoff. Neither accumulates.
- **No policy seam for "may the agent change its own harness".** The only gate is an approval prompt inside `plugin_manager`.

## 7. Six improvements on the research

Each one is a decision the plans implement, not a suggestion.

**I1. The candidate is a declarative overlay, so an attempt is a structured operation set.** An attempt's `what`/`files` becomes a list of row operations over a resolved composition. Reuse, revise, and remove stop being prose judgements and become diffs. Verified constraint: a patch replaces a row's `config` wholesale, so the overlay generator must materialise the fully resolved config for that row and then apply the delta. Writing only the delta silently drops values set by earlier layers.

**I2. Observe, do not self-report.** The optimiser writes exactly one thing before evaluation: the predicted fix set, which is the pre-registration. `fixed`, `missed`, `passed`, `total`, and cost are derived from trial results and the child session log. The store refuses an observed outcome for an attempt with no prior pre-registration. This closes weakness 3 and makes weakness 2 ablatable through configuration rather than a code fork.

**I3. Bounded ranked recall instead of whole-record injection.** Entries are ranked by component overlap, then suite and model similarity, then unresolved predictions, then recency, and rendered under a configured character cap. This closes weakness 4 and makes weakness 1 testable, because a token-matched control run becomes a configuration value.

**I4. Tamper-resistant evaluation by construction.** Three mechanisms, none of them advisory: a frozen row set that no candidate may touch; the trial transport overlay applied after the candidate overlay so the candidate cannot redirect session or storage roots (verified: the last `--patch` wins); and held-out outcomes written to a table the proposer's renderer never reads. This closes weakness 6.

**I5. Cost is a first-class outcome and selection is Pareto on score and cost.** Every trial records tokens and wall-clock from the child's structured output. This closes weakness 5.

**I6. The store is installation-level, keyed by component and campaign.** Problems accumulate across campaigns, models, and suites, with the campaign, round, suite, model and profile recorded on every attempt. This closes weakness 7.

Two smaller additions: the paper's `carried_from` becomes ordinary context fields rather than a second code path, and interface compatibility becomes an explicit checked predicate over row ids instead of an assumption.

## 8. Delivered plans

Build order is dependency order. Each plan produces working, testable software on its own.

| Plan | Packages | Delivers | Why it is separable |
|---|---|---|---|
| [Plan 1](plan-1-harness-suite-and-trial.md) | `experimental/harness-suite`, `experimental/harness-trial` | Task-suite format, deterministic split, candidate overlay, isolated child trial, world verification, scoring, cost, results store, `harness_trial` tool | Useful with no memory and no loop: it answers "is this composition better" for any DSH change |
| [Plan 2](plan-2-improvement-memory.md) | `experimental/improvement-memory` | Durable installation-level improvement store, session events, projection, pre-registration enforcement, derived observations, bounded rendering, `improvement_memory` tool | Useful with no loop: it is a design-rationale store DSH does not have |
| [Plan 3](plan-3-self-improvement-driver.md) | `experimental/self-improvement`, `experimental/self-improvement-bundle` | Proposer and selector agents, screening with the frozen guard, round driver, memory modes, Pareto selection, campaign report, `improve_harness` tool, skill | Consumes 1 and 2; ships default-disabled |

The [spec](spec.md) carries the entity definitions, service seams, event and config vocabularies, and the full decision log. Read it before any plan. [verification.md](verification.md) records the probes behind the feasibility claims, the risks the plans carry, and what would falsify them. [review-findings.md](review-findings.md) records an adversarial review of these documents, what it corrected, and the **OPEN** items an implementer must resolve in the task that owns them; read it before starting any task.

## 9. Verified versus assumed

Verified in this checkout, on Windows, against release 0.2.2-rc.5:

- A temp YAML overlay passed as `--patch` replaces the targeted row's `config` and takes effect at composition time (`session-persistence-jsonl`, `storage`, `repeat-tool-reminder` all observed replaced in `--dump-config`).
- `--patch` accepts repetition, and a later overlay wins over an earlier one for the same row. This is what makes the transport-last tamper guard structural rather than advisory.
- A patch replaces `config` wholesale: the dump showed only the fields the overlay supplied. The overlay generator must therefore compose the resolved config with the delta.
- The correct row for storage isolation is `storage-json`, not `storage`. `storage` carries no `root` in `packages/bundle/base/cordis.patch.yml:183-190`; `storage-json` owns `root: !!js dshHomePath('storages')`.
- Both isolation controls are ordinary config fields with no code change: `session-persistence-jsonl.config.root` and `storage-json.config.root`.

Assumed, and therefore each is the first test in its plan:

- That a headless child with both roots redirected writes nothing to the user's `DSH_HOME`. Plan 1 Task 7 proves this by asserting the scratch roots are populated and the user's session root gains no entry.
- That `dsh --profile headless --json` emits parseable NDJSON carrying usage. Plan 1 Task 6 pins the parser against a recorded fixture before any paid run.
- That `llm-replay` can drive the child keylessly so the whole trial mechanism is testable without a model key. Plan 1 Task 9 builds exactly that fixture.

No paid run was performed during this assessment. There is no `DEEPSEEK_API_KEY` in the environment and no root `.env`, so every claim above about trial mechanics is a composition-time observation, not an end-to-end scored run. The plans are written so that the mechanism is proven keylessly before anyone spends money on it.

## 10. Status at 2026-11-30

The programme moved from plan to running capability.

**Built and green on 0.2.3-alpha.2.** `context-report`, `harness-suite` and `harness-trial` plus the default-off `harness-improvement-bundle`. 109 tests across 17 files, `typecheck` 5/5, `lint` 0 warnings and 0 errors, `build:artifacts` 8/8, `build:check` 2/2. The cordis 4.2.0-alpha.1 bump did not break them; the only adaptation was `context-report`'s `package.json` and two of its tests. The four packages required a version bump from 0.2.2-rc.5, which the workspace-version-coherence gate rejects.

**Rebased and integrated.** `sim-work` carries three commits on the fork's `sim` (0.2.3-alpha.2), three ahead and zero behind, so it pushes as a fast-forward: `git push fork sim-work:sim`.

**Live.** All five rows are mounted in the `web` profile and both tools registered after a restart. They are unpublished workspace packages, so they are linked from the checkout through `link:` dependencies rather than installed from a registry. A patch row naming a package directory composes but does not load (`ERR_UNSUPPORTED_DIR_IMPORT`), which is why the link route is the supported one.

**Measured.** The first live profile, over the ten most recent Sessions, is in [focus-findings.md](focus-findings.md#second-measurement-the-live-profile-after-integration): tool results 76.03% of context bytes, skill catalog 3.23%, tool surface 39.8 advertised with 260 never called, cache-read share 99.52%. The catalog figure is roughly three times the 1% ceiling the baseline suggested, so that earlier correction was itself too confident.

**Settings.** `tool-fs.readMaxBytes` is 24576 and active. `spill-policy.maxInlineTokens` remains at the shipped 12500 by choice, to be revisited after use, so only the read half of the measured 83.72% reduction is live.

**Deferred.** Plan 2 and Plan 3 are unbuilt. The bundle icon has no designer approval. Nothing is published; the profile depends on the checkout path.
