---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-28-harness-trial-events

[English](2026-11-28-harness-trial-events.md) | 中文

## 概述

新增三个仅日志的会话事件用于已测量的 harness trial：`harness-trial/started` 记录 trial 标识、执行的修订、套件与切分一侧以及选定的任务 id；`harness-trial/task` 记录一个判定完成的任务及其结论、两个退出码、耗时与汇总令牌用量；`harness-trial/completed` 记录 trial 的得分、总用量与耗时。它们都不携带 surface 操作、不改变消息内容，也不改变既有事件的读取方式。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

会话格式版本不变。每个成员都是新的判别标签，因此早于这些事件的读取器会拒绝重建而不是误解它们，这正是未知且不可忽略的判别标签所规定的安全行为。既有载荷、字段与投影均不改变，也不隐含降级或回退路径。

<a id="verification"></a>
## 验证

`pnpm vitest run packages/experimental/harness-trial/tests` 由服务追加这三个事件，并断言追加顺序、每条记录均为仅日志，以及存储的 trial 可以完整往返。`pnpm run gen-persistence-catalog` 从声明的载荷重新生成目录，`pnpm run test` 覆盖会话格式语料。

<a id="dev-note"></a>
## 开发备注

无。
