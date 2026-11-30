# Focus baseline: what the numbers say

Measured 2026-11-27 by `@deepseek-ai/dsh-context-report` over 60 top-level Sessions (19,180 requests) from `%USERPROFILE%\.dsh\sessions`. Full report: [focus-baseline.md](focus-baseline.md). Byte shares are exact; component token shares are heuristic.

## The headline

**Tool results are 82.61% of context bytes.** Not the system prompt (1.98%), not runtime context (0.20%), not the skill catalog (1.09%). The attention problem in our everyday work is what tools hand back, by a wide margin.

That single number redirects most of what this programme was about. The paper optimises a harness's *instructions*; the expensive surface here is its *output*.

## What the numbers support

| Finding | Number | Consequence |
|---|---|---|
| Tool results dominate | 82.61% of bytes, 45.5 MB over 24,714 results | Tool-result shaping is the highest-leverage change available |
| Tool surface is wide | 37.70 schemas advertised per session, 1,430 advertised-but-never-called names | Selection load is real; narrowing per preset is a direct win |
| Deferred schemas unused | 0 of 2,262 | DSH already supports `deferLoading` and no composition uses it. Free lever. |
| Cache absorbs the cost | 99.42% cache-read share (6.49B of 6.54B prompt tokens) | See the caution below |
| Repetition is frequent | 762 repeated identical calls, 2,054 repeated reads beyond the first | Memoisation candidates, and the strongest case for an induced *tool* |
| Sessions are long | 319.67 requests per session, 358,818 B mean context | Window pressure is chronic, not occasional |
| Compaction is routine | 514 events (22 summaries, 492 prunes), 13.87M shadowed tokens | Pruning is already the response to tool-result bulk |

## The three corrections this forces

**1. Skill catalog cost was overstated.** Consolidating skills to save catalog bytes has a ceiling of about 1% of context. The earlier rationale ("five skills cost five descriptions on every request") was directionally right and economically small. Consolidation still earns its place for *selection quality* — fewer, sharper triggers — but not as a context play, and it should not be prioritised as one.

**2. Skill bodies are not in the catalog; they are in tool results.** Loading a bulky skill returns its body as a `skill` tool result, which lands in the 82.61% bucket. So the delegation idea (§6e of [skill-induction.md](skill-induction.md)) is not a marginal optimisation: it moves the single largest cost out of the parent, and it does so on the surface the data says matters.

**3. The economic argument for focus is weak here; the cognitive one stands.** With 99.42% of prompt tokens served from cache, large context is cheap in money. Shrinking it does not save much spend. What it buys is attention and window headroom, which is exactly the thesis, but it must be argued on model performance and not on cost. Any future claim that a focus change "pays for itself" needs a token-price argument that these numbers do not currently support.

## Which tools own the bytes

45,548,472 B over 24,728 results. Three I/O tools are 73.84% of it.

| Tool | Share | Calls | Mean bytes/result |
|---|---|---|---|
| `read` | 33.86% | 3,837 | 3,832 |
| `pwsh` | 31.93% | 8,632 | 1,652 |
| `grep` | 8.05% | 1,171 | 3,030 |
| `reference_memory` (4 tools) | 12.41% | 575 | 980 to 36,934 |
| `skill` | 1.25% | 68 | 7,180 |
| everything else | remainder | — | — |

Two findings matter more than the ranking.

**`mcp__reference_memory__read_graph` costs 36,934 B per call** — 34 calls, 1.77 MB. It is the most expensive single operation in the corpus by an order of magnitude, and it is avoidable: `search_nodes` and `open_nodes` exist and are cheaper. During this very session a single `read_graph` returned 1,382,204 bytes that had to be spilled to a file. The lesson is behavioural before it is technical: read the graph by search, never whole.

**Call frequency says nothing about byte cost.** `edit` is the second most-called tool (6,023) at 103 B per result; `read` is third by calls but first by bytes. `read_image` looks busy at 387 calls yet contributes 60,519 B, because the fold counts text blocks only and the image payload is invisible to it. Prioritising by call count would have pointed at the wrong tools.

## Revised priority order

1. **`read`, `pwsh`, and `grep` result shaping.** 73.84% of result bytes. Line ranges instead of whole files, output caps, and bounded grep results.
2. **`reference_memory` access discipline and caps.** 12.41% of bytes from 575 calls, driven by whole-graph reads. Ban `read_graph` in favour of search, and bound the returned node count.
3. **Repeated reads.** 2,054 beyond the first, and `read` is the top consumer, so the pair compounds. Needs content-aware measurement before it is called waste.
4. **Tool-surface narrowing and `deferLoading`.** 1,430 advertised-but-never-called names, 0 deferred schemas. Selection load rather than bytes.
5. **Skill consolidation and delegation.** See below: now a low context priority.

## The second correction: delegation's context case is weak

Skill loading is 1.25% of result bytes — 68 calls, 567 KB across 60 sessions. An earlier draft of this analysis said delegation "targets the dominant bucket" because skill bodies are tool results. They are tool results, but they are a small share of them. Delegating every skill would recover at most about one percent of context.

Delegation may still be worth building, for latency, for window headroom on a long turn, and for keeping a bulky body out of an otherwise tight session. It should not be justified as a context saving, because the data says it is not one.

This is the second time the measurements have shrunk a plausible idea: catalog consolidation fell from a context play to a 1% ceiling, and now delegation falls the same way. Both ideas may still be right for reasons that are not context economics. Neither may be argued on bytes.

## The controlled A/B, and what it settles

Run on 2026-11-28 with the model held byte-identical by replay, so every difference is attributable to the harness ([focus-ab-result.md](focus-ab-result.md)). Two shipped Config fields: `tool-fs.readMaxBytes` 51200 to 8192, and `spill-policy.maxInlineTokens` 12500 to 2000.

| Metric | Shipped | Tightened | Delta |
|---|---|---|---|
| Tool-result bytes | 528,230 B | 86,010 B | **−83.72%** |
| Context bytes per request | 39,948.67 B | 10,467.33 B | **−73.80%** |
| Verifier runs passing | 20/20 | 20/20 | no regression |
| Provider usage | 3,300 tokens | 3,300 tokens | identical, proving the policy was fixed |

So the hypothesis is answered for focus: **two ordinary configuration values remove roughly three quarters of the context per request, with the tool-result share falling from 91.68% to 64.22%, and nothing failing.** No code change, no new package.

**What it does not settle.** Both tasks were built so the fact the verifier needed sat inside the retained head or tail. A fact in the omitted middle would be lost; whether a real model recovers it via `offset=` or the spill file is untested. The replay also fixes the model, so the score is not evidence about model performance. And with a 99.42% cache-read share, none of this is a cost saving.

**Practical recommendation, deliberately more conservative than the test.** `maxInlineTokens` at 2000 is a reasonable default to try. `readMaxBytes` at 8192 is aggressive — an 8 KB read will truncate ordinary source files — so try 24576 first and keep the spill file visible, because the A/B proves the bytes fall but not that a model still finishes the task when the answer is mid-file.



- Whether any of it improves *outcomes*. Every number here is a property of context, not of correctness. The trial harness exists to answer that, and it needs `rolloutsPerTask` first.
- Whether the 82.61% is well spent. A tool result can be large and necessary. What the number establishes is where to look, not that the look will find waste.
- Anything about sessions other than the 60 most recent top-level ones. Subagent children were excluded by design; their spend is invisible here.

## Second measurement: the live profile after integration

Taken 2026-11-30 through the `context_report` tool inside the running harness, over the ten most recent Sessions (2,839 requests, none refused). This is the first measurement where the instrument reads the same harness it ships in.

| Component | 60-session baseline | 10-session live |
|---|---|---|
| Tool results | 82.61% | **76.03%** |
| Conversation | 14.12% | 19.35% |
| Skill catalog | 1.09% | **3.23%** |
| System prompt | 1.98% | 1.19% |
| Runtime context | 0.20% | 0.20% |

Tool surface: **39.8** schemas advertised per session, **260** advertised-but-never-called, **0** deferred. Cache-read share **99.52%**. Waste: 41 repeated calls, 163 repeated reads, 187 steps with no tool call.

**This corrects the correction.** Earlier analysis said catalog consolidation has a ceiling of about 1% of context. The live profile puts the catalog at **3.23%**, with 216 entries and 62 KB of descriptions, so in recent work the catalog is roughly three times that ceiling. The direction of the original finding stands, since tool results still dominate by an order of magnitude, but the magnitude was understated and consolidation is more defensible than the baseline alone suggested.

**Truncation is routine, not rare.** The largest live results were three `reference_memory` calls at about 50 KB each and two `web_fetch` at about 51 KB, all pinned near the spill threshold. A cap hit this often is a working limit rather than a safety net, which is an argument for tuning it deliberately instead of leaving the shipped default.

## Limits, unchanged

Every number here describes context, not correctness. The A/B's tasks were built so the needed fact sat in the retained head or tail, so a mid-file fact is only shown recoverable through the offset footer, not through a real model choosing to use it. Replay fixes the model, so no score in this document is evidence about model performance. With a 99.52% cache-read share, none of it is a cost saving.
