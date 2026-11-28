# Machine capability awareness and harness portability

Two related capabilities: knowing what the machine can do, and moving a harness to a different machine whose capabilities differ. Design note, not yet implemented. Companion to [skill-induction.md](skill-induction.md).

## 1. What "aware of the machine" should and should not mean

The useful version is narrow and enforceable: a **capability profile** for the current host, exposed as a service, consulted by plugins that already know they have a resource cost. The useless version is the one worth refusing: claiming the harness can know in advance whether an arbitrary task will fit. Most work here is software work whose resource needs are unknown until it runs, and a harness that refuses tasks on a guess is worse than one that tries and fails loudly.

So the rule: **capability informs decisions the harness can actually price, and never gates a task on a guess.**

Decisions the harness can price today:

- **Local model load.** A local runtime needs weights in memory; the profile says whether they fit. Hard gate, because the failure is an OOM rather than an error message.
- **Build and test concurrency.** The repo already calibrates against host capacity for benchmarks (`benchmarks/support/machine-profiles.ts`, `benchmarks/support/calibration.ts`); the same numbers should be available to plugins that fan out work rather than rediscovered per plugin.
- **Compaction and context budget.** Context window is a model property, but the ability to hold a large in-memory session is a host property, and the session corpus already has a memory-limited gate.
- **Local inference and speech/vision runtimes.** Anything that shells out to a heavyweight local binary.
- **Trial and campaign concurrency.** One trial per child process is fine on a workstation and wrong on a laptop with four cores and no swap headroom.

What it must not do: refuse a coding task because RAM is low. The correct behaviour there is to *inform* the context and let the model plan smaller steps, which is a prompt decision, not a capability refusal.

## 2. Shape

```ts
interface MachineCapability {
  cpuCores: number
  cpuModel: string | undefined
  totalMemoryBytes: number
  availableMemoryBytes: number
  gpu: { kind: 'none' | 'discrete' | 'integrated'; name?: string; memoryBytes?: number }[]
  platform: 'win32' | 'darwin' | 'linux'
  arch: string
  /** Coarse class, derived from cores and memory, for prompting rather than enforcement. */
  class: 'small' | 'standard' | 'large'
}
```

Service key `ctx.machineCapability`, one method `get(): Promise<MachineCapability>`, cached per process and refreshed on demand.

Two consumers with different needs. **Enforcement consumers** ask a specific question they can price (`canHoldModel(bytes)`, `recommendedParallelism()`). **Prompt consumers** ask for a short rendered line for the model's runtime context. The second is model-visible, so it must be logged like any other injected context and must be coarse: a hardware fingerprint is both a privacy leak and noise the model mostly cannot use.

Keep it local. Nothing about the host leaves the machine, no telemetry, and the coarse class rather than the exact numbers is what reaches a prompt.

## 3. Portability: export and re-fit

A DSH harness is already close to portable: a profile is a directory holding a bundle list, a patch file, installed plugins, and a lockfile (`docs/architecture.md:15-23`). What is missing is a **self-describing export** and a **re-fit on import**.

### The export

An archive with a manifest, not a copy of `node_modules`:

```
harness-export/
  manifest.json          # format version, dsh version, bundle list, host capability at export
  profile/package.json   # dsh.profile.bundles, dependency list
  profile/cordis.patch.yml
  profile/pnpm-lock.yaml
  skills/                # user and induced artifacts, with their lifecycle state
  memory/                # improvement records, if Plan 2 is installed
  settings/              # volatile settings values, secrets excluded
```

Three rules that make it portable rather than merely copyable:

1. **Version it.** The manifest names the DSH version and the format version. Importing an export from a newer harness into an older one must fail loudly rather than half-work.
2. **Never carry secrets.** Credentials live in the credentials seam, not in a profile export. The export references credential *names* and leaves values behind.
3. **Carry lifecycle state, not only files.** An archived skill arrives archived, with its validation environment, so the target machine inherits the trust decisions rather than re-trusting everything.

### The re-fit

Import computes the delta between the export's recorded capability and the target's, then proposes a **reduction or an extension**:

- **Reduce** when the target is smaller: drop bundles that are not in use, cap concurrency, prefer a remote model route over a local one, prune the skill catalog to what the smaller machine can afford to inject, lower compaction thresholds.
- **Extend** when the target is larger: re-enable the heavier local runtimes, raise concurrency, allow larger context budgets.

The re-fit is a **proposal**, not an automatic mutation. It produces a patch the user reviews, for the same reason a campaign produces a patch rather than editing the profile: a machine change is exactly when an automatic composition change is most likely to be wrong.

### Why this belongs with capability awareness

Without the target's capability profile, re-fit is guesswork. With it, "this harness came from a 64 GB workstation and is landing on a 16 GB laptop" is a fact the importer can act on. The two features are one subsystem, and building portability first would force it to guess.

## 4. Order

1. Capability profile service, read-only, cached, plus the coarse prompt line. Small and useful on its own; it also gives the trial runner a real concurrency default instead of a constant.
2. Export with a versioned manifest, including skills and lifecycle state.
3. Re-fit on import as a reviewed patch.
4. Idle re-profiling: the profile is not static. Memory pressure changes within a session, so `availableMemoryBytes` refreshes on demand rather than being read once at boot.

## 5. Honest constraints

- **No GPU abstraction.** Detecting a usable accelerator is platform-specific and version-fragile. Report what is detectable and degrade to `kind: 'none'` without guessing; a wrong "you have a GPU" is worse than an honest "unknown".
- **Memory numbers are advisory.** `availableMemoryBytes` is a snapshot that is stale immediately. It gates only decisions where the margin is large.
- **An export is not a backup.** It carries composition, skills, and memory, not session history. Sessions are large, personal, and already have their own export path.
- **Portability is asymmetric.** Export is cheap; import is where the work is, because the target's capability and the source's assumptions differ. Budget accordingly.
