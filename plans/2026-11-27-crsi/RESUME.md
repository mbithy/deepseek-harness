# State after the four phases

Written 2026-12-02. Supersedes the earlier pause brief. Branch `sim-work`.

## Built and verified

| Package | Service | Tests | Coverage | Notes |
|---|---|---|---|---|
| `context-report` | `ctx.contextReport` | 22 | — | Read-only focus instrument. Live in the `web` profile. |
| `harness-suite` | `ctx.harnessSuite` | 32 | 100% | Suite loading, deterministic split. |
| `harness-trial` | `ctx.harnessTrial` | 55 | — | Candidate overlay, isolated child, world verdict, rollouts, cost. |
| `repetition-miner` | `ctx.repetitionMiner` | 80 | 100% | Incremental via per-Session seq watermark; payoff ranking; bounded scan. |
| `idle-maintenance` | `ctx.idleMaintenance` | 53 | 100% | Off by default. Child-process scan, free change detection, one notice. |
| `candidate-store` | `ctx.candidateStore` | 69 | 100% | Measured promotion, archive, recall that cannot skip revalidation. |
| `settings-tuner` | `ctx.settingsTuner` | 43 | 100% | Ladder tuning by Pareto on score and context; proposes, never applies. |

Verification on this tree: **244 tests passing, 1 skip** (the RSS budget test, unmeasurable on Windows), `typecheck` 5/5, `lint` clean at 8 of 12 threads, `build:artifacts` 8/8, `build:check` 2/2, `doc-sync` **43/43**, translation pairing 1415 pairs consistent.

## Decisions worth remembering

- **Mine the demand side.** Mining tool calls reported a supply side the user curates by hand. The unit of repetition is now the human prompt; a recurring request with stable handling is a skill, one with a fixed command sequence is a tool or script.
- **Ranking is payoff, not frequency.** `occurrences^0.5 × spread × stepWeight × (1 + failureRate)`, notes damped. Frequency surfaced habits; payoff surfaces procedures.
- **Ordering is a durable sequence.** Two candidates archived in one sweep share a timestamp, so `archivedAt` could never decide. `sequence` is the authority; domain at v2 with v1 readable.
- **Promotion cannot be asserted.** `CANDIDATE_UNMEASURED` unless a trial says not-worse-than-baseline or a named human approves.
- **Scans run out of process.** A full corpus scan peaks near 575 MB and the floor is the persistence cold read, not the miner, so the peak belongs in a disposable child.

## Open, in priority order

1. **`lastUsedAt` has no consumer.** A promoted candidate ages from proposal time and will archive itself while still useful. Needs a real use signal, which means the skill loader reporting loads back to the store.
2. **Only `skill` class can activate.** `script` and `tool` candidates have no activation path, so the demand-side classification currently has nowhere to put half its output.
3. **The persistence cold read decodes whole logs.** That is the scan memory floor for every corpus tool, `context-report` included. A streaming read is a seam change, not a per-package fix.
4. **Nothing is published.** The `web` profile links the packages from this checkout, so moving the repo or changing branch breaks the profile.

## Live settings

`tool-fs.readMaxBytes: 24576` and `spill-policy.maxInlineTokens: 2000` are applied to the `web` profile and verified in the composed config. Backups sit beside the originals: `cordis.patch.yml.bak-readmax`, `.bak-sim`, `.bak-simrows`, `package.json.bak-sim`.

## Resuming

Nothing is mid-flight. Nothing is committed beyond the four commits already on `sim-work`. If you push: `git push fork sim-work:sim`.
