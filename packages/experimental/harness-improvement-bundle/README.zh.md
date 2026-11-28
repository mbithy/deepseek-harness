---
description: "可选的 harness 测量 trial：用任务套件运行候选组合，并记录已验证的得分与令牌成本。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-harness-improvement-bundle

[English](README.md) | 中文

## 概述

一个可选、默认关闭的 bundle，把 harness 套件加载器、harness trial 服务与 `harness_trial` 模型工具作为一个组挂载。启用后，模型可以用隔离的子进程针对任务套件衡量候选 harness 组合，并读取已验证的得分与其令牌成本。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在插件管理器中启用 **Harness improvement**，或把该 bundle 加入 profile 自己的 bundle 列表。bundle 插入一个 `cordis:group` 行 `optional-harness-improvement`，其中包含三行：

```yaml
- id: harness-suite
  name: '@deepseek-ai/dsh-harness-suite'
- id: harness-trial
  name: '@deepseek-ai/dsh-harness-trial'
- id: harness-trial-tools
  name: '@deepseek-ai/dsh-harness-trial/tools'
```

每一行都以 id 寻址，因此同一能力的后续包会扩展这个 bundle，而不是再发一个会在行 id 上冲突的 bundle。该组不挂载 Host、服务器或客户端包：它贡献一个服务与一个模型工具。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

bundle 包不含运行时代码；`cordis.patch.yml` 就是它的全部组合，其中每个裸插件名都是本包的依赖。套件加载器计算确定性的 evolve/留出切分，trial 服务物化候选覆盖层并在子 `dsh` 进程中运行切分一侧，工具插件把测量暴露给模型。服务与工具是分别挂载的，因为服务包默认导出其类，而函数插件需要具名导出；同一 specifier 挂载两次会让服务挂载两次。

</details>

-----

<a id="further-exploration"></a>
## 延伸探索

- [Harness trial](../../experimental/harness-trial/README.zh.md) — 服务、其配置与工具契约。
- [Harness 套件](../../experimental/harness-suite/README.zh.md) — 磁盘任务格式与确定性切分。
- [Harness 改进子系统](../../../docs/subsystems/harness-improvement.zh.md) — 候选覆盖层、冻结行与传输顺序。

-----

<a id="model-experience"></a>
## 模型体验

### `harness_trial` 工具

#### 模型看到什么

一个由 harness trial 包提供的工具定义：`harness_trial` 的名称、描述、参数与输出 schema。bundle 自身不添加提示段、命令或客户端界面。

#### Token 影响

一个固定工具定义，约数百个令牌，仅在本 bundle 启用时存在。测量消耗子进程的令牌，而不是调用方会话的上下文。

#### KV Cache 影响

除固定工具定义外无影响；该定义在 bundle 启用期间跨请求稳定，因此位于缓存前缀内。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **没有容器或虚拟机隔离。** 测量只依赖进程分离与文件效应限制：每个 rollout 一个子 `dsh`，加上把会话与存储根重定向到 trial 目录的传输覆盖层。
- **trial 得分是模型行为的样本。** 得分是 rollout 通过率的均值，而不是组合的确定性函数。
- **切分针对当前任务集。** 即使盐值相同，新增或删除任务也可能移动留出边界。
- **冻结行集合是固定的安全不变量。** 它不可配置，任何命名冻结行的候选操作都会在写入文件之前被拒绝。
- **`tool/ptc-dispatch` 输出无法按工具归属。** 令牌计量是每个子进程的总量，因此测量报告整次运行的成本，而不是按工具细分。
- **默认关闭且为实验性。** 该 bundle 默认禁用并处于评估中，没有产品支持承诺；它可能变更或被撤回。
- **尚无改进记录。** 问题/尝试记忆、排序与 campaign 轮次属于后续包；本 bundle 目前只提供测量。

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

组行的存在是为了让该能力只有一个 bundle：两个 bundle 插入相同行 id 会在加载时冲突。把每个挂载的裸插件名保留在本包的 `dependencies` 中，因为逐层解析以 bundle 目录为锚点。

</details>
