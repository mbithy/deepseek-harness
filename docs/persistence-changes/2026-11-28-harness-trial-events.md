---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-28-harness-trial-events

English | [中文](2026-11-28-harness-trial-events.zh.md)

## Summary

Adds three log-only session events for a measured harness trial: `harness-trial/started` records the trial identity, the executed revision, the suite and split side, and the selected task ids; `harness-trial/task` records one decided task with its verdict, both exit codes, duration, and summed token usage; `harness-trial/completed` records the trial's score, total usage, and duration. None of them carries a surface operation, alters message content, or changes how an existing event is read.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-28-harness-trial-events
baseline: false
changes:
  - root: "event:harness-trial/completed"
    previous: null
    after: "021ae8b8fb63e4fab08ca51f48772fc8dcee91ec2338542a48f16f693332bb33"
    decision: same-version
  - root: "event:harness-trial/started"
    previous: null
    after: "f741e7dbe6794ef7d40f8dafbc43961972167c04021f9b059f0061eca67ddb60"
    decision: same-version
  - root: "event:harness-trial/task"
    previous: null
    after: "7c99c0a4f2f3baab39a4ef9112137f8c9c24a6a5a30e7f61840e2b005b71634b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Same session format version. Every member is a new discriminator, so a reader that predates these events refuses reconstruction instead of misinterpreting them, which is the documented safe behavior for an unknown non-ignorable discriminator. No existing payload, field, or projection changes, and no downgrade or fallback path is implied.

<a id="verification"></a>
## Verification

`pnpm vitest run packages/experimental/harness-trial/tests` appends the three events from the service and asserts the append order, that every record is log-only, and that the stored trial round-trips. `pnpm run gen-persistence-catalog` regenerates the catalog from the declared payloads, and `pnpm run test` covers the session-format corpus.

<a id="dev-note"></a>
## Dev Note

None.
