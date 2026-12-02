---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-settings-tuner-notice

[English](2026-12-02-settings-tuner-notice.md) | 中文

## 概述

新增 `settings-tuner` 消息来源种类。为单个 Config 字段选出不同值的调优运行会向发起调用的 agent 的下一步注入一条有界通知；该注入是一条普通的 user 消息，其来源指明这个产生者，因此持久化的 `user/message` 记录（以及每个嵌入消息的载荷，例如 `session/title-llm-request`）多出一种带限定的来源备选。没有任何事件载荷、必填字段或策略发生变化。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

会话格式版本不变。`MessageSourceMap` 按约定是可合并扩展的：每个既有读取方都会穿过未知的 `source.kind`，把该消息渲染为普通 user 角色内容，并且不从来源认证任何东西。新增成员是 user 来源槽位上的带限定归属种类，其前后 schema 承载同一套受支持策略，因此没有既有记录改变含义，也没有读取方会在此前拒绝的位置误接受它。

<a id="verification"></a>
## 验证

`pnpm vitest run packages/experimental/settings-tuner/tests` 在所属 agent 的下一步上断言来源种类与 `notice` 形式，断言未变化的胜者不投递任何消息，并断言工具与服务能通过 Loader 组合解析。`pnpm run gen-persistence-catalog` 重新生成目录与本记录的前后 schema，`pnpm run test` 覆盖会话格式语料。

<a id="dev-note"></a>
## 开发备注

无。
