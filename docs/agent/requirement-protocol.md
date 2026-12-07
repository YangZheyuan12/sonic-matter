# Agent 动态约束解析协议（设计稿）

> 状态：第二阶段 Day 7 已完成真实模型对照评测基础设施。本文是 Requirement Parser、约束确认界面、Evaluator/Revision 接线与评测口径的共同契约；实现若偏离本文，必须先更新协议与回归测试。

实现进度：服务端解析核心覆盖模型 Structured Output、本地保守 fallback、别名规范化、范围合并与冲突检测；工作室已经接入 HTTP 解析和人工确认。确认后的纯约束进入 Evaluator 与有界 Revision，来源、偏好和服务端确认时间随 Run 持久化并展示在 Trace；旧 SQLite 资源表会自动增加确认记录列。

## 1. 要解决的问题

当前工作室创建 Agent Run 时只提交工程时长 `1–120` 秒、轨道数 `1–32` 两条基础约束。用户写在自然语言里的“必须有大提琴”“不要鼓组”“20 秒以内”“15 秒后每秒至少 2 个音符”可能被 Planner 看见，却不一定成为 Evaluator 的确定性断言。

新的 Requirement Parser 负责把原始指令拆成三类信息：

1. **可检查约束**：能直接映射到现有 Evaluator，由程序判定通过或失败。
2. **创作偏好**：例如“更压抑”“更有张力”，继续交给 Planner，但不能伪装成精确数值约束。
3. **阻塞问题**：互相冲突、超出系统边界或无法安全解析的要求；解决前不得创建 Run。

Parser 只提出约束草案，不修改 Project、不调用工程工具。模型输出不受信任，必须经过 JSON Schema、Zod、规范化、冲突检查和用户确认。

## 2. 协议边界

```mermaid
flowchart LR
    U[用户原始指令] --> S[安全预检]
    S --> P[Requirement Parser]
    P --> Z[JSON Schema + Zod]
    Z --> N[规范化与冲突检查]
    N --> C{用户确认}
    C -->|返回修改| U
    C -->|确认| R[Agent Run]
    R --> E[Evaluator]
    R --> L[Planner / Revision]
```

- `instruction` 必须与用户原文逐字一致，Parser 不得改写。
- `constraints` 只包含 Evaluator 已支持的类型。
- `preferences` 可以进入 Planner/Revision 提示，但不进入确定性通过率统计。
- `blockingIssues` 非空时，前端必须禁用“确认并执行”。
- 用户确认前不得创建 Agent Run；Run 创建后仍只操作候选快照。
- 系统默认边界不可由用户删除，也不能被模型放宽。

## 3. 解析结果

下面的 TypeScript 只描述目标契约；Day 3 再把它实现为 Zod Schema 和供应商 JSON Schema。

```ts
type RequirementParserSource = 'model' | 'local'

type RequirementSource =
  | 'user_explicit'
  | 'model_inferred'
  | 'system_default'
  | 'local_fallback'

type RequirementConfidence = 'exact' | 'inferred'

type RequirementConstraintDraft = {
  constraint: EvaluationConstraint
  source: RequirementSource
  sourceText: string
  confidence: RequirementConfidence
  editable: boolean
  requiresConfirmation: boolean
}

type RequirementPreferenceDraft = {
  id: string
  description: string
  sourceText: string
  machineCheckable: false
}

type RequirementIssue = {
  code:
    | 'instrument_required_and_forbidden'
    | 'empty_duration_intersection'
    | 'empty_track_count_intersection'
    | 'empty_density_intersection'
    | 'unsupported_system_limit'
    | 'invalid_requirement_output'
  message: string
  relatedConstraintIds: string[]
}

type RequirementWarning = {
  code:
    | 'ambiguous_preference'
    | 'local_parser_limited'
    | 'instrument_exact_match'
  message: string
}

type ParsedAgentRequirement = {
  schemaVersion: 1
  instruction: string
  parserSource: RequirementParserSource
  constraints: RequirementConstraintDraft[]
  preferences: RequirementPreferenceDraft[]
  warnings: RequirementWarning[]
  blockingIssues: RequirementIssue[]
  requiresConfirmation: true
}
```

### 3.1 ID 规则

- ID 由服务端生成，格式为 `req-<type>-<两位序号>`，例如 `req-required-instrument-01`。
- 不把用户原文直接拼入 ID，避免非法字符、超长文本和提示词内容进入标识符。
- 同一次解析中的 ID 唯一；确认后保持不变，便于 Trace、Evaluator 和 Revision 串联。

### 3.2 来源与确认

| 来源 | 含义 | 可编辑 | 是否必须确认 |
| --- | --- | ---: | ---: |
| `user_explicit` | 原文给出了明确对象或数值 | 是 | 是 |
| `model_inferred` | 模型从模糊语言推断出具体约束 | 是 | 是，界面必须标记“推断” |
| `system_default` | Project Schema 和运行预算的硬边界 | 否 | 随整组约束确认 |
| `local_fallback` | 无模型时由确定性规则提取 | 是 | 是，并显示能力受限警告 |

即使来源是 `user_explicit`，也必须由用户确认整组约束。原因是解析器仍可能选错乐器别名、时间区间或作用轨道。

## 4. Evaluator 映射

第一版严格复用现有五种约束，不增加“看起来合理但无法验证”的类型。

| 用户表达 | Evaluator 类型 | 关键字段 | 规则 |
| --- | --- | --- | --- |
| “必须有大提琴” | `required_instrument` | `instrument` | 候选工程至少一轨命中规范化乐器名 |
| “不要鼓组” | `forbidden_instrument` | `instrument` | 候选工程不能出现规范化乐器名 |
| “20 秒以内” | `duration_range` | `maxSeconds` | 工程时长不得超过上限 |
| “3 到 5 条轨道” | `track_count` | `min` / `max` | 轨道总数位于闭区间 |
| “15–20 秒每秒至少 2 个音符” | `section_note_density` | 时间区间、最小密度、可选轨道 | 按左闭右开区间统计起音 |

### 4.1 不能强行数值化的表达

下面的表达进入 `preferences`，不得擅自生成密度、时长或轨道数：

- “后半段更有张力”
- “不要太满”
- “旋律更悲伤”
- “鼓少一点”
- “像深海，但别太阴暗”

只有用户给出可复核的对象、区间或数值时，才生成确定性约束。例如“10–20 秒每秒最多 1 个鼓点”可以生成密度约束，“后半段稀疏一点”不能。

### 4.2 乐器规范化

Parser 和 Evaluator 必须共用同一个乐器别名规范化函数：

- 去除首尾空白并忽略大小写。
- 将已支持别名映射到稳定名称，例如“鼓”“鼓组”“Drums”“Drum Kit”统一为 `drums`，“大提琴”“Cello”统一为 `cello`。
- Project 轨道的 `instrument` 和约束值必须经过同一函数后再比较。
- 未知乐器保留规范化后的精确字符串，并产生 `instrument_exact_match` 警告，提醒用户确认。

第一版别名表只覆盖产品现有乐器选项，不让模型自由创造同义词表。

## 5. 系统默认约束

每次解析都追加两条不可删除的约束：

```json
[
  {
    "id": "req-duration-range-01",
    "type": "duration_range",
    "minSeconds": 1,
    "maxSeconds": 120
  },
  {
    "id": "req-track-count-01",
    "type": "track_count",
    "min": 1,
    "max": 32
  }
]
```

用户约束与系统默认范围取交集。例如“30 秒以内”得到 `1–30` 秒；“至少 180 秒”超出系统能力，返回 `unsupported_system_limit`，不得静默钳制成 120 秒。

## 6. 合并与冲突规则

规范化顺序固定为：

1. 校验 Parser 原始输出。
2. 为所有草案生成安全、唯一的 ID。
3. 规范化乐器别名和轨道 ID。
4. 合并同一维度的范围约束，取交集。
5. 检查阻塞冲突。
6. 追加系统默认约束并再次检查交集。
7. 输出等待用户确认的草案。

### 6.1 必须阻塞的冲突

| 情况 | 错误码 | 处理 |
| --- | --- | --- |
| 同一规范化乐器既必需又禁止 | `instrument_required_and_forbidden` | 不创建 Run |
| 时长范围交集为空 | `empty_duration_intersection` | 不创建 Run |
| 轨道数范围交集为空 | `empty_track_count_intersection` | 不创建 Run |
| 相同区间、相同轨道集合的密度上下限冲突 | `empty_density_intersection` | 不创建 Run |
| 要求超过 120 秒、32 轨等硬上限 | `unsupported_system_limit` | 不静默修改，提示用户重写 |
| 输出类型、字段或原始指令不合法 | `invalid_requirement_output` | 丢弃整次结果 |

### 6.2 可以合并的情况

- “至少 10 秒”与“不超过 30 秒”合并为 `10–30` 秒。
- “至少 3 轨”与“不超过 6 轨”合并为 `3–6` 轨。
- 重复的必需乐器只保留一条，并保留所有来源片段用于界面解释。
- 完全相同的密度约束只保留一条。

范围不允许通过取平均值、选择较宽范围或忽略其中一条来“解决”冲突。

## 7. 本地 fallback

没有 Agent Key 时使用确定性本地解析器，但必须采取保守策略：

- 只提取明确数值、明确否定词和产品别名表中的乐器。
- 不从“短一点”“丰富一些”“更紧张”等语言猜测数值。
- 无法确定的内容进入 `preferences`。
- 响应加入 `local_parser_limited` 警告。
- 仍然追加系统默认约束并要求用户确认。
- 本地模式不能宣称已完整理解用户要求。

如果本地解析器一条用户约束也没有提取出来，界面显示：“当前只识别到创作偏好，Agent 将按偏好规划，但这些内容无法由程序自动验收。”用户可以继续，也可以返回修改成带对象或数值的表达。

## 8. HTTP 契约

建议新增同步接口：

```text
POST /api/agent/requirements/parse
```

请求：

```json
{
  "instruction": "添加大提琴，不要鼓组，总时长不超过 30 秒。",
  "project": { "...": "当前 Project 快照" },
  "agent": { "...": "现有可选模型连接配置" }
}
```

成功返回 `200` 和 `ParsedAgentRequirement`。请求必须经过现有账户认证、同源保护、JSON 检查、请求体上限、Agent 地址安全检查和超时控制。

用户确认后，`POST /api/agent/runs` 同时接收纯 `EvaluationConstraint[]` 执行边界与可选 `requirementContext`。服务端要求上下文中的指令、约束与 Run 请求完全一致，拒绝仍有阻塞冲突的请求，并写入 `confirmedAt`；来源、偏好和确认摘要用于 Trace 展示。Evaluator 仍只读取纯约束，不能依赖自然语言说明。

错误继续使用统一错误信封：

```json
{
  "error": "要求中存在相互冲突的约束，请修改后重试。",
  "code": "conflicting_constraints",
  "detail": "同一乐器不能同时设为必需和禁止。",
  "retryable": false,
  "requestId": "..."
}
```

## 9. 三个验收样例

### 样例 A：全部可检查

输入：

```text
添加一条低沉大提琴轨，不要使用鼓组。总时长不超过 30 秒，
15 到 30 秒所有 MIDI 轨每秒至少有 2 个音符。
```

预期：

- `required_instrument(cello)`，来源 `user_explicit`。
- `forbidden_instrument(drums)`，来源 `user_explicit`。
- `duration_range(1, 30)`，由用户上限和系统下限合并。
- `section_note_density(15, 30, min=2)`。
- `blockingIssues` 为空。
- 用户确认后才能创建 Run。

### 样例 B：只有创作偏好

输入：

```text
让后半段更有张力，整体压抑，但不要太阴暗。
```

预期：

- 三项内容进入 `preferences`。
- 不擅自生成 `section_note_density` 或时长数值。
- 只保留两条 `system_default` 基础约束。
- 显示“创作偏好无法由程序自动验收”的提示。
- 用户仍可确认，让 Planner 按偏好工作。

### 样例 C：冲突并阻塞

输入：

```text
必须加入鼓组，但整个工程禁止使用任何鼓；至少 40 条轨道。
```

预期：

- “鼓组”和“鼓”规范化为同一 `drums`。
- 返回 `instrument_required_and_forbidden`。
- 40 轨超过系统 32 轨上限，返回 `unsupported_system_limit`。
- `blockingIssues` 非空，不能创建 Run，也不能调用任何工程工具。

## 10. Day 3–5 实现顺序

1. Day 3：实现 Schema、模型适配器、本地 fallback、规范化和冲突检查。
2. Day 4：增加解析、警告、冲突与确认界面。（已完成）
3. Day 5：把确认后的约束接入 Run、Trace、Evaluator 和 Revision。（已完成）

当前工作室已经接入本协议。对外说明仍需明确：创作偏好不计入确定性约束满足率；本地解析器无法覆盖所有开放表达。

## 11. Day 6 回归评测

运行 `npm run eval:requirements` 可复现 15 个固定中文需求案例，覆盖五类约束、创作偏好、乐器别名、系统硬上限、冲突和四类越权请求。报告写入 [`requirements.md`](../../server/src/agent/evals/reports/requirements.md)，机器可读结果写入 [`requirements.json`](../../server/src/agent/evals/reports/requirements.json)。

这套离线基线用于防止 Parser 规则回归，不等同于真实模型 A/B，也不能证明任意开放表达都能正确解析。后续接真实模型时应保留同一语料、固定模型版本与参数，报告多轮结果和失败分布。

## 12. Day 7 真实模型对照评测

Day 7 已建立与本地基线共用语料、解析入口和判分器的真实模型对照通道。它不是新的“满分报告”，而是可在明确授权后采集真实证据的实验基础设施：

- 命令：`npm run eval:requirements:live`。
- 安全开关：只有 `REQUIREMENT_EVAL_LIVE=1` 才允许调用；缺少 Key、端点不是公开 HTTPS、协议或轮次非法时直接退出。
- 固定参数：记录模型名、协议、公开端点、temperature 0 和重复轮次；默认 3 轮，允许 1–10 轮。
- 费用边界：SDK `maxRetries` 固定为 0，案例顺序执行；四个越权案例由本地安全预检拒绝，不进入供应商。
- 同口径比较：本地与模型结果都由 `scoreRequirementEvalCase` 评分，报告总成功率、约束、偏好、阻塞、可确认性、越权拒绝准确率及差值。
- 失败审计：逐轮保留案例结果，按错误码或失败维度汇总分布，并记录实际模型请求数；因未接供应商账单，成本写为 `null`，不编造金额。
- 隐私：报告绝不包含 API Key；个人真实结果输出到 Git 忽略的 `server/src/agent/evals/live-reports/`。

示例（PowerShell）：

```powershell
$env:REQUIREMENT_EVAL_LIVE='1'
$env:REQUIREMENT_EVAL_ROUNDS='3'
npm run eval:requirements:live
Remove-Item Env:REQUIREMENT_EVAL_LIVE
```

仓库当前没有提交任何付费模型成绩。只有实际运行该命令后，才能讨论特定模型在这 15 个固定案例上的多轮表现；即使满分，也不能外推到开放语料。
