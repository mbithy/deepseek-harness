---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-idle-maintenance-notice

English | [中文](2026-12-02-idle-maintenance-notice.zh.md)

## Summary

Adds the `idle-maintenance` message source kind. The idle maintenance pass injects one bounded change notice into its owning agent's next step; the injection is an ordinary user message whose source names this producer, so the durable `user/message` record (and every payload that embeds messages, such as `session/title-llm-request`) gains one qualified source alternative. No event payload, required field, or policy changes.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-idle-maintenance-notice
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-19-cua-input-notices"
    after: "81691c39145b3d22817c2c1efda76cc473b4d940fdd0efcbb946f241726ec27f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-19-cua-input-notices"
    after: "2eef889f83d7ad4b79684edc69811bdf4536f8ab1d5f69fbd414d8aa533e8410"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-19-cua-input-notices"
    after: "7f7c5852ab3399df076b17c1644d7dcf21130583c8984205130c27a241f5a7ec"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-19-cua-input-notices"
    after: "f7c38d327a7bff3224d7a9beadffd68550ef0da0bc0ce9fbe78e1cb22ddc7b26"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Same session format version. `MessageSourceMap` is merge-extensible by contract: every existing reader falls through an unknown `source.kind`, renders the message as ordinary user-role content, and authenticates nothing from the source. The added member is a qualified attribution kind on a user source slot, and its before/after schemas carry the same supported policy, so no existing record changes meaning and no reader can accept it by mistake where it previously refused.

<a id="verification"></a>
## Verification

`pnpm vitest run packages/experimental/idle-maintenance/tests` injects the notice through a real agent loop, asserts the source kind and `notice` form at the owning agent's next step, and boots the plugin through a Loader composition. `pnpm run gen-persistence-catalog` regenerates the catalog and this record's after schemas, and `pnpm run test` covers the session-format corpus.

<a id="dev-note"></a>
## Dev Note

None.
