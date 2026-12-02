# Repetition miner: two runs over the real corpus

Two `full: true` runs of `@deepseek-ai/dsh-repetition-miner` over the developer's own store at `%USERPROFILE%\.dsh\sessions`, on 2026-12-02. The first mined tool calls as the repeated unit; the second mines the human request and records the tool calls only as its handling. Both were full runs, so every listed Session was re-mined from zero; the second ran from the package source through tsx against a fresh temporary storage root, with the persistence and storage packages from the current build.

The corpus itself moved between the runs: the persistence listing exposed 64 Sessions (150,946 events) for the first run and 65 Sessions (154,335 events) for the second, so about 3,400 events are new rather than re-read. The store holds 77 top-level and 194 subagent Session files; the listing exposes 65 top-level ones, and the miner reads the listing, so the unlisted files are outside both runs.

## Tool-call mining (first run)

The extraction counted contiguous `tool/call` windows of one through five steps inside a turn, stripped shell setup, suppressed prefix windows, and ranked by the same payoff score. One run took 106.3 s, peaked at 662.4 MB RSS from a 107.4 MB start, and read its table back in 3.4 ms.

| Measure | Value |
|---|---|
| Sessions scanned | 64 |
| Events scanned | 150,946 |
| Patterns after pruning | 1,779 |
| `script` patterns | 119 |
| `skill` patterns | 244 |
| `note` patterns | 1,416 |
| Patterns passing the 3-occurrence / 2-Session gate | 225 (7 script, 7 skill, 211 note) |
| Patterns pruned | 0 |
| Refused Sessions | 0 |
| Mine duration | 106.3 s |
| Peak RSS during the scan | 662.4 MB (631.6 MiB) |
| Patterns read back | 3.4 ms |

The top twenty by score were harness machinery: `Select-String` pipelines, `get_goal > update_goal(complete)`, `wait_agent > wait_agent > list_agents`, repeated `read README.md`, `Get-Date`, and `python -c` chains. Nothing in the list was a repeated thing the person had asked for; it was a record of how the agent worked. The report's own conclusion was that the judgement patterns were real but the list still described a curated supply side.

## User-request mining (second run)

The source is now `user-request` by default. The miner reads `user/message` events whose `source.kind` is `user`, normalises each prompt into a request shape (lowercased, whitespace-collapsed, absolute paths to `<path>`, UUIDs and dates and 8+ hex tokens and bare numbers to `<id>` / `<date>` / `<num>`, leading fillers and trailing politeness stripped, capped at 400 characters), pairs each occurrence with the normalised tool calls between it and the end of its turn, and clusters shapes at token-set Jaccard similarity 0.8 in canonical order. A cluster is a `script` only when every occurrence had the same all-shell handling, a `tool` for one fixed tool call, a `skill` when the handling shape is stable, and a `note` when the handling varies or the turn ran no tool. A request seen once is accumulated but not reported. The package README owns the exact rules; the classification is deterministic and uses no model or embedding.

The run took 73.8 s and peaked at 520.8 MB RSS from a 104.6 MB start; the read-back took 1 ms.

| Measure | Value |
|---|---|
| Sessions scanned | 65 |
| Events scanned | 154,335 |
| Human prompts mined | 1,203 (3 more normalised to no shape) |
| Distinct request shapes | 1,154 |
| Shapes seen once | 1,127 |
| Shapes repeated | 27 |
| Clusters after pruning | 32 |
| `script` clusters | 0 |
| `tool` clusters | 0 |
| `skill` clusters | 1 |
| `note` clusters | 31 |
| Clusters passing the 3-occurrence / 2-Session gate | 7 (all `note`) |
| Clusters pruned | 0 |
| Occurrences dropped by the per-Session cap | 0 |
| Refused Sessions | 0 |
| Mine duration | 73.8 s |
| Peak RSS during the scan | 520.8 MB (496.7 MiB) |
| Clusters read back | 1 ms |

The shape table shows what the corpus actually is: 1,154 distinct requests for 1,203 occurrences, with 1,127 shapes seen exactly once and 76 occurrences in the 27 repeated shapes. The largest repeated families are `done` (7), `update projects-memory` (6), `retry` and `what is the project about` and `update projects memory` (4 each). The seven clusters that pass the plan's frequency-and-scope gate are `update projects-memory` (6 occurrences, 5 Sessions), `done` (7, 3), `retry` (4, 3), `update projects memory` (4, 3), `what is the project about` (4, 2), `commit` (3, 3), and a cluster whose whole shape is a single `<path>` (4, 4).

### Top 20 request clusters by score

Dates are UTC, rounded to the minute. Every row's class came from the documented rule shown beside it. The request excerpt is the cluster's representative request shape, capped for this table.

| # | Class | Rule | Score | Occurrences | Sessions | First seen | Last seen | Request excerpt |
|---|---|---|---|---|---|---|---|---|
| 1 | `note` | `variable-handling` | 10.72 | 6 | 5 | 2026-09-17 05:17 | 2026-11-21 14:38 | `update projects-memory` |
| 2 | `note` | `variable-handling` | 6 | 4 | 4 | 2026-09-03 09:12 | 2026-12-01 19:44 | `<path>` |
| 3 | `note` | `variable-handling` | 4.96 | 7 | 3 | 2026-10-22 11:20 | 2026-12-01 20:19 | `done` |
| 4 | `note` | `variable-handling` | 4.5 | 4 | 3 | 2026-09-21 07:00 | 2026-11-27 09:47 | `retry` |
| 5 | `note` | `variable-handling` | 4.5 | 4 | 3 | 2026-09-03 05:46 | 2026-11-25 10:13 | `update projects memory` |
| 6 | `skill` | `stable-handling` | 4.24 | 2 | 1 | 2026-09-23 05:50 | 2026-09-23 05:50 | `these long running tasks need a way to report back progress or at least what they are currently doing` |
| 7 | `note` | `variable-handling` | 3.18 | 2 | 2 | 2026-11-27 09:27 | 2026-11-27 09:27 | `run npm audit fix on api` |
| 8 | `note` | `variable-handling` | 2.63 | 4 | 2 | 2026-08-16 08:09 | 2026-08-16 13:59 | `what is the project about` |
| 9 | `note` | `variable-handling` | 2.12 | 2 | 2 | 2026-09-16 02:31 | 2026-09-21 08:04 | `start phase <num>` |
| 10 | `note` | `variable-handling` | 2.12 | 2 | 2 | 2026-11-18 17:28 | 2026-11-21 15:26 | `update the app in the connected phone` |
| 11 | `note` | `variable-handling` | 2.12 | 2 | 2 | 2026-10-27 12:05 | 2026-11-21 12:24 | `recall from projects memory` |
| 12 | `note` | `variable-handling` | 2.12 | 2 | 2 | 2026-09-17 10:32 | 2026-11-05 16:33 | `let's do it, afaportalsynclog` |
| 13 | `note` | `variable-handling` | 2.12 | 2 | 2 | 2026-09-17 13:03 | 2026-11-24 11:08 | `update projects memory and commit` |
| 14 | `note` | `variable-handling` | 1.95 | 3 | 3 | 2026-09-02 13:12 | 2026-11-13 19:47 | `commit` |
| 15 | `note` | `variable-handling` | 1.59 | 2 | 1 | 2026-11-04 06:41 | 2026-11-04 06:43 | `recall m-hesabu from projects-memory. i want to add the ability to change the transaction category by taping on the icon in the trasactions display. …` |
| 16 | `note` | `variable-handling` | 1.59 | 2 | 1 | 2026-10-06 13:51 | 2026-10-06 13:53 | `make commit && update projects-memory` |
| 17 | `note` | `variable-handling` | 1.59 | 2 | 1 | 2026-09-01 10:51 | 2026-09-01 10:54 | `yes, the sapsender and add it to hfcm management and update the app config. 'hfcmsurrenderv2'` |
| 18 | `note` | `variable-handling` | 1.5 | 4 | 1 | 2026-11-18 10:16 | 2026-11-18 10:35 | `<num>` |
| 19 | `note` | `variable-handling` | 1.3 | 3 | 1 | 2026-11-24 04:46 | 2026-11-24 05:28 | `publish` |
| 20 | `note` | `variable-handling` | 1.06 | 2 | 1 | 2026-11-24 11:03 | 2026-11-24 11:26 | `yes` |

Two structural facts explain most of this table. First, the repeated requests are short control messages: `done`, `retry`, `commit`, `yes`, `publish`, `<num>`, and a bare `<path>` are the user steering the agent between task descriptions, and they repeat because the agent is asked to keep going. Second, the person's real task descriptions are long and nearly unique: 1,127 of 1,154 shapes occur once, and the clusters that do repeat a real request are project-memory maintenance (`update projects-memory`, `update projects memory`, `recall from projects memory`, `update projects memory and commit`) and project onboarding (`what is the project about`). Every one of those is `variable-handling`: the handling starts from the memory graph, does a different investigation, and ends in `mcp__reference_memory__add_observations`. The miner is right that the handling shape is not stable, but the routine tail is stable and dominates the name sequence; a stability test that ignored the trailing boilerplate would probably call the memory-update family a skill.

## Do these look like capabilities worth capturing?

**Real, and worth a trial.** The project-memory family is a genuine repeated request: `update projects-memory` / `update projects memory` / `update projects memory and commit` / `recall from projects memory` together are 16 occurrences over 5-8 Sessions, always involving the memory graph, and a person could write one skill or script that says how to read the graph, decide what changed, and add observations. "What is the project about" is a real onboarding request (4 occurrences, 2 Sessions). "Run npm audit fix on api" is a real script-shaped request (2 occurrences, 2 Sessions), and it is exactly the artifact the ladder prefers — a fixed command sequence, not a skill. These four are the useful output of the run.

**Noise.** `done`, `retry`, `commit`, `yes`, `publish`, `start phase <num>`, `<num>`, `<path>`, and `let's do it, afaportalsynclog` are control chatter, continuation prompts, or fragments of a task name. They repeat for a reason that has nothing to do with a missing capability: the agent is being told to continue, retry, or commit. They belong at the bottom of the ranking, and the score keeps some of them near the top only because they are spread over three to five Sessions. The long one-off task descriptions that repeat inside a single Session are duplicates or steering, not capabilities; the 122-step row is a whole session's work counted twice.

**Is the demand side materially better than the tool side?** Better in kind and in cost, yes: 32 records instead of 1,779, each one a user need with its handling attached instead of a `Select-String` pipeline or a `get_goal > update_goal` pair; the scan is 32% faster and peaks 21% lower, and the reads are cheap. The top of the list is now readable as requests, and the harness's own machinery (polling, shell preambles, goal bookkeeping) no longer appears at all.

But it is not yet a materially better promotion signal on this corpus. The 3-occurrence / 2-Session gate passes 7 clusters and every one is a `note`; the only `skill` is a two-occurrence duplicate inside one Session; and the highest-scoring rows are still mostly control chatter, because the score rewards spread and the chatter is the only thing spread widely. The honest summary is that the demand side fixed the *input* — the miner now reports what the person asked for, and the memory/onboarding/audit requests are real — while the remaining limit is the detector, not the source: exact-token Jaccard does not merge paraphrases, and handling stability is judged over the whole name sequence, so a stable routine tail like the memory write cannot make a family stable. On a corpus where the person's real requests are almost all unique task descriptions, that limit is what keeps the gate passing only notes.
