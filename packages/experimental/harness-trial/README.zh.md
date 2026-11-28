---
description: "把候选 harness 组合物化为覆盖层，在隔离子进程中针对任务套件运行，并由世界判定每个任务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-harness-trial

[English](README.md) | 中文

## 概述

把一处候选组合改动变成 `--patch` 覆盖层，在隔离的 `dsh` 子进程中针对任务套件运行，通过在任务工作区中运行任务校验器判定每个任务，并存储已验证的得分及其令牌成本。服务提供 `ctx.harnessTrial`，结果存入 `harness_trial` 域；`harness_trial` 模型工具通过 `./tools` 子路径发布。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在存储、文件系统、套件加载器与 subprocess seam 均已就绪的位置挂载服务，然后在旁边挂载工具插件。

```yaml
- name: '@deepseek-ai/dsh-harness-suite'
- name: '@deepseek-ai/dsh-harness-trial'
- name: '@deepseek-ai/dsh-harness-trial/tools'
```

`ctx.harnessTrial.run(request)` 物化请求已携带的修订，运行请求指定的切分一侧，并以 `TrialResult` 兑现。工具替模型完成整条路径：加载套件、切分、对照活动组合物化候选，并只运行 evolve 一侧。

候选是一个 `CandidateOverlay`：一个摘要与一串有序的行操作。

```ts
import type { CandidateOverlay } from '@deepseek-ai/dsh-harness-trial'

const overlay: CandidateOverlay = {
  summary: 'loosen the repeat reminder',
  ops: [{ kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2, 4] } }],
}
```

`config` 操作携带完整的行配置，因为补丁会整体替换 `config`。`materializeRevision` 把操作合并到已解析的基础之上，生成补丁列表 YAML，并以该 YAML 的哈希作为 `RevisionId`。

| 字段 | 类型 | 默认值 | 含义 |
|---|---|---|---|
| `dshBin` | `string \| undefined` | 从本安装解析 | 启动程序；安装版与源码版启动不同 |
| `dshArgs` | `string[]` | `[]` | 前置启动参数；源码版启动在此提供 CLI 入口 |
| `profile` | `string` | `'headless'` | 每个子进程启动的 profile |
| `concurrency` | `number` | `1` | 同时运行的任务数；`1` 保持成本核算可比 |
| `taskTimeoutMs` | `number` | `900000` | 任务未声明超时时使用的子进程期限 |
| `graceMs` | `number` | `5000` | subprocess 提供方的终止宽限 |
| `maxEvidenceChars` | `number` | `4000` | 单个任务证据的字符上限 |
| `maxChildOutputBytes` | `number` | `1000000` | 每个收集流的内存上限 |
| `rolloutsPerTask` | `number` | `5` | 每个任务的独立尝试次数 |
| `sandboxMode` | `'read-only' \| 'workspace-write' \| 'danger-full-access'` | `'workspace-write'` | 校验器限制级别，以宿主模式为上限 |
| `trialsRoot` | `string \| undefined` | 宿主临时目录 | 每个 trial 目录的创建根 |

工具自带配置：`heldOutRatio`（默认 `0.5`）与 `salt`（默认 `'harness-trial'`），因为切分比例与盐值是每次部署的选择。

失败均带代码，工具把它们作为拒绝值返回，而不是抛出错误：

| 条件 | 代码 |
|---|---|
| 候选触碰冻结行 | `HARNESS_CANDIDATE_FROZEN` |
| 候选命名组合中不存在的行 | `HARNESS_CANDIDATE_UNKNOWN_ROW` |
| 已解析基础仍含未求值的 `!!js` 表达式 | `HARNESS_CANDIDATE_UNRESOLVED` |
| 组合必须携带的冻结行未解析 | `HARNESS_FROZEN_ROW_UNRESOLVED` |
| 成功退出的子进程未报告令牌计量 | `HARNESS_USAGE_MISSING` |
| 调用方取消了 trial | `HARNESS_TRIAL_ABORTED` |
| 配置的边界或启动器不可用 | `HARNESS_TRIAL_CONFIG` |

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

已解析基础来自本进程内活动的 Loader，通过 `resolvedEntries()` 读取；`dsh --dump-config` 无法替代，因为它原样打印未求值的 `!!js` 表达式且不应用 schema 默认值。一个 trial 目录持有 `revision.yml`、`transport.yml`，以及每个任务每个 rollout 一个工作区；修订覆盖层先写入、传输覆盖层后写入，因此 `--patch revision.yml --patch transport.yml` 让传输覆盖层在决定子进程会话与存储写入位置的行使上胜出。

两个覆盖层都排在子进程自身的 `--json` 之前。`dsh` 启动器在遇到第一个不属于它的参数时停止解析，因此把应用参数放在覆盖层之前会把覆盖层交给应用，而应用会拒绝它们。

每个 rollout 通过 `ctx.subprocess.spawn` 生成子进程，使用有界收集的 stdio，`cwd` 指向该 rollout 的工作区；任务指令是单个 argv 元素。结算后，任务校验器通过同一 seam 在同一工作区运行，因此 `verify.argv` 从不经过 shell 解释。受限的校验器模式以宿主当前模式为上限，并要求挂载 sandbox 提供方；没有提供方时任务以证据中的 `SANDBOX_UNAVAILABLE` 失败关闭。

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.harnessTrial`、trial 目录、工作区、rollout、域记录 |
| [`src/overlay.ts`](src/overlay.ts) | 完整行配置合并、冻结守卫、补丁列表 YAML、`RevisionId` |
| [`src/transport.ts`](src/transport.ts) | 临时根传输覆盖层与子进程参数向量 |
| [`src/child.ts`](src/child.ts) | 有界子进程执行与校验器退出码判定 |
| [`src/ndjson.ts`](src/ndjson.ts) | 从 `status`/`step_end` 记录提取令牌计量 |
| [`src/spec.ts`](src/spec.ts) | `harness_trial` 域，版本 1，`per-record` |
| [`src/events.ts`](src/events.ts) | 三个仅日志的 `harness-trial/*` 会话事件 |
| [`src/tools.ts`](src/tools.ts) | `harness_trial` 模型工具 |

</details>

-----

<a id="further-exploration"></a>
## 延伸探索

- [Harness 改进子系统](../../../docs/subsystems/harness-improvement.zh.md) — 候选覆盖层、冻结集合、传输顺序与生成的 Cordis API。
- [Harness 套件](../../experimental/harness-suite/README.zh.md) — 本服务消费的磁盘任务格式与确定性切分。
- [测试政策](../../../docs/testing.zh.md) — 为何由校验器而非模型报告判定任务。

-----

<a id="model-experience"></a>
## 模型体验

### `harness_trial` 工具

#### 模型看到什么

一个工具定义：名称、描述、三个参数（`suitePath`、`overlayOps`、`profile`），以及一个输出 schema，携带测量得分与逐任务结果，或带代码的拒绝值。其余内容——已解析组合、覆盖层 YAML、子进程、校验器输出——从不进入调用方模型的请求。子进程自己的会话是独立日志，任务指令只到达该子进程的模型。

#### Token 影响

工具定义是固定文本，约数百个令牌，在工具挂载期间每次请求添加一次。trial 本身消耗子进程的令牌；它们汇总进 `TrialUsage` 报告给调用方，但不属于调用方的上下文。

#### KV Cache 影响

除固定工具定义外，对调用方会话前缀无影响；该定义在请求间稳定，因此位于缓存前缀内。trial 结果以仅日志会话事件追加，不改变消息面。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **没有容器或虚拟机隔离。** trial 只依赖进程分离与文件效应限制：每个 rollout 一个子 `dsh`，加上把会话与存储根重定向到 trial 目录的传输覆盖层。脱离限制的子进程与 harness 共享宿主内核与文件系统。
- **trial 得分是模型行为的样本。** 得分是 rollout 通过率的均值，而不是组合的确定性函数；单个 rollout 只是一次样本，无法区分更好的组合与更幸运的组合。
- **切分针对当前任务集。** 即使盐值相同，新增或删除任务也可能移动留出边界，因此切分不是持久分配。
- **冻结行集合是固定的安全不变量。** 它不可配置，部署不能扩充或缩小它，任何命名冻结行的候选操作都会在写入文件之前被拒绝。
- **`tool/ptc-dispatch` 输出无法按工具归属。** 一次 PTC 调度报告一次运行的输出；令牌计量是每个子进程的总量，因此 trial 报告整次运行的成本，而不是按工具细分。
- **校验器限制依赖已挂载的 sandbox 提供方。** 没有提供方时受限模式让任务失败关闭；默认部署模式只有在宿主策略允许时才是 `danger-full-access`。
- **trial 默认串行运行。** 提高 `concurrency` 以可比成本核算换取墙钟时间，并放大宿主峰值负载。
- **尚无改进记录。** 存储 trial、修订，以及针对问题做预测/观察归属，属于后续的 improvement-memory 包。

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

冻结列表、传输先于修订的顺序、退出码判定是三个承重不变量；每一个都有在机制被削弱时失败的测试。`resolvedEntries()` 是唯一已解析基础来源：它读取 `fiber.effectiveConfig`（schema 之后的配置），并丢弃补丁无法表达的计算型非 JSON 条目。会话事件在此声明，因为本包拥有 `harness-trial/*` 判别标签；追加它们的消费方只需类型导入。服务在实例上持有自己的域句柄与 trial 缓存，销毁 fiber 时两者都会释放。

</details>
