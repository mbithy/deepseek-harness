# 空闲维护

[English](idle-maintenance.md) | 中文

`@deepseek-ai/dsh-idle-maintenance` 运行维护通道：判断已持久化语料是否出现新的重复工作材料，只有出现时才在进程外扫描。无变更时该通道是免费的：它把持久化列举结果与已持久化的 watermark 比较，在读取任何日志或启动任何子进程之前就结束。真正运行的扫描发生在子进程程序中，因此被解码的 Session 日志——完整挖掘扫描的主要峰值——分配在长命 Host 之外。

Source: [`packages/experimental/idle-maintenance/src/index.ts`](../../packages/experimental/idle-maintenance/src/index.ts)

## 使用本包

先挂载 agent 名册、持有 Session 的持久化后端、带域形式的存储中心，以及子进程提供者，然后挂载本通道。它注入 `agents`、`sessionPersistence`、`storageDomain` 与 `subprocess`。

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
- name: '@deepseek-ai/dsh-subprocess-local'
- name: '@deepseek-ai/dsh-idle-maintenance'
  config:
    enabled: true
    agent: session-of-the-owning-agent
    sessionsRoot: !!js dshHomePath('sessions')
    storageRoot: !!js dshHomePath('storage')
```

出厂状态为 `enabled: false`。未指明属主或任一根目录的通道会让插件加载失败，而不是在每个间隔各失败一次。

### 请求与结果

| 操作 | 返回 |
|---|---|
| `runPass()` | 本次运行的已存储 `PassRecord` |
| `history(limit)` | 已存储的通道历史，开始时间降序，至多最近 20 次 |

通道记录报告四种结果之一——`skipped`、`unchanged`、`reported`、`failed`——并在扫描时带上子进程的运行计数、被拒绝数量与分类后的变更计数。

## 通道

| 步骤 | 决定因素 |
|---|---|
| 属主与空闲 | 配置 Session 的 `Agent.status` 为 `idle`；agent 未加载或正在运行则以 `agent-unknown` 或 `agent-busy` 结束 |
| 材料 | 列举结果的变更令牌与事件计数对比 watermark；无材料以 `no-new-events` 结束，材料低于 `minNewEvents` 以 `below-min-new-events` 结束 |
| 扫描 | 子进程的退出码、期限，以及通过校验的 stdout 摘要 |
| 变更 | 存储摘要中不存在的模式 id，或越过告警线的失败比例 |
| 报告 | 仅在变更分类非空时注入一条通知 |

该通知是一条 form 为 `notice` 的 `Agent.inject` 上下文消息，与 [Schedule](schedule.zh.md) 插件用于变更通告的同一条不唤醒通道。它加入属主的下一步，不开启任何轮次。

## 持久化记录

`idle_maintenance` 域使用 `single` 布局：整个域就是每次通道重写的一份小文档。

| 表 | 键 | 记录 |
|---|---|---|
| `watermark` | `current` | `{ sessions: Record<SessionId, { eventCount: number \| null, revision: string }>, scannedAt }` |
| `digest` | `current` | `{ passId, finishedAt, truncated, rows: GatedPatternRow[] }` |
| `passes` | 通道 id | 每条 `PassRecord`，保留最近 20 次 |

watermark 为每个 Session 保留后端的变更令牌，并在后端报告时保留精确事件计数，因此变更总会被发现，而只有可计数的变更才会对照材料下限度量。摘要是挖掘器表的投影——身份、展示文本、计数、失败比例——绝不是它的第二份副本。

## 子进程协议

子进程打印一个 JSON 对象：挖掘运行的计数、被拒绝的 Session 数量，以及带 `truncated` 标记的提升门槛行。包内子进程挂载 JSONL Session 后端、JSON 存储后端与重复挖掘器，然后只挖掘挖掘器自身 watermark 之后的事件。使用其他后端的部署通过 `scanArgv` 提供自己的子进程；其 stdout 必须满足同一 schema。

## 相关文档

- [重复挖掘](repetition-miner.zh.md) — 本通道所报告的只读挖掘器及其模式表。
- [持久化](persistence.zh.md) — 让变更检查免费的 `SessionPersistence` 接缝及其列举。
- [存储](storage.zh.md) — 持久化记录背后的存储中心与域数据形式。
- [子进程](subprocess.zh.md) — 扫描子进程所经过的启动接缝。
- [调度](schedule.zh.md) — 本通道复用的不唤醒通知通道。
- [核心](core.zh.md) — `status` 即空闲判据的 `Agent` 生命周期。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxidlemaintenance--idlemaintenanceservice"></a>

### `ctx.idleMaintenance` — `IdleMaintenanceService`

The idle maintenance pass.

One `runPass` call is one pass: it serializes on the service, so two callers cannot scan the same corpus twice. A pass reaches the child only when the owner is idle and the corpus holds new material past the watermark — at least `minNewEvents` where the backend reports exact event counts — and it advances the watermark only after the child produced a summary that satisfies the protocol. A failed pass therefore retries on the next interval with the same watermark. The pass never creates or modifies an artifact: its only durable writes are its own `idle_maintenance` records and the notice it injects into the owner's next step.

```ts cordis-catalog
/**
 * Run one pass now.
 *
 * Serialized on the service: a second call starts after the first settles, so
 * two callers cannot scan the same corpus twice. The idle predicate, the
 * material floor, and the wall clock apply exactly as they do for an
 * automatic pass; this method is the manual trigger, so it runs whether or
 * not the interval is enabled.
 *
 * @returns the pass record as stored in the bounded history.
 * @throws when the deployment did not configure the values a pass needs.
 */
async runPass(): Promise<PassRecord>

/**
 * Read the stored pass history, newest start first.
 * @param limit - how many records to return.
 * @returns up to `limit` pass records.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async history(limit: number): Promise<PassRecord[]>
```

Source: [`packages/experimental/idle-maintenance/src/index.ts`](../../packages/experimental/idle-maintenance/src/index.ts)
<!-- END GENERATED cordis-surface -->
