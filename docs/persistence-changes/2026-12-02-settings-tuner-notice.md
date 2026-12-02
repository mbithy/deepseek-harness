---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-settings-tuner-notice

English | [中文](2026-12-02-settings-tuner-notice.zh.md)

## Summary

Adds the `settings-tuner` message source kind. A tuning run that selects a different value for one Config field injects one bounded notice into the calling agent's next step; the injection is an ordinary user message whose source names this producer, so the durable `user/message` record (and every payload that embeds messages, such as `session/title-llm-request`) gains one qualified source alternative. No event payload, required field, or policy changes.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-settings-tuner-notice
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-02-idle-maintenance-notice"
    after: "6d52aeb89db72a4ac54314c46b05c6732c79f3092e4e9285bf1b0653489db936"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-02-idle-maintenance-notice"
    after: "f075f58ad599f05e86659c410b230b496410beb31703cadc24a52e3109567328"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-02-idle-maintenance-notice"
    after: "97b98aa94c796cf2845799f27b8baa04123443416ae64ac3d8282358ff923d8b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-02-idle-maintenance-notice"
    after: "193f15bf862a460eb95d754d06b89b000f22ab6dbd5154ceabb29149430ed9d8"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Same session format version. `MessageSourceMap` is merge-extensible by contract: every existing reader falls through an unknown `source.kind`, renders the message as ordinary user-role content, and authenticates nothing from the source. The added member is a qualified attribution kind on a user source slot, and its before and after schemas carry the same supported policy, so no existing record changes meaning and no reader can accept it by mistake where it previously refused.

<a id="verification"></a>
## Verification

`pnpm vitest run packages/experimental/settings-tuner/tests` asserts the source kind and `notice` form on the owning agent's next step, that an unchanged winner delivers no message, and that the tool and service resolve through a Loader composition. `pnpm run gen-persistence-catalog` regenerates the catalog and this record's after schemas, and `pnpm run test` covers the session-format corpus.

<a id="dev-note"></a>
## Dev Note

None.
