---
description: "对已持久化 Session 的增量、只读重复挖掘：重复的人类请求与重复的工具调用序列、每个模式所属的产物类别，以及面向模型的 repetition_report 工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-repetition-miner

[English](README.md) | 中文

## 概述

从用户自己的已持久化 Session 中挖掘重复的工作，并连同其所属的产物类别一并报告。配置项 `source` 决定重复的单位。默认值 `user-request` 挖掘人类提示词：把提示词归一化为请求形状，把每次出现与回答了它的工具调用配对，并对近似相同的形状聚类，使记录同时携带请求与解答。另一取值 `tool-sequence` 挖掘一个轮次内连续的工具调用。`ctx.repetitionMiner` 通过持久化接缝读取已存储日志，在自己的 `repetition_miner` 存储域中按每个 Session 的水位累积记录，因此一次运行只挖掘新材料；`repetition_report` 返回有界的行以及运行记录。本包是测量工具而非诱导器：它不创建任何产物，也不追加任何 Session 事件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

先挂载已经持有这些 Session 的持久化后端，再挂载存储中心及其后端，然后是挖掘服务，最后是工具插件。服务注入 `sessionPersistence` 与 `storageDomain`；工具插件注入 `tools` 与 `repetitionMiner`。

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-repetition-miner'
- name: '@deepseek-ai/dsh-repetition-miner/tools'
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `source` | `'user-request'` | 要挖掘的重复单位。`user-request` 挖掘人类提示词以及回答了它的工具调用；`tool-sequence` 挖掘一个轮次内连续的工具调用。 |
| `maxPatterns` | `20000` | 累积记录的上限。在 `tool-sequence` 下限制已存储的模式；在 `user-request` 下限制聚类所依据的请求形状，因此聚类记录的数量不会超过它。会超过上限的运行在写入前淘汰记录，并在 `prunedPatterns` 中报告数量。 |
| `pruneLowestScore` | `true` | 达到上限时的淘汰顺序。`true` 先淘汰评分最低的记录，`note` 先于其他类别；`false` 改为淘汰最久未出现的记录。 |
| `maxWindowsPerSession` | `50000` | 一个 Session 可向本次运行正在累积的表添加的不同条目上限：一个工具序列窗口或一个请求形状。否则一个很长的 Session 能在任何内容被存储之前无界地增长扫描；超过上限的 Session 其余未见条目会被丢弃，运行在 `droppedWindows` 中报告数量。 |

### 服务 API

| 方法 | 约定 |
|---|---|
| `mine(request)` | 挖掘被选中的 Session 并返回运行记录。默认只挖掘每个水位之后的事件；`full` 从零重新推导累积表。上限强制淘汰时运行报告 `prunedPatterns`，某个 Session 触达 `maxWindowsPerSession` 时报告 `droppedWindows`。 |
| `patterns(request)` | 返回配置来源的累积模式，按类别、出现次数下限与 Session 数下限过滤，并按评分、出现次数、Session 数、最近出现时间、id 排序，同时返回应用上限前的总数。 |
| `runs(limit)` | 返回最近的运行记录，最新开始时间优先。 |

`mine({ sessionIds })` 与 `mine({ limit })` 选择 Session（最新创建优先）；`mine({ includeSubagents })` 加入子代理子 Session，默认排除它们。`full` 不能与这两种选择器组合，因为从子集重新推导会丢掉请求未包含的 Session 的记录。

### 持久化记录

`repetition_miner` 域采用 `per-record` 布局，保存五张表：以 Session id 为键的 `watermarks`、以派生的工具序列模式 id 为键的 `patterns`、以派生的请求形状 id 为键的 `requests`、以聚类代表请求形状的 id 为键的 `clusters`，以及以每次运行的 id 为键的 `runs`。

| 记录 | 字段 |
|---|---|
| 水位 | `seq`（已挖掘的最高事件序号）、`minedAt`、`source?` |
| 工具序列模式 | `source: 'tool-sequence'`、`id`、`key`、`class`、`rule`、`ambiguity?`、`steps`、`occurrences`、`score`、`sessions`、`turns`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`failureRate?`、`evidence` |
| 请求形状 | `source: 'user-request'`、`id`、`shape`、`occurrences`、`sessions`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`evidence`、`handling`、`primary`、`alternatives` |
| 请求聚类 | `source: 'user-request'`、`id`、`key`、`class`、`rule`、`occurrences`、`score`、`sessions`、`shapes`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`failureRate?`、`primary`、`alternatives`、`evidence` |
| 运行 | `startedAt`、`finishedAt`、`source`、`sessionsScanned`、`eventsScanned`、`newPatterns`、`updatedPatterns`、`prunedPatterns` |

请求形状是某一个归一化提示词的累积：它的出现次数、不同的 Session、最多五条证据引用，以及它被观察到的每种处理方式。`primary` 是最常见的处理方式，`alternatives` 是其余方式；一种处理方式是 `{ id, names, steps, occurrences }`，其中 `id` 标识精确的归一化步骤列表，`names` 是用 `>` 连接的有序工具名。`handling` 说明这种配对的变异程度：`single` 表示每次出现都采用同一种精确处理，`names` 表示工具名序列稳定而参数变化，`variable` 表示两者都变化。

请求聚类是派生出的产物：`key` 是代表请求形状，字段汇总了出现次数、成员形状数量以及最强的若干处理方式。`firstSeen` 与 `lastSeen` 是 Unix epoch 毫秒的事件时间。`score` 是[排序](#ranking)一节描述的收益估计。`evidence` 保存最多五条出现引用，按 Session 再按序号排序。`failureRate` 为 `failedOccurrences / attributedOccurrences`，当没有任何出现带有已记录的轮次结果时缺省。

该域为版本 3，并声明 `compatibleVersions: [2]`，因此版本 2 的记录仍然可读：版本 2 的 `patterns` 记录是工具序列模式，版本 2 的运行是工具序列运行，没有 `source` 的版本 2 水位记录的是工具序列位置。它们都是可丢弃的派生数据；在配置来源下的一次 `full` 运行会重写它重新推导的内容，而水位记录属于另一来源的运行会从零重新挖掘该 Session。

### 错误处理

非法 `limit` 会以 `TypeError` 拒绝，`full` 与部分选择组合时同样如此。后端或格式拒绝读取的已存储 Session 会连同 id 与消息出现在 `refused` 中，运行继续；该 Session 的水位不推进。持久化或存储服务自身的失败会向外传播。

-----

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 服务、Session 选择、两条增量分支、模式查询、运行历史 |
| `src/request.ts` | 请求形状归一化、请求抽取、确定性聚类、请求分类 |
| `src/mine.ts` | 工具序列 n-gram 抽取、分类规则、失败比例、前缀 id |
| `src/normalise.ts` | 保守的参数归一化、shell 前置语句剥离与命令形状 |
| `src/score.ts` | 为模式排序的收益评分 |
| `src/spec.ts` | `repetition_miner` 域及其记录 schema |
| `src/tools.ts` | `repetition_report` 函数插件及其有界输出 |
| `src/types.ts` | 公开的来源、模式、水位、运行、请求与报告类型 |

### 抽取

在 `user-request` 下，一次出现是一个 `data.source.kind` 为 `user` 的 `user/message` 事件——直接的人类提示词，绝不是合成注入、运行时上下文、技能目录或转述。提示词的文本块会被拼接、归一化为请求形状，并与该请求到其轮次结束之间的每个归一化 `tool/call` 配对。记录在任何轮次之外的提示词不贡献任何内容，因为没有轮次可与它配对。当且仅当请求序号超过该 Session 的水位时，这次出现才算已被挖掘，因此后续追加延长的轮次不会重复计入已经记录的请求。

在 `tool-sequence` 下，每个轮次内每段长度为 1 到 5 的连续 `tool/call` 事件构成一个窗口。窗口的身份是其有序步骤，每个步骤是工具名与归一化参数字符串；当且仅当窗口最后一次调用的序号超过水位时，该窗口是新的，因此跨越切点的窗口只计一次，已计过的窗口不会再次计入。严格作为更长已存储窗口前缀的窗口不会被存储。挖掘器只读取 `tool/call`；PTC 程序的子调用以 `tool/ptc-dispatch` 记录存在，不会被挖掘，外层 `run_code` 调用会。

### 请求形状

提示词只通过确定性规则成为可比较的形状——不使用嵌入、不使用模型、也不依赖挖掘顺序：转小写；折叠空白；把每个绝对 Windows 或 POSIX 路径掩码为 `<path>`；按此优先级把 UUID、ISO-8601 日期或日期时间、八个及以上字符的十六进制词元与裸数字替换为 `<id>`、`<date>`、`<id>` 与 `<num>`；剥离前导填充词（`can you`、`could you`、`would you`、`please`、`pls`、`hello`、`hey`、`hi`、`okay`、`ok`、`so`、`now`）与尾部礼貌语（`thank you`、`thanks`、`please`、`pls`、`thx`、`cheers`）以及它们周围的标点；再次折叠空白；并把形状限制在 400 个字符内。形状中不剩任何词元的提示词不是请求形状。由于掩码按上述顺序执行，八位数字词元会成为 `<id>` 而不是 `<num>`。

### 聚类

当两个请求形状词元集合的 Jaccard 相似度达到 `0.8` 时，它们归入同一聚类。词元包括占位词元与单词，`.` 与 `/` 保留在词元内部，因此一个文件名是一个词元。形状按规范顺序处理——先按排序后的词元集合，再按形状文本，并按代码单元而非主机区域设置比较——因此聚类只取决于形状集合，绝不取决于事件顺序或 Session 顺序。每个尚未归属的形状开启一个聚类，并吸收之后所有未归属且达到阈值的形状。代表是该顺序中的第一个成员，其形状 id 即聚类 id。

### 归一化

合法 JSON 保留键顺序——位置是序列的一部分——每个字符串值单独归一化：UUID、ISO-8601 时刻与八个及以上字符的十六进制词元变为 `<id>`，Session 有效工作目录下的绝对路径变为 `<workspace>/<basename>`。该目录来自已存储头部的 `cwd`，并被每个已记录的 `workspace-root/change` 或 `working-directory/change` 移动。

shell 工具的命令变为其命令形状：程序、每条命令最多两个前导子命令、每个标志，以及管道或重定向操作符。引号文本、数字与路径是参数值，会被丢弃。在推导形状之前，会从命令前端剥离可识别的前置语句：对 `$ErrorActionPreference` 或 `$ProgressPreference` 的赋值、`Set-Location`、`Push-Location`、`cd`，以及前导 `cmd /c` 包装。前置语句只是准备 shell，把它记录为程序并不能说明实际运行了什么。只包含前置语句的命令不记录形状，首个剩余词元是变量引用的命令也不记录，因此两者都不贡献步骤。不是 JSON 的文本无法归约，因此其原始形式（截断后）就是身份。

请求的处理方式使用同一套步骤归一化，因此一个解答读起来与工具序列步骤完全一致：shell 命令变为其命令形状，仅含前置语句的调用不会出现。

### 分类

请求聚类按其各次出现的处理方式分类，记录中写明触发的规则。

| 规则 | 类别 | 触发条件 |
|---|---|---|
| `no-handling` | `note` | 每次出现所在的轮次都没有运行任何工具调用。 |
| `fixed-command` | `script` | 每次出现都采用同一种精确处理，且每一步都是 shell 调用。 |
| `fixed-tool` | `tool` | 每次出现都采用同一种精确处理，且该处理是一次非 shell 调用。 |
| `stable-handling` | `skill` | 每次出现都采用同一种精确处理且含非 shell 步骤；或工具名序列稳定而参数变化。 |
| `variable-handling` | `note` | 各次出现的工具名序列不同。 |

只出现一次的请求什么都不是：它的形状会被累积，使得后续出现可以凑成重复，但在形状至少出现两次之前不会存储任何聚类。

工具序列模式按其步骤构成分类。

| 规则 | 类别 | 含义 |
|---|---|---|
| `single-step` | `note` | 一次重复调用：没有可捕获的序列。 |
| `all-shell` | `script` | 每一步都是 shell 调用，因此序列是确定性的。 |
| `judgement-step` | `skill` | 顺序稳定，同时至少一步不是 shell 调用。 |

同时包含 shell 与非 shell 步骤的窗口由文档化的决胜规则决定——全部为 shell 即 `script`，至少一步非 shell 即 `skill`——记录带有 `ambiguity: 'rules'` 以显示该决胜。

<a id="ranking"></a>
### 排序

每个模式都带有 `score`，`patterns()` 按它排序。公式为

`score = occurrences^0.5 * spread * stepWeight * (1 + failureRate)`，其中 `note` 乘以 `0.25`。

`spread` 是不同 Session 的数量。`stepWeight` 为 `1 + 0.5 * min(steps - 1, 4)`，因此一步权重为 1，五步及以上为 3；对请求聚类而言，`steps` 是所列处理方式中最长的一个，因为聚类所承载的过程就是该处理方式。没有可归因结果的模式按未观察到失败计算。

按频率排序会排出一个用户做得最多的事情，通常是 harness 自身的控制性短消息与 shell 样板。按收益排序排出值得捕获的内容：平方根让频繁的单 Session 习惯低于跨多个 Session 的中等模式，`spread` 区分习惯与一次长循环，`stepWeight` 计入更长处理方式所承载的过程，`(1 + failureRate)` 把失败形状视为该重复并未奏效的证据。note 会被降权，因为一次单独调用或不稳定的处理只值得记录而不值得采纳；script 与 tool 保持完整权重，因为两者都是廉价的产物。`occurrences` 保留在每条记录与每一行中，使评分背后的频率始终可见。

<a id="bounded-storage"></a>
### 有界存储

存储域在打开时把每条累积记录载入内存，因此无界的表会成为进程生命周期内的常驻内存。在 `tool-sequence` 下，严格作为更长已存储窗口前缀的窗口永远不会被存储，会超过 `maxPatterns` 的运行在写入前淘汰模式：先淘汰评分最低的，`note` 先于其他类别；`pruneLowestScore` 为 `false` 时改为淘汰最久未出现的。

在 `user-request` 下，上限约束累积的请求形状，因为一次运行新增到内存的正是它们；聚类由存活下来的形状派生，因此聚类记录的数量不会超过它们。运行按形状自身的临时收益——同一公式只作用于该形状——或按最近程度淘汰形状。淘汰一个形状会删除其请求记录，而失去足够出现次数、跌破两次的聚类也会随之消失。运行在 `prunedPatterns` 中报告淘汰数量。

<a id="scan-memory"></a>
### 扫描内存

一次运行一次只持有一个 Session。它解码一个已存储日志，把每个派生出现直接交给折叠它的累加器，并在解码下一个 Session 之前释放日志与这些出现，因此已完成的 Session 没有任何内容在读取下一个时仍然可达。`observeSession` 与 `observeRequests` 在派生每个出现时立即访问它，而不是返回包含所有出现的数组。Session 之后唯一存活的是记录所需的内容：计数、不同的 Session id、首末事件时间、最多五条证据引用，以及每种不同处理方式一条记录。

`maxWindowsPerSession` 约束一个 Session 可以向本次运行仍在构建的表添加的内容。产生超过上限的未见条目的 Session 其余部分会被丢弃，运行在 `droppedWindows` 中报告数量；另一个 Session 已经贡献过的条目永远不会被丢弃，因为它不消耗新内存。

因此峰值内存是累积记录加上一个已解码的 Session 日志，而不是整个语料。Session 很大时，已解码日志占主导，而提供它的持久化后端会在本包看到之前解码整个已存储文件，因此一个非常大的 Session 决定了一次扫描的下限。

### 增量运行

工具序列窗口在重复之后才被记录：一次出现还不是重复，因此不会被存储，其事件随后位于已推进的水位之后。后续运行中的再次出现因此会重新开始计数，而不会加到那次未见过的出现上。请求形状从第一次出现起就会被累积，因此一次运行中见过、之后又见到的请求会成为一个聚类，无需 `full` 运行。

每次运行先写入累加记录，再推进水位，最后写入运行记录。因此记录写入失败会让水位落后于日志而不是超前；下一次运行会重新挖掘这些事件，`full: true` 会从零修复累积。每次运行都会读取每个被选中的日志，因为只有日志能说明哪些出现是新的：水位约束的是模式工作，而不是存储读取。运行会删除它淘汰的记录以及失去重复的聚类，`full` 运行会删除它没有重新推导出的每条记录。

水位记录标识写入它的来源。当已存储水位属于另一来源时，运行会从零开始该 Session，而不是静默地什么都不挖，因此切换 `source` 的代价是一次完整的语料重读。

子代理子 Session 在其继承切点处被切分，因此只挖掘它自己的事件。当切点落在继承的轮次内部时，请求分支会恢复该未关闭的轮次，使子 Session 首个自有提示词仍归属于它。

运行在服务上串行化，因此两个调用者无法重复挖掘同一批事件。

-----

<a id="model-experience"></a>
## 模型体验

### `repetition_report` 工具 schema

#### 模型看到什么

当组合挂载 `@deepseek-ai/dsh-repetition-miner/tools` 时，模型会收到一个名为 `repetition_report` 的工具，带五个可选参数：`full`、`klass`（`script`、`tool`、`skill` 或 `note`）、`minOccurrences`、`minSessions` 与 `limit`（1–25）。生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-repetition-miner)记录了确切的描述与参数 schema。

#### Token 影响

插件挂载期间，每个请求都会宣告一个固定的工具定义。描述写明了来源的区分、请求形状与聚类规则、类别规则、评分排序、失败率的定义，以及完整记录在磁盘上，因此结果可以在不丢失约定的前提下保持有界。

#### KV Cache 影响

对固定组合是追加式的：该定义属于稳定的请求前缀，因此挂载或卸载本插件会增加或移除一个工具定义，并从该点起使复用失效。

### `repetition_report` 工具结果

#### 模型看到什么

一个 JSON 对象：`full`、`source`、`run` 记录（`startedAt`、`finishedAt`、`source`、`sessionsScanned`、`eventsScanned`、`newPatterns`、`updatedPatterns`、`prunedPatterns`）、`totalMatched`、`returned`、`truncated`，以及按评分排序的最多 `limit` 条模式行。每一行携带 `id`、`source`、`class`、`rule`、`ambiguity`、`request`、`steps`、`alternatives`、`occurrences`、`score`、不同 Session 数量、`turns`、ISO-8601 时刻形式的 `firstSeen` 与 `lastSeen`，以及数字或 `null` 的 `failureRate`。对请求聚类，`request` 是代表形状，`steps` 是主导处理方式，`alternatives` 列出最多三种其他处理方式，`turns` 为 `null`。对工具序列模式，`request` 为 `null`，`alternatives` 为空。步骤文本每个步骤最多 120 个字符，请求形状最多 200 个字符。

#### Token 影响

三重有界：最多 25 行、每个步骤最多 120 个字符、最多三种备选处理方式。默认是 10 行。完整记录保留在 `repetition_miner` 域的磁盘上，`truncated` 会在行数上限隐藏了匹配项时告知模型。

#### KV Cache 影响

结果追加在它所回答的请求之后。它从不修改更早的请求前缀，因此先前 token 的提供方缓存复用不受影响。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **分类是对已记录形状的启发式判断，不是语义判断。** 挖掘器不读取结果内容，也不读取模型推理。处理方式为固定命令序列的请求被称为 script，是因为 shell 步骤是确定性的，而不是因为生成的命令序列正确或值得捕获；稳定的工具名序列被称为 skill，却未检查其中的决策。
- **请求聚类是精确词元相似度。** 词元重叠很低的改写不会合并，因此同一请求的两种说法可能各自成簇；阈值与词元规则就是全部度量，且形状只与聚类代表比较，而不是与每个成员比较。
- **个人语料中短控制提示词占主导。** `continue`、`retry`、`done` 与 `commit` 都是重复请求；它们会形成聚类，并按回答它们的那几次调用分类。它们不是能力，报告会展示它们以便读者忽略。
- **只出现一次的请求会被累积但不会报告。** 只有当形状至少出现两次时它才成为聚类。
- **轮次之外的提示词不会被挖掘。** 抽取把请求与其轮次的调用配对，因此在没有未关闭轮次时记录的 `user/message` 不贡献任何内容。
- **形状上限可能合并长提示词。** 超过 400 个字符的提示词只保留其前部归一化字符，因此两个开头相同的长提示词可能聚为一类。
- **掩码优先级可能隐藏数字。** 八个及以上数字的数字词元在数字规则之前被掩码为 `<id>`，因此工单号与生成的 id 共享一个占位符。
- **请求形状会随不同处理方式增长。** 形状记录列出它已见过的每种不同处理方式，因此处理方式非常多的请求会让该记录增长；聚类记录只列出最强的八种处理方式。
- **上限会淘汰证据。** 超过 `maxPatterns` 会永久删除记录，先删评分最低的（或最旧的），因此它们的出现只能通过重新完整挖掘仍然保存它们的 Session 来恢复。淘汰一个请求形状可能连带移除它所支撑的聚类。
- **条目上限会丢弃出现。** 添加超过 `maxWindowsPerSession` 个未见条目的 Session 其余部分会被丢弃，因此仅由这些条目支撑的模式可能被少计或完全遗漏；运行在 `droppedWindows` 中报告总数。
- **扫描的峰值内存跟随最大的 Session。** 一次只持有一个已解码日志，但日志在挖掘器看到之前已被整体解码，因此一个非常大的已存储 Session 决定峰值，与语料包含多少 Session 无关。
- **每次运行都会读取每个被选中的已存储日志。** 水位约束的是模式工作，而不是 I/O；增量挖掘避免的是重复计数，而不是重复读取。因此大语料每次运行都需要一次完整读取。
- **切换 `source` 会重读语料。** 已存储水位标识其来源，因此在另一来源下的运行会从零开始，而不是什么都不挖。
- **模式写入先于水位写入。** 两者之间的失败会让水位落后于日志，因此下一次运行会重新挖掘这些事件，并可能重复计入已经写入的出现。`full: true` 会从零重新推导各表并修复。
- **请求记录的 `turns` 不会被报告。** 请求本身就是单位，因此面向模型的行显示 `turns: null`；只有工具序列模式携带轮次计数。
- **`per-record` JSON 后端要求记录键可安全用作路径。** 不在 `[a-zA-Z0-9_-]` 中的 Session id 无法被该后端存为水位键，运行会显式失败而不是跳过该 Session。

### 开发备注

除上述限制外没有需要维护的工作上下文。挖掘器拥有一个持久域，不持有实时 Session 状态，为其累积记录设上限，并在服务实例上串行化运行。
