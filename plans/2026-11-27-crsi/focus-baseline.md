# Context focus baseline

Baseline generated 2026-11-27 from 60 persisted Sessions under `%USERPROFILE%\.dsh\sessions` (the 60 most recently created top-level Sessions; 0 refused), with subagent children excluded. Counts, byte totals, and provider-reported token usage are exact; component token shares and `compaction.shadowedTokenCount` are heuristic estimates and marked approximate in the report.

# Context focus profile

Read-only measurement of persisted Sessions. No session event is appended by this analysis.

Scope: 60 stored Session(s) matched; 60 analyzed, 0 refused. Subagent Sessions excluded; the most recent 500 Sessions selected.

## Requests and context

| Metric | Value |
|---|---|
| Sessions | 60 (exact) |
| Requests | 19195 (exact) |
| Mean requests per session | 319.92 (exact) |
| Mean context bytes per session | 359115.67 B (exact) |

## Final-request component shares

Byte shares are exact and sum to 100%. Token shares price the same five components with the fixed-density estimator and are approximate; advertised tool schemas are reported separately and are not part of this partition.

| Component | Bytes | Byte share | Tokens | Token share |
|---|---|---|---|---|
| System prompt | 539984 B (exact) | 1.98% (exact) | 134880 (approximate) | 0.93% (approximate) |
| Runtime context | 55388 B (exact) | 0.20% (exact) | 14540 (approximate) | 0.10% (approximate) |
| Tool results | 22489326 B (exact) | 82.58% (exact) | 5711031 (approximate) | 39.27% (approximate) |
| Skill catalog | 296936 B (exact) | 1.09% (exact) | 74787 (approximate) | 0.51% (approximate) |
| Conversation | 3853378 B (exact) | 14.15% (exact) | 8606378 (approximate) | 59.18% (approximate) |
| Total | 27235012 B (exact) | 100.00% (exact) | 14541616 (approximate) | 100.00% (approximate) |

## Superseded runtime context

| Metric | Value |
|---|---|
| Superseded snapshot nodes | 29 (exact) |
| Superseded node bytes | 18362 B (exact) |

## Tool surface

| Metric | Value |
|---|---|
| Advertised tools (sum) | 2262 (exact) |
| Advertised tools (mean per session) | 37.70 (exact) |
| Deferred schemas | 0 (exact) |
| Schema bytes | 1846790 B (exact) |
| Advertised but never called | 1429 (exact) |

## Skill catalog

| Metric | Value |
|---|---|
| Catalog entries (sum) | 481 (exact) |
| Catalog entries (mean per session) | 8.02 (exact) |
| Description bytes | 141129 B (exact) |

## Tool results

Recorded text only: a spilled result keeps its preview and notice, so its omitted bytes are not recoverable from the log.

| Metric | Value |
|---|---|
| Results | 24728 (exact) |
| Result bytes | 45548472 B (exact) |
| Spilled results | 191 (exact) |

### Largest results

| Rank | Tool | Bytes |
|---|---|---|
| 1 | web_fetch | 89346 B (exact) |
| 2 | read | 60699 B (exact) |
| 3 | read | 58381 B (exact) |
| 4 | pwsh | 57156 B (exact) |
| 5 | read | 56967 B (exact) |

## Tool result cost by tool

Byte figures are exact: result bytes, mean bytes per result, and share are derived from recorded `tool/result` text; calls, results, and errors are exact counts. Share is of the corpus result-byte total above; `tool/ptc-dispatch` results are not attributed to a tool and account for the remainder.

| Tool | Calls | Result bytes | Mean bytes per result | Errors | Share of result bytes |
|---|---|---|---|---|---|
| read | 3837 (exact) | 15423250 B (exact) | 3832.82 B (exact) | 24 (exact) | 33.86% (exact) |
| pwsh | 8632 (exact) | 14542028 B (exact) | 1652.13 B (exact) | 16 (exact) | 31.93% (exact) |
| grep | 1171 (exact) | 3666451 B (exact) | 3030.12 B (exact) | 19 (exact) | 8.05% (exact) |
| mcp__reference_memory__read_graph | 34 (exact) | 1772831 B (exact) | 36933.98 B (exact) | 0 (exact) | 3.89% (exact) |
| mcp__reference_memory__search_nodes | 59 (exact) | 1741182 B (exact) | 23529.49 B (exact) | 0 (exact) | 3.82% (exact) |
| web_fetch | 156 (exact) | 1544652 B (exact) | 9033.05 B (exact) | 16 (exact) | 3.39% (exact) |
| mcp__reference_memory__add_observations | 452 (exact) | 1221355 B (exact) | 2660.90 B (exact) | 20 (exact) | 2.68% (exact) |
| job_output | 388 (exact) | 1047739 B (exact) | 2612.82 B (exact) | 3 (exact) | 2.30% (exact) |
| mcp__reference_memory__open_nodes | 30 (exact) | 903382 B (exact) | 21509.10 B (exact) | 0 (exact) | 1.98% (exact) |
| edit | 6023 (exact) | 620247 B (exact) | 102.98 B (exact) | 418 (exact) | 1.36% (exact) |
| skill | 68 (exact) | 567227 B (exact) | 7180.09 B (exact) | 0 (exact) | 1.25% (exact) |
| run_code | 109 (exact) | 323220 B (exact) | 2965.32 B (exact) | 7 (exact) | 0.71% (exact) |
| web_search | 61 (exact) | 246623 B (exact) | 3977.79 B (exact) | 1 (exact) | 0.54% (exact) |
| cordis_inspect_query | 24 (exact) | 240760 B (exact) | 10031.67 B (exact) | 0 (exact) | 0.53% (exact) |
| team_task_list | 23 (exact) | 194805 B (exact) | 6957.32 B (exact) | 0 (exact) | 0.43% (exact) |

## Waste

| Metric | Value |
|---|---|
| Repeated identical calls (beyond first) | 763 (exact) |
| Repeated call groups | 488 (exact) |
| Repeated reads (beyond first) | 2054 (exact) |
| Steps with no tool call | 1071 (exact) |

## Tokens

Provider-reported usage summed over every recorded sample. Counts are disjoint: uncached input, output, cache reads, and cache writes.

| Metric | Value |
|---|---|
| Input tokens | 37841621 (exact) |
| Output tokens | 17346000 (exact) |
| Cache-read tokens | 6493740800 (exact) |
| Cache-write tokens | 0 (exact) |
| Total tokens | 6548928421 (exact) |
| Cache-read share | 99.42% (exact) |

## Compaction

| Metric | Value |
|---|---|
| Compaction events | 514 (exact) |
| Summarizing compactions | 22 (exact) |
| Prunes | 492 (exact) |
| Shadowed tokens | 13869880 (approximate) |

## By delegation depth

| Depth | Sessions | Requests | Mean context bytes | Mean advertised tools | Cache-read share |
|---|---|---|---|---|---|
| 0 (exact) | 60 (exact) | 19195 (exact) | 359115.67 B (exact) | 37.70 (exact) | 99.42% (exact) |

## Sessions

| Session | Created (UTC) | Depth | Requests | Context bytes | Advertised tools | Never called | Cache-read share | Superseded bytes |
|---|---|---|---|---|---|---|---|---|
| session-c356602f-7082-49f1-b4a2-4c7d331ecd1c | 2026-08-16T08:09:02.345Z | 0 (exact) | 9 (exact) | 37981.56 B (exact) | 1 (exact) | 0 (exact) | 0.00% (exact) | 0 B (exact) |
| session-099386bf-f69f-48d5-96db-c48c12e95ce0 | 2026-08-16T13:28:56.975Z | 0 (exact) | 2 (exact) | 6824.50 B (exact) | 25 (exact) | 24 (exact) | 0.00% (exact) | 0 B (exact) |
| session-8e590c05-6008-4131-9298-881abce5ee66 | 2026-08-16T13:43:26.006Z | 0 (exact) | 1 (exact) | 6676.00 B (exact) | 25 (exact) | 25 (exact) | 0.00% (exact) | 0 B (exact) |
| session-1d372029-ba0c-44fe-8984-de1fe55966c0 | 2026-08-16T13:52:49.957Z | 0 (exact) | 2 (exact) | 37504.50 B (exact) | 1 (exact) | 1 (exact) | 0.00% (exact) | 0 B (exact) |
| session-dd421020-92a2-4d68-967a-fb95bf5b9281 | 2026-08-28T03:19:31.442Z | 0 (exact) | 1590 (exact) | 669409.83 B (exact) | 38 (exact) | 18 (exact) | 99.38% (exact) | 392 B (exact) |
| session-5e803fd2-61c3-4401-bd9b-7fb370cd5c3a | 2026-08-28T03:19:32.741Z | 0 (exact) | 99 (exact) | 253557.51 B (exact) | 26 (exact) | 19 (exact) | 98.90% (exact) | 463 B (exact) |
| session-b382f905-8d6e-4f0d-b06c-9baa5d101199 | 2026-08-28T06:44:54.309Z | 0 (exact) | 21 (exact) | 86239.52 B (exact) | 26 (exact) | 22 (exact) | 94.59% (exact) | 0 B (exact) |
| session-df054925-a9d2-41ab-b02f-0a9ca48dc40a | 2026-08-28T06:52:26.613Z | 0 (exact) | 101 (exact) | 185153.00 B (exact) | 26 (exact) | 19 (exact) | 98.92% (exact) | 0 B (exact) |
| session-adb7342d-2298-4a25-b87d-3c151d83b83a | 2026-09-01T10:48:55.465Z | 0 (exact) | 190 (exact) | 341930.38 B (exact) | 35 (exact) | 16 (exact) | 97.83% (exact) | 463 B (exact) |
| session-ed5e1fc4-cafa-4df7-af95-0996ef25d65d | 2026-09-02T11:57:16.659Z | 0 (exact) | 123 (exact) | 733422.46 B (exact) | 41 (exact) | 26 (exact) | 96.76% (exact) | 0 B (exact) |
| session-302b04e2-8b2a-49de-a4f8-dd129255d8ac | 2026-09-02T12:43:04.639Z | 0 (exact) | 15 (exact) | 145670.13 B (exact) | 42 (exact) | 33 (exact) | 85.51% (exact) | 0 B (exact) |
| session-f5747395-a240-4069-be19-7d68e66322ce | 2026-09-03T06:06:04.642Z | 0 (exact) | 685 (exact) | 755588.71 B (exact) | 35 (exact) | 16 (exact) | 99.61% (exact) | 0 B (exact) |
| session-5f117431-097d-44a1-ad00-672a74fe47cc | 2026-09-14T06:07:49.155Z | 0 (exact) | 113 (exact) | 261669.81 B (exact) | 1 (exact) | 0 (exact) | 97.45% (exact) | 0 B (exact) |
| session-ef04e83a-a410-4a8d-bafe-95e6796e94eb | 2026-09-15T02:30:36.741Z | 0 (exact) | 779 (exact) | 409512.91 B (exact) | 44 (exact) | 21 (exact) | 99.73% (exact) | 392 B (exact) |
| session-1e6ea212-2f44-431d-880c-480e6095869c | 2026-09-17T01:15:34.993Z | 0 (exact) | 832 (exact) | 553424.79 B (exact) | 49 (exact) | 31 (exact) | 99.24% (exact) | 592 B (exact) |
| session-c18a2e5a-b11c-47ae-9987-016360f68235 | 2026-09-20T06:51:13.906Z | 0 (exact) | 241 (exact) | 324450.22 B (exact) | 35 (exact) | 12 (exact) | 99.46% (exact) | 460 B (exact) |
| session-f3da5a88-e1ea-4ec2-95f3-fc2133a68605 | 2026-09-20T11:14:45.245Z | 0 (exact) | 1370 (exact) | 523412.83 B (exact) | 35 (exact) | 14 (exact) | 99.89% (exact) | 0 B (exact) |
| session-6e7d5e5f-1247-4b3c-85ae-0a416e2f5abe | 2026-09-21T06:38:13.467Z | 0 (exact) | 544 (exact) | 613799.86 B (exact) | 38 (exact) | 17 (exact) | 99.09% (exact) | 0 B (exact) |
| session-1a3bddb5-76bd-4c5b-b053-f14dba427bab | 2026-09-22T09:07:05.755Z | 0 (exact) | 219 (exact) | 245098.61 B (exact) | 41 (exact) | 23 (exact) | 98.91% (exact) | 0 B (exact) |
| session-775df1dd-ddbb-46f4-b4f3-3419440e14bd | 2026-09-23T08:30:17.670Z | 0 (exact) | 1050 (exact) | 553037.13 B (exact) | 38 (exact) | 12 (exact) | 99.45% (exact) | 465 B (exact) |
| session-e373c73e-8f39-41f5-9c8e-e35f599a2339 | 2026-09-24T12:43:15.424Z | 0 (exact) | 44 (exact) | 85358.41 B (exact) | 35 (exact) | 24 (exact) | 96.80% (exact) | 0 B (exact) |
| session-ee91795f-17a3-4a4b-bca6-eb033c8b6260 | 2026-09-24T14:13:41.909Z | 0 (exact) | 0 (exact) | 0.00 B (exact) | 0 (exact) | 0 (exact) | 0.00% (exact) | 0 B (exact) |
| session-e1d46276-6afc-4c2a-a293-f882509765a8 | 2026-09-29T12:24:45.571Z | 0 (exact) | 856 (exact) | 557972.75 B (exact) | 49 (exact) | 27 (exact) | 99.08% (exact) | 0 B (exact) |
| session-3ac40c0c-ddbd-40c5-b5a5-8e3a42f5c59e | 2026-10-06T14:06:12.474Z | 0 (exact) | 280 (exact) | 388041.26 B (exact) | 38 (exact) | 24 (exact) | 99.71% (exact) | 855 B (exact) |
| session-74134f26-860a-4c18-9234-33a5daf48d4d | 2026-10-12T10:06:31.134Z | 0 (exact) | 12 (exact) | 26006.58 B (exact) | 38 (exact) | 34 (exact) | 91.10% (exact) | 0 B (exact) |
| session-f7ba5cc1-a285-4c0c-ad59-46144f88fbe1 | 2026-10-13T04:50:04.552Z | 0 (exact) | 353 (exact) | 638967.65 B (exact) | 44 (exact) | 27 (exact) | 99.24% (exact) | 1452 B (exact) |
| session-f4164eb1-254b-4b18-a635-b3f5b45b76f7 | 2026-10-13T07:25:14.246Z | 0 (exact) | 503 (exact) | 689144.44 B (exact) | 38 (exact) | 18 (exact) | 99.41% (exact) | 0 B (exact) |
| session-d5b9c71b-3d0c-43ab-ad36-f4f8c664e3e8 | 2026-10-14T11:30:05.052Z | 0 (exact) | 272 (exact) | 669749.88 B (exact) | 38 (exact) | 20 (exact) | 99.71% (exact) | 0 B (exact) |
| session-cfcf6e38-b2df-47e5-ad83-831711bb6c09 | 2026-10-14T13:56:30.849Z | 0 (exact) | 35 (exact) | 206624.91 B (exact) | 38 (exact) | 25 (exact) | 97.84% (exact) | 0 B (exact) |
| session-560ab649-b970-43b1-ac37-9d8ee7dc362b | 2026-10-21T06:20:43.475Z | 0 (exact) | 61 (exact) | 173514.21 B (exact) | 38 (exact) | 27 (exact) | 98.27% (exact) | 0 B (exact) |
| session-3595ccee-7a45-4463-bfdc-4dd155693b25 | 2026-10-21T06:46:21.224Z | 0 (exact) | 155 (exact) | 374507.82 B (exact) | 49 (exact) | 42 (exact) | 98.55% (exact) | 392 B (exact) |
| session-d99d8a51-c989-416f-8e04-286cdb4231ea | 2026-10-23T05:25:12.713Z | 0 (exact) | 146 (exact) | 246883.86 B (exact) | 43 (exact) | 26 (exact) | 99.57% (exact) | 658 B (exact) |
| session-51170c27-55bb-4ae3-915b-2ce56110ae0e | 2026-10-27T07:33:52.246Z | 0 (exact) | 18 (exact) | 182395.17 B (exact) | 43 (exact) | 32 (exact) | 94.66% (exact) | 0 B (exact) |
| session-e2b91e56-1ff4-49e7-8f96-417778e07a9c | 2026-10-27T12:03:15.503Z | 0 (exact) | 305 (exact) | 812517.37 B (exact) | 49 (exact) | 35 (exact) | 98.92% (exact) | 1265 B (exact) |
| session-dad132a1-bf90-47fd-b020-e2e5875278de | 2026-10-28T08:52:10.352Z | 0 (exact) | 82 (exact) | 417910.60 B (exact) | 49 (exact) | 40 (exact) | 96.99% (exact) | 1313 B (exact) |
| session-6cf1dc2c-7448-4660-b57f-598c802867f2 | 2026-11-03T04:11:33.541Z | 0 (exact) | 423 (exact) | 359406.55 B (exact) | 43 (exact) | 25 (exact) | 99.83% (exact) | 680 B (exact) |
| session-1173fc5d-2c6e-4777-a276-5ca6d735649b | 2026-11-04T06:38:31.462Z | 0 (exact) | 99 (exact) | 336366.46 B (exact) | 50 (exact) | 33 (exact) | 99.02% (exact) | 859 B (exact) |
| session-7d26c3b1-5d0e-4679-bf9d-5d5f7f79e275 | 2026-11-04T07:34:23.261Z | 0 (exact) | 603 (exact) | 598645.44 B (exact) | 50 (exact) | 26 (exact) | 99.37% (exact) | 788 B (exact) |
| session-fb21683c-5248-47b3-9180-7a311c781621 | 2026-11-05T06:32:37.723Z | 0 (exact) | 993 (exact) | 481053.35 B (exact) | 50 (exact) | 30 (exact) | 99.47% (exact) | 0 B (exact) |
| session-0a54c824-0e58-4ef6-ad69-db8eec470498 | 2026-11-05T09:35:08.401Z | 0 (exact) | 0 (exact) | 0.00 B (exact) | 0 (exact) | 0 (exact) | 0.00% (exact) | 0 B (exact) |
| session-cdab0a93-43a7-440e-aabd-95642490795a | 2026-11-05T09:48:36.891Z | 0 (exact) | 229 (exact) | 624300.20 B (exact) | 50 (exact) | 22 (exact) | 99.56% (exact) | 867 B (exact) |
| session-792e28e7-d595-4a00-a501-0785ce34ae74 | 2026-11-06T16:51:42.043Z | 0 (exact) | 41 (exact) | 110492.66 B (exact) | 44 (exact) | 34 (exact) | 89.89% (exact) | 794 B (exact) |
| session-20d2387b-b1af-4aa6-b052-81366aab9346 | 2026-11-09T12:31:10.064Z | 0 (exact) | 1100 (exact) | 542593.41 B (exact) | 50 (exact) | 27 (exact) | 99.41% (exact) | 0 B (exact) |
| session-68cb6f13-7958-40fb-b46a-6924cdb8970a | 2026-11-10T06:24:55.229Z | 0 (exact) | 65 (exact) | 67615.83 B (exact) | 50 (exact) | 41 (exact) | 99.59% (exact) | 0 B (exact) |
| session-9c9206f4-ac39-4cce-8554-2698a786f2cf | 2026-11-11T06:18:17.865Z | 0 (exact) | 111 (exact) | 278130.18 B (exact) | 50 (exact) | 33 (exact) | 99.20% (exact) | 859 B (exact) |
| session-0628530e-e6f2-49e6-9499-dfea7b49d1d4 | 2026-11-11T06:22:30.055Z | 0 (exact) | 65 (exact) | 268211.08 B (exact) | 50 (exact) | 36 (exact) | 98.62% (exact) | 875 B (exact) |
| session-ba508c13-b64d-4cfd-8515-00dd67fa0897 | 2026-11-13T08:55:14.021Z | 0 (exact) | 193 (exact) | 353041.03 B (exact) | 50 (exact) | 26 (exact) | 99.56% (exact) | 849 B (exact) |
| session-78d53c1d-ee3a-480a-951c-84d7425c145d | 2026-11-18T08:02:40.680Z | 0 (exact) | 971 (exact) | 539738.52 B (exact) | 50 (exact) | 24 (exact) | 99.46% (exact) | 0 B (exact) |
| session-ae5d701a-198b-4b90-822c-919059faa349 | 2026-11-19T05:02:59.561Z | 0 (exact) | 314 (exact) | 536511.60 B (exact) | 44 (exact) | 28 (exact) | 99.71% (exact) | 0 B (exact) |
| session-c056f9b3-e8d0-48a7-b2b0-68a8c9e75b40 | 2026-11-19T07:12:58.322Z | 0 (exact) | 142 (exact) | 397066.52 B (exact) | 44 (exact) | 35 (exact) | 99.44% (exact) | 905 B (exact) |
| session-e714c717-76ad-4d41-b395-f5c02ebca7a0 | 2026-11-21T12:21:57.787Z | 0 (exact) | 193 (exact) | 243972.76 B (exact) | 44 (exact) | 31 (exact) | 99.64% (exact) | 0 B (exact) |
| session-470bda5e-3fcd-4ca3-86cd-f037c72529f3 | 2026-11-21T14:19:53.152Z | 0 (exact) | 558 (exact) | 634902.25 B (exact) | 44 (exact) | 25 (exact) | 99.36% (exact) | 0 B (exact) |
| session-7cdf0148-b92c-4ec9-8452-0bb8ea66211b | 2026-11-23T07:15:44.801Z | 0 (exact) | 147 (exact) | 56477.44 B (exact) | 44 (exact) | 36 (exact) | 99.54% (exact) | 819 B (exact) |
| session-eb9d7895-b1cb-491b-980d-dcc2704b5c03 | 2026-11-24T04:02:32.934Z | 0 (exact) | 0 (exact) | 0.00 B (exact) | 0 (exact) | 0 (exact) | 0.00% (exact) | 0 B (exact) |
| session-7521b9a7-dfb5-49cf-ab81-fd74949e95ec | 2026-11-24T06:56:36.098Z | 0 (exact) | 486 (exact) | 648705.62 B (exact) | 44 (exact) | 29 (exact) | 99.81% (exact) | 905 B (exact) |
| session-4fac58b5-8d0f-4585-904d-d00ebaa142b1 | 2026-11-24T07:12:31.890Z | 0 (exact) | 105 (exact) | 317489.78 B (exact) | 44 (exact) | 31 (exact) | 99.00% (exact) | 0 B (exact) |
| session-d8d1aade-1325-4470-bf7a-31a4ff8933fc | 2026-11-24T07:24:32.327Z | 0 (exact) | 98 (exact) | 171532.95 B (exact) | 44 (exact) | 31 (exact) | 98.94% (exact) | 0 B (exact) |
| session-6e8d2742-6ca4-432c-8047-00a91421276d | 2026-11-24T08:59:25.945Z | 0 (exact) | 462 (exact) | 587497.84 B (exact) | 44 (exact) | 27 (exact) | 99.78% (exact) | 0 B (exact) |
| session-ca62b1ff-e9a9-4b28-9924-431b2700006f | 2026-11-26T16:33:39.168Z | 0 (exact) | 515 (exact) | 691159.05 B (exact) | 44 (exact) | 27 (exact) | 99.44% (exact) | 0 B (exact) |
| session-8a722844-5c27-4e77-b301-5393d31a1084 | 2026-11-27T17:19:04.614Z | 0 (exact) | 174 (exact) | 488070.24 B (exact) | 44 (exact) | 22 (exact) | 99.52% (exact) | 0 B (exact) |

## Refused sessions

| Session | Reason |
|---|---|
