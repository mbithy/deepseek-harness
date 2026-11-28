# Verification record and open risks

What was actually executed while producing these plans, what it proved, what it did not, and what still needs a paid run or a decision.

## 1. Probe transcript

Environment: Windows, PowerShell 7, checkout `E:\Projects\deepseek-harness`, release `0.2.2-rc.5`. No `DEEPSEEK_API_KEY` in the environment and no root `.env`, so no model call was possible or attempted.

### Probe A: an overlay replaces a row's config

Input file:

```yaml
- id: session-persistence-jsonl
  config:
    root: C:\Temp\crsi-probe\sessions
- id: storage
  config:
    root: C:\Temp\crsi-probe\storages
- id: repeat-tool-reminder
  config:
    thresholds: [2, 4]
```

Command: `pnpm dsh --profile headless --patch <file> --dump-config`.

Result: `session-persistence-jsonl` and `storage` both showed the new `root`, and `repeat-tool-reminder` showed `thresholds`. **Proves** that a temp overlay file takes effect at composition time and needs no profile edit, no install, and no second `DSH_HOME`.

### Probe B: `config` is replaced wholesale

Same dump. The `repeat-tool-reminder` row printed only `thresholds`; the base layer's `argumentsPreviewChars` was not carried through the patch. **Proves** that a candidate overlay must supply a complete row config. This is why spec §4.1 makes `mergeConfig` mandatory and why Plan 1 Task 4 Step 1 exists.

### Probe C: repetition and ordering

Two overlay files, `A` setting `storage-json.root` to `.../A` and `B` setting it to `.../B`, passed as `--patch A --patch B`.

Result: the dump showed `root: C:\Temp\crsi-probe\B`. **Proves** two things the design depends on: `--patch` accepts repetition, and the later overlay wins for the same row. That is the mechanism behind spec §10 invariant 2, not a convention we hope holds.

### Probe D: which row owns the storage root

Reading `packages/bundle/base/cordis.patch.yml:183-190` while the probe was live showed that `storage` carries no `root` and `storage-json` owns `root: !!js dshHomePath('storages')`. **Corrects** an initial assumption. Probe A patched the wrong row and would have silently stored nothing; the plans patch `storage-json`.

## 2. What is proven, and what is not

| Claim | Status |
|---|---|
| A candidate composition can be one YAML overlay | Proven by probe A |
| Sessions and storage can be redirected by config alone | Proven by probe D plus probe A on the corrected row |
| A later overlay wins, so the transport file can guard the roots | Proven by probe C |
| Row-level replace needs a full config | Proven by probe B |
| A headless child writes only to the redirected roots | **Not proven.** Stated as the first assertion of Plan 1 Task 7. |
| `dsh --profile headless --json` emits parseable NDJSON with usage | **Not proven.** Plan 1 Task 6 pins the parser against a recorded fixture before any paid run. |
| A recorded replay can drive the real child keylessly | **Not proven.** Plan 1 Task 9 builds it. Until it exists, every trial test uses a stub child. |
| A trial score improves when the composition improves | **Not proved, and not provable without a paid campaign.** This is the paper's own open question, and nothing in these plans claims an answer. |

## 3. Risks the plans carry

**R1. Process cost per task.** One `dsh` child per task means Node startup per task. For a 20-task suite that is 20 startups. The plans accept this because a model call dominates a startup by orders of magnitude, but a suite of fast deterministic tasks would be dominated by it. Mitigation if it bites: batch tasks per child, at the cost of isolating one task's state from another.

**R2. The `dsh` binary resolution.** Plan 1 resolves the binary from the running installation, following `packages/subagent/subagent-dsh-sdk/src/index.ts:182`. A source checkout launched through tsx may resolve to a source launcher whose startup differs from a built one. The plan's `dshBin` Config field is the escape hatch, and the resolver must be proved in both launch modes rather than assumed.

**R3. Windows path handling.** The probes ran on Windows and the scratch roots are absolute Windows paths embedded in YAML. A backslash inside a double-quoted YAML scalar is an escape. The emitter must use a YAML library's dump path, never string interpolation. This is a one-line trap worth naming because the first probe wrote literal `C:\Temp\...` by hand.

**R4. Trial scores are samples.** No plan asserts an exact score in a keyless test. Any future gate that does will be flaky by construction. `docs/testing.md` and the CI reliability skill already forbid the shapes that would appear.

**R5. The loop can spend a lot.** Budgets are Config, defaults are conservative (one trial at a time, an explicit token ceiling), and two independent stops (`budget-limited`, `stalled`) exist. None of that prevents a user from setting a large `maxTotalTokens`. The package README states the cost model plainly, which is the honest mitigation for a capability whose purpose is to run many paid trials.

**R6. Interface compatibility is now a checked predicate, but only for row ids.** A candidate that names rows present in the base composition is compatible with it by construction. What is not checked is whether a plugin's *behaviour* remains meaningful under a config value it accepts. A schema-valid config can still be nonsense. That is why every candidate is measured rather than trusted, and why the loop's whole value is the trial, not the edit.

## 4. Decisions still open, with a recommendation

**D1. Where the campaign's images and large artifacts live.** Trials produce session logs and workspaces under a campaign root. Nothing in these plans reclaims them. Recommendation: leave reclamation to the existing `pnpm run clean` and session retention policies rather than adding a third lifecycle, and revisit only if a campaign root proves to grow without bound.

**D2. Whether a campaign should be able to promote its own winner.** The plans say no, and require the existing Plugin Manager path. A future setting could allow promotion behind an approval, but it should not exist until the trials have been run enough that a winning overlay is worth trusting automatically.

**D3. Whether the memory should also serve a human.** The projection in Plan 2 Task 6 is client-visible but nothing renders it. A sidebar view of problems and attempts would make the record useful to a person, not only to an optimiser. Out of scope here, cheap to add later.

**D4. Whether the paper's four domains should be reproduced.** The plans build the machinery; they do not ship a suite. Reproducing Terminal-Bench or an eight-dataset classification suite is a separate decision with its own licensing, cost, and determinism questions. A small native suite for DSH's own regressions is the cheaper first target and the one that would catch a DSH composition regression.

## 5. What would falsify this plan

Written down so a later reader can check rather than trust.

- If a headless child cannot be confined to a scratch session root by config alone, Plan 1 Task 7 fails and the whole trial design needs a separate `DSH_HOME`, which changes its cost model.
- If `--dump-config` cannot be made to emit the resolved entry list with usable configs, `resolvedEntries()` has no implementation and `mergeConfig` has no base to merge against.
- If the real child path cannot be driven keylessly, every test in Plans 1 and 3 depends on a paid key, which makes the capability untestable in CI and should stop the work.
- If a measured campaign shows no improvement over the empty-overlay baseline on a suite where a hand-written better composition is known to score higher, the loop is not finding real edits and Plan 3 should not ship.
