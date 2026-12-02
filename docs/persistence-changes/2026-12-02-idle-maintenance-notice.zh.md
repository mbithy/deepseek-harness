---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-idle-maintenance-notice

[English](2026-12-02-idle-maintenance-notice.md) | 中文

## 概述

新增 `idle-maintenance` 消息来源类别。空闲维护通道向属主 agent 的下一步注入一条有界变更通知；该注入是一条普通的 user 消息，其来源指明本生产者，因此持久的 `user/message` 记录（以及所有嵌入消息的载荷，例如 `session/title-llm-request`）新增一个经限定的来源备选项。不改变任何事件载荷、必填字段或策略。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

会话格式版本不变。按契约 `MessageSourceMap` 可合并扩展：所有既有读取器对未知的 `source.kind` 走默认分支，把该消息渲染为普通 user 角色内容，且不依据来源做任何认证。新增成员是 user 来源槽位上的经限定归属类别，其改动前后 schema 承载同一受支持策略，因此既有记录含义不变，读取器也不会在先前会拒绝处误接受它。

<a id="verification"></a>
## 验证

`pnpm vitest run packages/experimental/idle-maintenance/tests` 通过真实 agent 循环注入该通知，断言属主 agent 下一步上的来源类别与 `notice` 形式，并通过 Loader 组合启动该插件。`pnpm run gen-persistence-catalog` 重新生成目录与本记录的 after schema，`pnpm run test` 覆盖会话格式语料。

<a id="dev-note"></a>
## 开发备注

无。
