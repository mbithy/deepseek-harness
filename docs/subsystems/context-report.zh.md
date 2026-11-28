# 上下文报告

[English](context-report.md) | 中文

`@deepseek-ai/dsh-context-report` 衡量一个 Session 把它的请求上下文花在了哪里。它通过持久化 seam 列出已持久化的 Session，把每个 Session 的持久事件折叠为一份焦点画像，再把这些画像聚合为语料报告。该分析只读：它不追加任何 Session 事件，不声明存储域，也不修改任何已存储日志。

Source: [`packages/experimental/context-report/src/index.ts`](../../packages/experimental/context-report/src/index.ts)

## 使用本包

先挂载已经持有这些 Session 的持久化后端，再挂载报告服务，最后挂载面向模型的工具插件。服务注入 `sessionPersistence`；工具插件注入 `tools` 与 `contextReport`。

```yaml
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-context-report/tools'
```

`ctx.contextReport.analyze(header, events)` 是对所提供事件的纯折叠。`ctx.contextReport.corpus(request)` 列出已存储的 Session，通过 `readColdSessionLog` 读取每个被选中的日志，并把后端或格式拒绝读取的 Session 记录到报告的 `refused` 列表中，而不是中止整次运行。`ctx.contextReport.render(report)` 返回确定性的 Markdown，每个数字旁都带测量标签。

## 测量标签

字节总量、记录计数与 provider token 用量均读取自已记录值或由其推导。组件 token 占比与压缩影子价格来自 token-meter 的固定密度估算器。

| 指标 | 标签 | 来源 |
|---|---|---|
| `requests` | 精确 | 每个 `assistant/message` 或 `assistant/attempt` 一次观测 |
| `contextBytes` | 精确 | 每个被观测请求面的 UTF-8 文本字节 |
| `share.bytes` | 精确 | 最终请求面按组件划分的 UTF-8 文本字节 |
| `share.tokens` | 近似 | 对同样组件使用固定密度估算器 |
| `supersededRuntimeContext` | 精确 | 最后一个之前的运行时上下文快照节点 |
| `toolSurface` | 精确 | 最终 `request/header` 的工具 schema |
| `skillCatalog` | 精确 | 最新技能目录节点的条目 |
| `resultBytes` | 精确 | 已记录的 `tool/result` 与 `tool/ptc-dispatch` 文本 |
| `largestResults` | 精确 | 同样已记录的结果字节，按大小排序 |
| `toolResultCost` | 精确 | 按工具的 `tool/call` 计数与 `tool/result` 字节、结果数与错误数 |
| `waste` | 精确 | 重复调用键、重复读取路径、没有工具调用的步骤 |
| `tokens` | 精确 | provider 用量样本及其四个互斥计数 |
| `compaction.count` | 精确 | `compaction/summary` 与 `compaction/prune` 记录 |
| `compaction.shadowedTokenCount` | 近似 | 已记录的启发式影子价格 |

## 阅读路径

折叠会应用每个事件的 `surfaceOp`：`append` 将投影压入，替换则先剔除被引用的节点再插入新节点。请求观测在每个 `assistant/message` 或 `assistant/attempt` 落定之前对表面做快照，因此落定事件本身不会进入它所回答的请求。subagent 子 Session 只贡献其自身拥有的子事件；语料在折叠前按 `inheritedEventCount` 切分已存储日志，因此引用继承节点的替换会改为追加而不会失败。

## 相关文档

- [持久化](persistence.zh.md) — `SessionPersistence` seam 与 JSONL 后端。
- [Session 查询](session-query.zh.md) — 本分析器使用的冷读助手。
- [工具](tools.zh.md) — 面向模型的插件使用的工具定义与执行管线。
- [Token 计量](token-meter.zh.md) — 近似标签背后的固定密度估算器。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontextreport--contextreportservice"></a>

### `ctx.contextReport` — `ContextReportService`

Read-only corpus analyzer for persisted Sessions.

The service never writes: ContextReportService.analyze is a pure fold, and ContextReportService.corpus only lists and reads stored logs through `ctx.sessionPersistence`. A Session whose backend or format refuses a read is reported in the corpus as refused instead of aborting the whole run.

```ts cordis-catalog
/**
 * Fold one Session's events into its focus profile.
 *
 * The caller passes exactly the events to analyze: a subagent child's inherited
 * prefix is excluded by slicing at the stored inherited event count.
 *
 * @param header - stored Session header supplying identity, creation time, and delegation depth.
 * @param events - durable events in seq order.
 * @returns the Session focus profile with a measurement label per metric.
 */
analyze(header: SessionHeader, events: readonly SessionEvent[]): SessionFocusProfile

/**
 * Analyze the persisted corpus.
 *
 * `limit` selects the most recently created Sessions after the subagent
 * selector applies. A listed Session that the backend or format refuses to
 * read is recorded in `refused`; the remaining Sessions still produce a report.
 *
 * @param request - optional Session bound and subagent selector.
 * @returns the corpus report, including per-Session profiles and per-depth aggregates.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async corpus(request: CorpusRequest = {}): Promise<CorpusReport>

/**
 * Render one corpus report as deterministic Markdown.
 * @param report - the report to render.
 * @returns Markdown text with one measurement label beside every number.
 */
render(report: CorpusReport): string
```

Types: [SessionEvent](session.zh.md) · [SessionHeader](persistence.zh.md)

Source: [`packages/experimental/context-report/src/index.ts`](../../packages/experimental/context-report/src/index.ts)
<!-- END GENERATED cordis-surface -->
