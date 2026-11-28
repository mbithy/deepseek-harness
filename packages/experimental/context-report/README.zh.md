---
description: "针对已持久化 Session 的只读焦点画像，以及面向模型的 context_report 工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-context-report

[English](README.md) | 中文

## 概述

衡量一个 Session 把它的请求上下文花在了哪里，并把该测量在已持久化语料上聚合。`ctx.contextReport` 列出已存储的 Session，把每个日志折叠为一份焦点画像，并渲染一份指明哪些工具产生了结果字节的确定性报告；`context_report` 工具以 JSON 返回语料聚合。本包是只读的测量工具：它不追加任何 Session 事件，不声明存储域，也不修改任何已存储日志。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

先挂载已经持有这些 Session 的 JSONL 持久化后端，再挂载报告服务，最后挂载工具插件。服务注入 `sessionPersistence`；工具插件注入 `tools` 与 `contextReport`。两个插件都没有配置字段。

```yaml
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-context-report/tools'
```

### 服务 API

| 方法 | 契约 |
|---|---|
| `analyze(header, events)` | 对所提供事件的纯折叠；被分析的窗口由调用方决定。 |
| `corpus(request)` | 列出已存储的 Session，读取每个被选中的日志，返回聚合以及按 Session、按深度的画像。 |
| `render(report)` | 确定性的 Markdown，每个数字旁都带一个测量标签。 |

`corpus({ limit })` 在应用 subagent 选择器之后选取创建时间最近的 Session。`corpus({ includeSubagents })` 默认排除子 Session；被包含的子 Session 只贡献其自身拥有的子事件。

### 错误处理

后端或存储格式拒绝读取的已列出 Session 会连同其 id 与消息记录到 `refused`，其余 Session 仍会产出报告。无效的 `limit` 以 `TypeError` 拒绝。持久化服务本身的失败会向外传播。

-----

<a id="understand-the-implementation"></a>
## 理解实现

折叠是存储 header 与事件的纯函数。它应用每个事件的 `surfaceOp` —— `append` 压入，替换则先剔除被引用的表面节点再插入新节点 —— 并在每个 `assistant/message` 或 `assistant/attempt` 落定之前对表面做快照。最后一次快照就是最终请求面，用于组件占比、被取代运行时上下文的检测以及广告工具面。

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 服务、语料选择、冷读、按深度聚合 |
| `src/fold.ts` | 表面折叠、指标折叠、语料聚合 |
| `src/render.ts` | 带测量标签的确定性 Markdown 渲染 |
| `src/tools.ts` | `context_report` 函数插件及其输出 schema |
| `src/types.ts` | 公开的画像、请求与报告类型 |
| `src/exactness.ts` | 每个被报告指标的标签 |

分词工作被委托出去：组件 token 占比调用 token-meter 的固定密度估算器，压缩影子价格使用已记录的启发式值。字节总量只统计已记录消息的 `text` 内容块；被溢出的工具结果只保留其预览与通知，因此被省略的字节不可恢复，也不计入。

按工具的拆分把 `tool/call` 计数与 `tool/result` 的字节、结果数与错误数归到记录的工具名上，并按结果字节降序、工具名升序排列。渲染的表格保留结果字节最多的前 15 个工具；聚合数组是完整的。

-----

<a id="model-experience"></a>
## 模型体验

### `context_report` 工具 schema

#### 模型看到什么

当组合挂载 `@deepseek-ai/dsh-context-report/tools` 时，模型会收到一个名为 `context_report` 的工具，带两个参数：`limit`（1–200，省略表示所有匹配的 Session）与 `includeSubagents`（默认 false）。生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-context-report)记录了确切的描述与参数 schema。

#### Token 影响

插件挂载期间，每个请求都会广告一份固定的工具定义。本包不注册系统提示词小节，也不增加其他请求 token。

#### KV 缓存影响

对固定组合是只追加的：该定义属于稳定的请求前缀，因此挂载或卸载本插件会增删一份工具定义，并从该点起使复用失效。

### `context_report` 工具结果

#### 模型看到什么

一个 JSON 对象，包含语料聚合：`sessions`、`requests`、`contextBytes`、五个 `shares`、`supersededRuntimeContext`、`toolSurface`、`skillCatalog`、`resultBytes`（含 `largest`）、`waste`、`tokens`、`compaction` 以及范围字段。不返回任何按 Session 的行。

#### Token 影响

结果受 `limit` 与固定聚合字段约束。提高 `limit` 不会增加输出的行数；它改变的是数值。

#### KV 缓存影响

结果追加在它所回答的请求之后。它从不修改更早的请求前缀，因此更早 token 的 provider 缓存复用不受影响。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **Token 占比是启发式估算；字节占比是精确的。** 按组件的 token 计数不会被记录，因此 `share.tokens`、`tokenShare` 等 token 数值来自固定密度估算器。字节总量与记录计数是精确的。
- **持久化版本超过受支持版本的 Session 会被拒绝，而不会被分析。** JSONL 后端将其归类为不支持，因此它不会出现在被分析的语料中；报告不会回退或降级。
- **被取代上下文的检测覆盖只追加式取代，不覆盖压缩遮蔽的节点。** 只比较最终请求面上仍然存在的运行时上下文快照节点；被压缩替换移除的节点已经不存在，不会被报告为被取代。
- **PTC 程序内部的工具调用只按 `tool/ptc-dispatch` 计数。** 外层 `run_code` 调用是普通的 `tool/call`；其子调用只以 dispatch 记录存在，因此重复调用与从未调用的检测使用这些记录。
- **被溢出的结果会低估字节。** 被溢出的工具结果只保留其保留的预览与文字通知；被省略的字节无法从日志恢复，也不计入 `resultBytes`。
- **按工具的拆分只覆盖 `tool/result` 记录。** PTC 子调用的结果通过 `tool/ptc-dispatch` 进入 `resultBytes`，且没有对应的 `tool/call` 记录，因此不会归到某个工具名下；渲染的占比只覆盖语料总量中被归因的部分。
- **“已广告但从未调用”的名字按被分析窗口判定。** 子 Session 只贡献其自身拥有的子事件，因此它从父级继承却从未调用的工具，对该子 Session 会报告为从未调用。
- **`contextBytes` 按 Session 取平均。** 每个 Session 贡献其自身请求观测的均值，因此一个只含一个大型请求的 Session 与一个含许多小型请求的 Session 在语料数值中权重相同。

### 开发备注

除上述限制外没有需要维护的工作上下文。折叠是纯函数，语料读取只使用持久化列表与会话查询冷读，因此本包不持有任何生命周期状态。
