---
description: "为一个组合行的单个 Config 字段测量一档候选值并给出帕累托胜者，每个候选都以试验得分与每请求上下文字节共同判定。"
kind: "package-reference"
---

# @deepseek-ai/dsh-settings-tuner

[English](README.md) | 中文

## 概述

为一个组合行的单个 Config 字段测量一小档候选值，并给出其中最好的一个。`ctx.settingsTuner` 在套件的 evolve 分片上为每个值运行一次 harness 试验并折叠一次上下文，只接纳试验得分与每请求上下文字节都不劣于当前值的候选，并返回测量表与胜者对应的覆盖层。`settings_tuner` 工具把这次运行暴露给模型。它不应用任何改动。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

先挂载试验服务、套件加载器与上下文报告，再挂载调优器，最后挂载它的工具。服务注入 `harnessTrial`、`harnessSuite` 与 `contextReport`；工具插件注入 `tools`、`settingsTuner` 与 `harnessTrial`。本包不进入任何默认组合，自身也不会启动任何东西：只有当调用方发起 `ctx.settingsTuner.tune` 时才存在一次运行。

```yaml
- name: '@deepseek-ai/dsh-harness-suite'
- name: '@deepseek-ai/dsh-harness-trial'
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-settings-tuner'
  config:
    heldOutRatio: 0.5
    salt: settings-tuner
- name: '@deepseek-ai/dsh-settings-tuner/tools'
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `heldOutRatio` | `0.5` | 每个候选都不测量的套件任务比例。一次运行只测量 evolve 一侧。 |
| `salt` | `'settings-tuner'` | 稳定的分片盐值，使同一套件上的两次运行测量同一组任务。 |

`rolloutsPerTask` 不是这里的字段：调优器省略它，由试验服务套用自己的配置值。预算是调用参数而不是配置，因为正是它让一次运行可负担。

### 服务 API

| 方法 | 契约 |
|---|---|
| `tune(request)` | 测量当前值与每个不重复的候选值，返回各候选，以及胜者产生的提案与通知。 |

`tune` 接收行 id、点分配置路径（例如 `readMaxBytes`）、有序候选档、套件路径、子进程 profile、`{ maxTokens }` 以及发起调用的 `Agent`。当前值始终是第一个候选，因此重复它的候选档不会把它测量两次。

### 成本

每个候选都是一次真实的 harness 试验，因此一次运行在真实子 Session 上花费真实的提供方 token。这正是它与手工 A/B 的刻意区别：那次比较通过回放把模型固定为逐字节相同，所以它未变化的得分并不是关于模型表现的证据，它的上下文节省也是免费测得的。本调优器运行真实子进程，因此它默认关闭，并要求显式的 `maxTokens`。三个值的候选档配上默认的每任务五次 rollout，就是套件每个任务十五次子进程运行，而不是一次廉价的试探。

### 拒绝

`tune` 抛出带稳定代码的 `HarnessError`：配置路径为空、候选档为空或预算不是正整数时为 `SETTINGS_TUNER_INVALID_ARGUMENT`；行不在已解析组合中时为 `SETTINGS_TUNER_UNKNOWN_ROW`；已解析行配置在该路径上没有值时为 `SETTINGS_TUNER_UNKNOWN_FIELD`；候选的子 Session 无法测量时为 `SETTINGS_TUNER_SESSION_MISSING`。`settings_tuner` 工具把每一种都报告为带 `code` 与 `message` 的 `ok: false`，而不是让工具调用失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 公开导出与 `settings-tuner` 消息来源声明 |
| `src/service.ts` | 服务：已解析基底、分片、候选循环、预算、帕累托选择、通知 |
| `src/tune.ts` | 单字段候选覆盖层、可接纳性与胜者规则 |
| `src/config-path.ts` | 点分配置读写，以及 JSON 值的内容比较 |
| `src/notice.ts` | 通知文本、其有界摘要，以及提案理由 |
| `src/tools.ts` | `settings_tuner` 函数插件及其输出 schema |
| `src/types.ts` | 请求、候选、提案与报告类型 |

### 每个候选只改一个字段

一个候选是由 `armOverlay` 生成的一次 `config` 行操作。补丁会整体替换行的 `config`，所以该操作携带行完整的已解析配置，只替换一个叶子；试验服务把它合并到同一个已解析基底上，而被覆盖层丢掉的兄弟键会静默改变第二个设置。一个偶然改变行为的候选值比没有测量更糟，因此候选构造是测试首先固定下来的东西。

### 帕累托规则

当前值作为第零个候选被测量，因为“不低于当前值的得分”需要一次对当前值的测量。当 `score >= baseline.score` 且 `contextBytesPerRequest <= baseline.contextBytesPerRequest` 时，候选可接纳；以降低得分换取更低上下文的候选被拒绝，两者都变差的候选也被拒绝。在可接纳的候选中，胜者是每请求上下文字节最低、其次是 token 用量最低、最后是运行顺序最靠前的那一个。当前值占据第零位，因此测量结果与当前值完全相同的候选永远不会胜出，也永远不会产生通知。

### 预算

候选按候选档顺序运行，一旦总花费超过 `maxTokens` 就不再启动新的候选；越过边界的那个候选仍会被测量并报告。测得候选数少于计划数的运行返回 `status: 'budget-limited'`、没有胜者、也没有提案，因此部分比较永远不会被呈现为一次完成的比较。只有在最后一个计划候选上才超出边界的运行是完整的，报告会同时给出花费与边界。

### 上下文测量

每个候选的试验为每个任务报告一个子 Session id。一次运行通过 `ctx.contextReport.corpus({ includeSubagents: true })` 折叠一次已持久化语料，并把所报告 Session 的 `contextBytes` 对其 `requests` 聚合。语料中不存在的已报告 Session 会让运行以 `SETTINGS_TUNER_SESSION_MISSING` 失败，而不是贡献一个零，因为静默的零会让该候选看起来最便宜。

### 通知

与当前值不同的胜者恰好产生一条通知，经由 `idle-maintenance` 使用的同一条非唤醒上下文通道 `Agent.inject` 发出。消息带有 `notice` 形式与 `settings-tuner` 来源种类，因此持久化的 `user/message` 记录会指明这个产生者。未变化的胜者完全不产生消息。投递失败会被记录并报告为 `notice: 'failed'`；它不会撤销测量。

-----

<a id="model-experience"></a>
## 模型体验

### `settings_tuner` 工具 schema

#### 模型看到什么

当组合挂载 `@deepseek-ai/dsh-settings-tuner/tools` 时，模型收到一个名为 `settings_tuner` 的工具，必填参数为 `rowId`、`configPath`、`candidates`、`suitePath` 与 `maxTokens`，另有可选的 `profile`。描述说明每个候选都会花费真实 token，只有得分与上下文都不劣于当前值的值才可接纳，并且不应用任何改动。生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-settings-tuner)记录了确切的描述与参数 schema。

#### Token 影响

插件挂载期间，每次请求都会公布一份固定的工具定义。本包不注册任何系统提示区段。

#### KV 缓存影响

对固定组合是只追加的：该定义属于稳定的请求前缀，因此挂载或卸载本插件会增删一份工具定义，并从该点起使复用失效。

### `settings_tuner` 工具结果

#### 模型看到什么

一个 JSON 对象：`ok`，以及运行结果或编码后的拒绝。运行结果携带 `status`、`rowId`、`configPath`、`current`、已测量的 `arms`、`maxTokens`、`spentTokens` 与 `notice`；当每个计划候选都运行时还携带 `winner`，当胜者不同时还携带含 `value`、`overlayYaml` 与 `reason` 的 `proposal`。每个候选携带 `value`、`isCurrent`、`trialId`、`revisionId`、`overlayYaml`、`score`、`totalTokens`、`contextBytesPerRequest`、`contextRequests` 与 `admissible`。拒绝是带 `code` 与 `message` 的 `ok: false`。

#### Token 影响

结果随候选档增长：每个已测量值一行候选，外加每个候选的覆盖层 YAML。渲染文本就是 JSON 文档本身，候选数量由调用方的候选档限定，而不是由本包的常量限定。

#### KV 缓存影响

结果追加在它所回答的请求之后。它从不修改更早的请求前缀，因此先前 token 的提供方缓存复用不受影响。

### `settings-tuner` 通知

#### 模型看到什么

在下一步，发起调用的 agent 收到一条 user 角色消息，携带调优器的固定框架、行、字段、两个值、测量得到的试验得分与上下文差异、候选数量、花费，以及一句未应用任何改动的声明。胜者等于当前值的运行不投递任何消息。

#### Token 影响

上限为 1,200 个字符，且每次运行最多投递一次。它加入下一步，而不开启一个回合。

#### KV 缓存影响

注入的消息追加到对话，因此会从它加入的位置起使复用失效，之前的部分不受影响。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **它只提出提案，从不应用。** 一次运行返回覆盖层 YAML 与理由。没有任何东西写入 profile、bundle 或正在运行的组合；应用覆盖层仍是人通过 profile 或插件配置路径执行的动作，并经过任何组合变更本就会有的评审。
- **每次运行只调一个行的一个字段。** 候选档只改变一个点分路径；它无法同时探索两个字段、`insert` 或 `disable` 操作，或某个值只有在与另一个值组合时才有意义的行。双字段交互需要两次运行和一个人来阅读两份报告。
- **帕累托胜者只与套件一样好。** 得分是套件的判定，因此一套没有覆盖该字段失效模式的任务集会选出恰好适合那些任务的值。这与试验 harness 承担的限制相同，也正是套件是有人选择的调用参数而不是默认值的原因。
- **每个候选都花费真实 token。** 增加一个候选值就增加一次完整试验，即套件每个任务的 `rolloutsPerTask` 个子进程。预算约束一次运行，但不会让它变便宜，也没有先估算成本的试运行模式。
- **小套件会让比较充满噪声，而 `rolloutsPerTask` 是唯一的防线。** 少数任务上的平均通过率会因为一次 rollout 而整体移动一个任务的分量，因此两个得分不同的候选可能只是被采样噪声区分开。提高试验服务的 `rolloutsPerTask` 是本包提供的唯一手段；它不会求置信区间的交集，也不会拒绝一个它无法分辨的比较。
- **候选的上下文只覆盖试验所报告的 Session，而不是每一次 rollout。** 试验每个任务报告一个子 Session id，因此每个任务有多次 rollout 的运行测量的是最后一次 rollout 的 Session。候选的上下文数字因此也只是它各次 rollout 的一个样本。
- **已持久化语料中不存在的子 Session 会让运行失败。** 上下文报告读取组合的持久化树。`harness-trial` 把它的子进程重定向到试验自己的暂存目录，因此子进程对那份持久化不可见的部署无法完成运行，直到试验服务提供一条读取子 Session 的途径。
- **胜者是一次比较，而不是对质量的测量。** 两个候选可能同样糟糕，而某个值也可能因为比套件恰好能容忍的程度更激进地截断而赢得上下文。报告给出差异；它不声称胜者是好的。

### 开发备注

服务在两次运行之间不持有状态：一次 `tune` 调用解析基底、加载分片、运行候选并直接返回。唯一的持久效果是 `harness-trial` 追加到发起调用的 Session 的试验事件，以及那一条通知，两者都由各自的包拥有，而不是由本包拥有。
