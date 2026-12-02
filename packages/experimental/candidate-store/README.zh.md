---
description: "诱导产物的生命周期库：把可度量的晋升写入被扫描的技能目录，过期与归档退役但保留证据，显式删除，以及带环境差异的召回。"
kind: "package-reference"
---

# @deepseek-ai/dsh-candidate-store

[English](README.md) | 中文

## 概述

掌管一个正文由调用方提供的诱导产物的生命周期。`ctx.candidateStore` 保存任何 skill 加载器都不会扫描的草稿，把试验结果或人工批准记录为晋升度量，把晋升后的技能以 `<name>/SKILL.md` 写入配置的技能目录，并经由过期、归档与召回状态退役，同时不删除证据。没有合格度量时晋升会被拒绝，召回会把产物以 `proposed` 重新送回，并带上环境差异且不带度量。`candidate_store` 工具以有界的 JSON 把这一生命周期暴露给模型。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

先挂载存储中心、一个后端、域数据形式、文件系统、本库，最后是工具。服务注入 `storageDomain` 与 `fs`；工具插件注入 `tools` 与 `candidateStore`。

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-fs-local'
- name: '@deepseek-ai/dsh-candidate-store'
  config:
    root: !!js dshHomePath('candidate-store')
    activeSkillsDir: !!js dshHomePath('skills')
    activeProjectRoots:
      - !!js dshPath('workspace')
- name: '@deepseek-ai/dsh-candidate-store/tools'
```

`activeSkillsDir` 必须是部署中 `@deepseek-ai/dsh-skill-filesystem` 提供方所扫描的目录。本库写出目录包形式，因此自定义根需要 `customSkillDirs`，而项目根或用户根在提供方默认配置之外无需额外设置。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `root` | 必填 | 草稿正文与证据的绝对根目录，每个候选一个目录。 |
| `activeSkillsDir` | 必填 | `skill-filesystem` 提供方扫描的绝对技能目录。激活时在此写入 `<name>/SKILL.md`。 |
| `staleAfterDays` | `30` | 活跃候选在被标记为过期之前允许的未使用天数。 |
| `deleteAfterDays` | `365` | 已归档候选在可被删除之前允许的未使用天数。 |
| `activeProjectRoots` | `[]` | 部署当前使用的绝对项目根。只有这些项目的候选会朝归档方向被清理。 |
| `toolVersions` | `{}` | 本部署运行的工具版本，会覆盖提案记录的版本。召回时用该映射对比已记录版本。 |

### 服务 API

| 方法 | 约定 |
|---|---|
| `propose(request)` | 写入草稿正文与 `evidence.json`，然后保存一条 `proposed` 记录。记录从不内嵌正文；`bodyPath` 相对于根目录。 |
| `attachMeasurement(candidateId, measurement)` | 保存试验结果或人工批准，盖上附带时间戳，并把记录移到 `measured`。后续附带会替换先前的一条。 |
| `promote(candidateId, reason)` | 激活一个度量对 `reason` 合格的已度量候选。已活跃或已过期的候选原样返回。 |
| `touch(candidateId)` | 记录一次使用，并把过期候选恢复为 `active`。 |
| `sweep(now?, request?)` | 标记过期、归档，并且（仅在 `request.deleteArchived` 时）删除。保存一条清理记录并连同其 id 返回。 |
| `recallRequest(patternId, current?)` | 重新提案该模式最近归档的候选，保存环境差异，并返回召回记录或 `undefined`。 |
| `get(id)` | 从内存读取一条记录。 |
| `list(query)` | 按状态、模式与项目根过滤读取记录，最近一次转换者在前。 |
| `readBody(id)` | 通过 `ctx.fs` 读取一个候选的草稿正文。 |

### 生命周期

候选依次经过 `proposed → measured → active → stale → archived → recalled`，召回会创建一条新的 `proposed` 记录，而不是重新激活已归档记录。`archived` 保留草稿正文与证据，只移除活跃的 `SKILL.md`。`candidate_store` 域以 `per-record` 布局记录候选、清理与召回。

清理在活跃项目的活跃候选 `lastUsedAt` 早于 `staleAfterDays` 后把它标记为过期，并在下一次清理时归档一个已经过期的候选。两次清理是设计上的要求，这样过期状态可被观察到，人可以在产物离开目录前采取行动。删除要求一次传入 `deleteArchived` 的清理、已归档状态、早于 `deleteAfterDays` 的时长，以及一个不再活跃的项目；符合条件但未被请求的候选会报告在 `deleteEligible` 中。

### 新旧顺序

每条记录携带本库在创建时以及每次转换时重新分配的持久 `sequence`，值比上一次大一；值越大越新。凡需要「最近」的记录，都以该序号为排序依据，因为它不依赖时钟分辨率，也不随重启而改变：一次清理会用同一个时钟给每个被归档的候选盖戳，因此 `archivedAt` 无法区分同一次运行中的两次归档，而记录 `id` 是随机的。时间戳仍留在记录上供展示，不用于任何排序。

### 晋升

除非记录携带对请求来源合格的度量，晋升会以 `CANDIDATE_UNMEASURED` 拒绝：一次 `candidateScore` 不低于 `baselineScore` 的试验结果，或一条记录了作者的人工批准。更差的试验会被存下并以 `CANDIDATE_MEASUREMENT_REGRESSED` 拒绝；相反的来源会以 `CANDIDATE_APPROVAL_MISSING` 或 `CANDIDATE_UNMEASURED` 拒绝。`SKILL.md` 先于记录提交写入，因此写入失败会让记录保持 `measured`。本库拒绝覆盖非自己写入的文件，也拒绝其他活跃候选已占用的技能名称。

### 召回

`recallRequest(patternId, current?)` 选取该模式中转换序号最高的已归档候选，因此一次清理归档了多个候选时，会落到该次清理中最后归档的那个，而不是 `id` 排序更高的那个。随后它把验证时记录的环境与当前环境比较。它比较项目根、候选所派生的命令形态，以及记录携带的每一个工具版本。调用方未提供当前项目根时，本库通过文件系统检查它，不再可解析的根会报告为 `null`；命令形态与工具版本来自调用方或配置中的 `toolVersions`。存储的 `brief` 点明发生变化的方面，新记录上的 `recallCount` 统计其链条中的召回次数。

### 错误处理

本库的失败是带稳定代码的 `CandidateStoreError`：`CANDIDATE_INVALID_ARGUMENT`、`CANDIDATE_NOT_FOUND`、`CANDIDATE_STATE`、`CANDIDATE_CLASS_UNSUPPORTED`、`CANDIDATE_NAME_IN_USE`、`CANDIDATE_UNMEASURED`、`CANDIDATE_MEASUREMENT_REGRESSED`、`CANDIDATE_APPROVAL_MISSING`、`CANDIDATE_DRAFT_FAILED`、`CANDIDATE_ACTIVATION_FAILED`、`CANDIDATE_BODY_UNAVAILABLE` 与 `CANDIDATE_RECALL_FAILED`。一次清理把失败的归档或删除收进 `failures`，而不是中断。属于纯调用方错误的非法服务参数（负数列表上限）会抛出 `TypeError`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 服务：提案、度量、晋升、使用、清理、召回与记录查询 |
| `src/artifact.ts` | 草稿正文、证据文件与 `SKILL.md` 的序列化 |
| `src/environment.ts` | 环境记录的差异及其重新验证摘要 |
| `src/spec.ts` | `candidate_store` 域及其记录模式 |
| `src/tools.ts` | `candidate_store` 函数插件及其有界输出 |
| `src/types.ts` | 公开的生命周期、环境、度量与请求类型 |

### 写入顺序

提案在记录之前写入 `body.md` 与 `evidence.json`，并在记录写入失败时移除两者。激活在提交 `active` 状态之前写入 `SKILL.md`；写入失败让记录保持 `measured`，提交失败则移除已写入的文件。归档移除 `SKILL.md` 并提交 `archived`；移除失败让记录保持过期，并由该次清理报告。删除先移除记录，再移除保留的文件，因此无法移除的文件会成为被报告的孤儿，而不是一条正文缺失的记录。

### 召回是一个操作

召回按顺序写入新草稿、提交 `proposed` 记录、把归档记录标记为 `recalled`，并保存召回记录。新记录之后的失败会通过恢复归档记录、移除新记录与草稿来补偿，并报告 `CANDIDATE_RECALL_FAILED`。没有可读归档正文的候选会在任何状态改变之前被拒绝。

### 名称归属

活动目录可能已经存有同名技能，或由人写入，或由中断的激活留下。本库把已有文件与它即将写入的确切内容比较：完全相同的文件被视为自己先前的写入并继续完成，不同的文件则以 `CANDIDATE_NAME_IN_USE` 拒绝晋升。它从不覆盖非自己产生的内容。

-----

<a id="model-experience"></a>
## 模型体验

### `candidate_store` 工具模式

#### 模型看到什么

当组合挂载 `@deepseek-ai/dsh-candidate-store/tools` 时，模型收到一个名为 `candidate_store` 的工具，必填参数 `operation`（`list`、`show`、`propose`、`promote`、`sweep` 或 `recall`）以及该操作的可选字段。描述声明晋升需要度量或人工批准，被召回的候选必须重新度量。生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-candidate-store)记录确切的描述与参数模式。

#### Token 影响

插件挂载期间，每次请求都会通告一份固定的工具定义。生命周期状态、晋升门槛、两次清理的节奏与召回规则只在描述中出现一次，因此调用方不需要第二个工具来了解它们。

#### KV 缓存影响

对固定组合是只追加的：该定义属于稳定的请求前缀，因此挂载或卸载本插件会增删一份工具定义，并使该点之后的重用失效。

### `candidate_store` 工具结果

#### 模型看到什么

一个 JSON 对象：`operation`、`ok` 以及该操作的负载。`list` 携带 `total`、`returned`、`truncated` 与至多 `limit` 条候选行，行内含 `id`、`name`、`klass`、`state`、`patternId`、`recallCount`、`projectRoot` 与 ISO-8601 时间戳。`show` 额外给出完整候选，以及上限 8,000 字符的草稿正文与 `bodyTruncated`。`propose` 与 `promote` 返回候选。`sweep` 返回清理记录。`recall` 返回召回及其存储的差异与摘要，外加新候选。拒绝是 `ok: false` 并带 `code` 与 `message`，而不是失败的工具结果。

#### Token 影响

每个操作都有界：至多 25 行，每个列表至多五条证据条目且每条 120 字符，正文至多 8,000 字符。模型只会为它询问的候选收到完整记录，每一处截断都会被标明。

#### KV 缓存影响

结果追加在它所回答的请求之后。它从不修改先前的请求前缀，因此提供方对既有 token 的缓存重用不受影响。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **本库从不撰写正文。** 每个提案都携带调用方提供的文本；本库写入它、在草稿目录与目录之间移动它，并按请求删除它。它不总结、不改写、不纠正产物，它晋升的 `description` 就是调用方提供的内容。
- **晋升后的产物之所以对模型可见，只是因为某个 skill 加载器扫描了它的目录。** 本库写入 `<activeSkillsDir>/<name>/SKILL.md`；本包中没有任何东西会改动目录。如果部署的 `skill-filesystem` 提供方不扫描该目录，产物会保持不可见，而记录却写着 `active`。
- **度量是一次试验结果或一次人工批准，不存在自动的质量判断。** 本库把试验的候选分与其基线比较，此外只信任一个有名字的人。它无法判断正文是否有用、试验是否度量了正确的东西，或批准是否经过充分考虑。
- **被召回的候选在重新度量之前不可信。** 召回会移除度量，因此晋升会以 `CANDIDATE_UNMEASURED` 拒绝。环境差异描述发生了什么变化；它并不证明产物仍然有效。
- **只有活跃项目的候选会被自动退役。** `projectRoot` 未列在 `activeProjectRoots` 中的候选永远不会被标记过期，因此会一直留在目录里，直到该项目再次被列出。该配置是部署对使用情况的声明；本库无法从目录推断它。
- **本库无法观察技能加载。** `touch` 是 `lastUsedAt` 前进的唯一方式，而本包不挂载任何调用它的消费方。没有这样的消费方时，晋升后的候选从提案时刻开始计时，清理会在模型确实用过它的情况下仍然将其退役。
- **命令形态的漂移只能和调用方的报告一样可靠。** 本库通过文件系统观察项目根，但不执行命令也不读取工具版本，因此它把记录的命令形态与调用方提供的当前形态比较，并把配置的 `toolVersions` 与记录的版本比较。
- **归档需要两次清理。** 第一次把候选标记为过期，第二次才归档。只运行一次清理的部署会留下过期候选，直到下次运行前都没有归档。
- **删除会留下一个空的候选目录。** 文件系统服务没有目录删除操作，因此记录与两个文件都会消失，而 `<root>/<id>/` 仍在。
- **直接对活跃 `SKILL.md` 所做的编辑不会被捕获。** 归档的正文是本库写入的草稿；归档会移除已发布的文件，因此晋升后所做的手工编辑会随之丢失。
- **script 与 note 会被记录，但无法晋升。** 本库只激活技能目录包形式。script 候选连同其类别被保留，并以 `CANDIDATE_CLASS_UNSUPPORTED` 拒绝，其面向项目工具的激活仍属后续工作。
- **每个模式只召回最近归档的那个候选。** 一个模式若有多个已归档候选，只会返回其中一个，因此召回不会在相互竞争的范围之间做选择。选择依据是转换序号，也就是一次清理中最后归档的那个候选。
- **在域到达版本 2 之前写入的记录没有 `sequence`。** 它仍然可读，且 `candidate_store` 域声明兼容版本 1，因此已有的库无需转换即可打开。这类记录排在任何带序号的记录之后，因为它是在任何带序号的转换之前写入的；若有多条这样的记录，则以最后写入时间、再以 `id` 作为定序的最后手段，`id` 只在此处参与排序。
- **描述没有上限，其目录成本是永久的。** 本应为目录条目定价的收益门槛在本包之外；本库保存并发布它收到的任何描述。

### 开发备注

本库拥有一个持久域、一个正文根与一个活动目录，并且不持有任何实时 Session 状态。每次转换都是一次记录写入加上至多一次文件系统操作，因此失败会让记录停在此前状态，或由引发它的清理报告。
