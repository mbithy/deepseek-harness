# Review findings and dispositions

Two adversarial reviewers read the spec and all three plans: one for internal consistency and type correctness, one for repository-convention and gate compliance. Both were told to verify claims against source rather than trust the plans. This file records what they found, what was fixed in the documents, and what is deliberately left to the implementer with a named owner.

An implementer reads this file **before** starting. A finding listed as OPEN is a known gap in the plan, not a claim that the code is fine.

## 1. Fixed in the documents

| Finding | Fix |
|---|---|
| Bundle names used the banned `dsh-experimental-` prefix (`packages/experimental/AGENTS.md:6`, enforced by `pnpm run constraints`) | Renamed to `@deepseek-ai/dsh-harness-improvement-bundle`; Plan 1 global constraints now require `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS`, no `private`, and `publishConfig.access: public` |
| `FROZEN_ROW_IDS` named `permission-presets` and `user-approval`, which are not row ids; the real rows are `approval` and `permission` (`packages/bundle/base/cordis.patch.yml:259-265`) | Corrected, and added the requirement that every frozen id resolve in `resolvedEntries()` or fail at load with `HARNESS_FROZEN_ROW_UNRESOLVED` |
| The verifier was run through `ctx.shell`, whose `command` is a string, contradicting the "no shell interpretation" rule | Verifier now runs through `ctx.subprocess.spawn({ argv })` in spec §4.3 and Plan 1 Task 6 |
| `stdio: { stdout: 'collect' }` is not a valid disposition; `SubprocessCollect` requires `maxBytes` | Corrected in spec §4.3 and Plan 1 Task 6, with the cap as Config `maxChildOutputBytes` |
| `readFrom(0)` was treated as a string | Corrected to `{ text, nextOffset, lossy, spillPath? }` |
| `resolvedEntries()` was to shell `--dump-config`, which prints `!!js` unevaluated and applies no schema defaults | Replaced with an in-process Loader read, plus a `mergeConfig` refusal on a value that still looks like `!!js` |
| The `improvement/memory-rendered` event had no declaring package | Plan 2 now declares all five `improvement/*` members; Plan 3 imports the augmentation type-only |
| The model tool could write an observation (`record` operation) | Removed; the tool is `list \| show \| open \| predict \| accept` |
| The model tool exposed `which: 'heldOut'` | Removed; the tool runs the evolve split only |
| `ctx.session.events` does not exist as an API | All tests read a captured `ctx.events` array fed by `session/event` |
| `createLocalFs` / `FsProvider` do not exist | Corrected to `FileSystem` from `@deepseek-ai/dsh-fs` with `LocalFileSystem` mounted |
| `harness-dev-context` has no `tsdown.config.ts`, so it was the wrong scaffold template | Templates are `packages/goal/goal` and `packages/experimental/cua-bundle`; no per-package `tsdown.config.ts` |
| A tool registered inside a service package's default export would mount the service twice | Every tool moved to a `src/tools.ts` function plugin behind a `./tools` export |
| Two bundles would insert the same row ids | One bundle, `harness-improvement-bundle`, extended by Plan 3 |
| Test-only behaviour was to be a production `Config` field | Replaced with a test-only subagent provider registered through the real seam |
| `selectAdmissible` was called with a number where a baseline trial was required, and the fixture omitted usage fields | Corrected, with full usage and typed imports |
| `HARNESS_OUTCOME_UNPREDICTED` could never fire because `Attempt.prediction` is non-optional | Removed from the failure table; the enforcement is the write order, not a refusal |
| The verifier file had no home in the suite format | `verify/` added to the layout and copied into the workspace |
| `README.md` cited the wrong task numbers for three assumptions | Corrected |
| Docs lacked the pairing records, catalog regenerations, service-page mapping, SDK projection updates, and keyless snapshot scenarios the gates require | Added as explicit commands and obligations to Plan 1 Task 9, Plan 2 Task 6, and Plan 3 Task 7 |

## 2. Open, with an owner

These are real and not yet reflected in the task text.

**OPEN-1 (Plan 1 Task 7). One-task suites.** Plan 1's test support uses a one-task suite, but the format rejects fewer than two tasks and the split clamps to `n-1`. Every support fixture must use two tasks with `heldOutRatio: 0.5`, giving one evolve task. The `one-task-suite` fixture stays only as the loader's rejection case.

**OPEN-2 (Plan 1 Task 6). Usage shape.** The parser must key on `{"type":"status","phase":"step_end","usage":{…}}`. Usage is omitted when any attempt lacked a sample, so `parseUsage` returns `{ usage } | { unknown: true }` and an unknown cost fails the trial rather than reporting zero. Zero would silently disable the cost term that I5 exists to provide.

**OPEN-3 (spec §5.2, Plan 2 Task 5). Ranking inputs.** `RenderRequest` now carries `suiteId`; `CampaignRequest` still needs `includeObservations` threaded from `predictionPolicy`, and the recency term `floor(1 / (1 + days))` is degenerate. Replace it with an unfloored `1 / (1 + days)` or an explicit window, and either use or delete `recentDays`.

**OPEN-4 (spec §6.2, Plan 3 Task 4). Round order.** The pseudo-code and the per-candidate implementation disagree about whether an observation is recorded for a candidate the selector later rejects. Decide: observations are recorded for every tried candidate, and `accepted` is a separate flag set by selection. Then rewrite §6.2 and the second Task 4 test, which currently asserts no outcome event on rejection.

**OPEN-5 (Plan 3 Task 3). `ProblemRef` resolution.** `screen` should resolve `existing` (including through `resolveAlias`) and reject an unknown id there, so a stale reference fails before a round spends a trial. `ScreenedCandidate.mergedFrom` needs to become `proposals: readonly Proposal[]`, and `Attempt` needs a place to record the proposals that produced one revision, or the attribution claim should be dropped.

**OPEN-6 (Plan 1 Task 1). Two weak tests.** The salt test asserts two different salts produce different splits, which is likely but not guaranteed; pin the expected sets instead. The suite-growth test asserts only lengths; assert that at least one held-out id changed.

**OPEN-7 (Plan 2 Task 5). `omitted` semantics.** Redefine as "problems whose full block was not emitted" so the oversized-first-problem test's expectation follows from the definition.

**OPEN-8 (spec §9, Plan 3). Two sources of truth for campaign parameters.** `CampaignRequest` and the plugin `Config` duplicate `rounds`, `maxTotalTokens`, `memoryMode`, and `predictionPolicy`. State that the request wins over Config, and delete `maxTrialsPerRound`, `maxWallClockMs`, and the duplicate `maxMemoryChars` name.

**OPEN-9 (spec §3.3 versus §9). Split inputs.** §3.3 says `heldOutRatio` and `salt` are Config; §9 says `harness-suite` has no fields and `split()` takes them as arguments. Delete the §3.3 sentence.

**OPEN-10 (Plan 1 Task 2). The shell guard over-rejects.** Rejecting whitespace in `verify.argv[0]` refuses a legitimate absolute interpreter path such as `C:\Program Files\nodejs\node.exe`. Reject only shell metacharacters.

**OPEN-11 (Plan 2 Task 4). Resolution on empty evidence.** `accept` resolves a problem when `missed` is empty, which an empty prediction satisfies trivially under `predictionPolicy: 'optional'`. Require a non-empty prediction for resolution.

**OPEN-12 (Plan 2 Task 6). Projection test names.** The registry is `ctx.sessionProjections`, and the view type `ProblemSummary` is undefined. Name both before writing the test.

**OPEN-13 (all plans). Event JSDoc.** `AGENTS.md` requires `@mode` and payload `@param` on every `SessionEventMap` member. Every "JSDoc saying it is log-only" in the plans must say `@mode log` too.

**OPEN-14 (Plan 3 Task 7). Tautological ablation test.** `rendered.every(e => chars === 0)` passes on an empty array. Assert at least one event exists first.

**OPEN-15 (Plan 3 Task 2). Vacuous assertion.** `toMatchObject({ agentPreset: undefined })` passes when the key is absent; assert the fields the call must carry (`delivery`, `outputSchema`, `parent`, `signal`).

## 3. Accepted as out of scope

- `plans/` is a new root tree outside the documented layout. It is a working artifact, not product documentation; the durable home for this material is `docs/subsystems/harness-improvement.md` plus the package READMEs, both of which the plans create. `docs/AGENTS.md` tier rules apply to that promotion, not to this directory. The tree is not scanned by `verify-md-links`, `verify-md-wrap`, or `verify-doc-budgets`, so it cannot break a gate; it is tracked by `verify-repository-references`, which is why no commit identifier appears in it.
- A container or microVM boundary. DSH has none. The plans say so in every README limitations section rather than implying otherwise.
- Reproducing the paper's benchmarks. Plan 1 builds the machinery and ships no suite; which suite to ship is decision D4 in [verification.md](verification.md).
