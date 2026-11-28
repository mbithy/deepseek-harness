---
description: "从磁盘加载 harness 任务套件并计算确定性的 evolve/留出切分。"
kind: "package-reference"
---

# @deepseek-ai/dsh-harness-suite

[English](README.md) | 中文

## 概述

从目录读取一个任务套件，并用 `sha256` 将其当前任务集切分为 evolve 与留出两部分，因此同一套件与同一盐值在两台机器上得到相同的切分。一个任务由指令、可选夹具和以退出码判定结果的校验器组成。本包只读取文件并计算：不追加会话事件、不声明存储域，也不发起模型调用。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在已经提供 `ctx.fs` 的位置挂载该服务。

```yaml
- name: '@deepseek-ai/dsh-fs-local'
- name: '@deepseek-ai/dsh-harness-suite'
```

`ctx.harnessSuite.load(path)` 读取并校验一个套件，然后按规范根路径缓存。对同一根路径重复加载返回缓存实例；被拒绝的加载不会缓存，因此修正后的套件会在下一次调用时加载。`split(suite, { heldOutRatio, salt })` 返回确定性切分。`select(split, which, ids?)` 解析该切分某一侧声明的任务 id，并按切分顺序返回任务；它会拒绝该侧未声明的请求 id，以及已加载套件中不存在的切分 id，因此留出任务不可能被当作 evolve 任务选取。

套件是一个包含 `suite.yaml` 与 `tasks/` 下每个任务一个目录的目录。

```text
<suite-root>/
  suite.yaml
  tasks/
    <task-id>/
      task.md
      task.yaml
      verify/             # optional, copied into the workspace with the fixture
      fixture/            # optional, copied into the workspace before the run
```

`suite.yaml` 声明套件标识，以及任务未自行设置超时时使用的任务超时。

```yaml
version: 1
id: tb4-mini
description: Four containerless terminal tasks
defaultTimeoutMs: 300000
```

`task.yaml` 声明报告标签、校验器命令、可选的超时覆盖与可选环境变量。`task.md` 是交给子代理的指令。

```yaml
version: 1
title: Configure a git web server
verify:
  argv: ["node", "verify.mjs"]
timeoutMs: 300000
env:
  TASK_MODE: strict
```

加载是严格的。缺少 `suite.yaml`、`task.yaml` 或 `task.md`；无法解析的 YAML；未知文档版本；未知字段；不匹配 `^[a-z0-9][a-z0-9-]*$` 的任务目录名；空的 `verify.argv`；或 `verify.argv[0]` 中的 shell 元字符，都会以 `HarnessError` 代码 `HARNESS_SUITE_INVALID` 失败，并指出文件与字段。少于两个任务的套件无法切分，以 `HARNESS_SUITE_UNSPLITTABLE` 失败。`verify.argv` 不经过 shell 生成，因此像 `node verify.mjs && echo ok` 这样的命令永远无法按其所写执行；空白字符仍然合法，因为 `C:\Program Files\nodejs\node.exe` 这类解释器绝对路径包含空白字符。

该服务没有配置字段：套件路径是调用参数，留出比例与盐值是每次 campaign 的参数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

切分对盐值、NUL 分隔符与每个任务 id 计算 `sha256`，再按摘要字节排序，并以 id 作为并列时的次序。固定长度的摘要后接 id 字节构成单个排序键，因此排序只是一次字节比较，不涉及区域设置、随机数或目录顺序。`heldOutCount = max(1, min(n - 1, round(n * heldOutRatio)))`；前 `heldOutCount` 个 id 被留出，其余进入 evolve。由于切分是当前任务集的函数，新增任务可能移动留出边界。

加载器把套件根路径解析为规范绝对路径，按 UTF-8 码元顺序对任务 id 排序，并用任务自身的 `timeoutMs` 或套件的 `defaultTimeoutMs` 填充任务的 `timeoutMs`。当 `fixture/` 作为目录存在时，`fixtureDir` 是其绝对路径，否则为 `undefined`。可选的 `verify/` 目录没有独立字段：格式把它的位置固定在 `<root>/tasks/<task-id>/verify`，消费方由 `suite.root` 与 `task.id` 得到该路径。

| 源文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ctx.harnessSuite` 服务：加载缓存、切分委托、任务选取 |
| [`src/load.ts`](src/load.ts) | 严格目录加载、文件读取与格式错误 |
| [`src/schema.ts`](src/schema.ts) | `suite.yaml` 与 `task.yaml` 文档 |
| [`src/split.ts`](src/split.ts) | 摘要排序与 evolve/留出切分 |
| [`src/types.ts`](src/types.ts) | 任务、套件与切分类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸探索

- [Harness 套件子系统](../../../docs/subsystems/harness-suite.zh.md) — 磁盘格式、切分算法与生成的 Cordis API。
- [文件系统 seam](../../fs/fs/README.zh.md) — 该服务读取所经过的提供方。

-----

<a id="model-experience"></a>
## 模型体验

无：加载器不注册工具、提示段或会话事件；套件只有在消费方把 `task.instruction` 交给子代理时才到达模型。

#### KV Cache 影响

无。本包不会让任何套件内容进入模型请求。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **套件至少需要两个任务** — 单个任务无法切分，因此 `load` 与 `splitSuite` 以 `HARNESS_SUITE_UNSPLITTABLE` 拒绝它，而不是只跑一个任务却称之为两个总体。
- **切分不是持久分配** — 切分按当前任务集计算，因此即使盐值相同，新增或删除任务也可能移动留出边界。
- **`verify.argv` 从不经过 shell 解释** — 校验器以参数向量方式生成，因此管道、重定向与替换必须写在 argv 指定的脚本里，而不能写在 argv 文本中。
- **尚无 trial harness 消费本包** — 加载器与切分已存在；用套件衡量组合属于独立的 trial 包，此处未实现。

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

摘要排序与留出数量公式就是切分的全部契约：改动其中任何一项，都会让复用同一盐值的每个 campaign 的留出任务被静默重新分配。目录名只在加载器中成为任务 id，因此格式校验留在加载器，而以编程方式构造的 `HarnessSuite` 按类型信任。服务持有唯一的可变状态（加载缓存与套件索引）；让它留在实例上，销毁 fiber 时即释放。

</details>
