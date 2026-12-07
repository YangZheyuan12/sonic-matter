# Audio Director Agent：当前架构与状态机

这份文档描述当前已经落地的实现。Day 1 的历史基线仍保留在 [`00-current-architecture.md`](00-current-architecture.md)，不要把两者混为一谈。自然语言动态约束的解析、确认和 Run 接线见 [`requirement-protocol.md`](requirement-protocol.md)。

## 为什么这样设计

- **问题**：自然语言音乐需求含糊，而直接生成不可编辑音频无法解释“改了什么”，也很难验证时长、轨道和音符约束。
- **决策**：Agent 只操作结构化 `Project` 快照；执行前检查指令，只能调用注册表中的白名单工具，执行后由确定性评估器验收，候选结果必须经过人工审批。
- **证据**：每个 Run 都有状态、Trace、源快照与候选快照；固定离线 Eval 覆盖创建、修改、约束、冲突和提示词注入，并输出机器可读结果。
- **取舍**：修订次数和工具预算有上限，系统会放弃一部分“继续试也许能成功”的机会，以换取可预测的时间、成本和失败方式。

## 系统架构

```mermaid
flowchart LR
    U[用户 / React 工作室] -->|自然语言 + Project 快照| Q[Requirement Parser]
    Q -->|约束草案 + 偏好 + 冲突| H{人工确认}
    H -->|已确认约束| API[Agent Run HTTP API]
    API --> S[指令安全与约束检查]
    S --> P[Planner]
    P --> R[状态机 Runner]
    R --> T[白名单 Tool Registry]
    T -->|6 个工程工具| C[候选 Project 快照]
    C --> E[确定性 Evaluator]
    E -->|未通过且预算允许| V[有界 Revision]
    V --> R
    E -->|通过| A[awaiting_approval]
    A -->|批准| H[写入前端 History]
    A -->|拒绝| X[保留原工程]
    R --> TR[Trace / Run Store / 结构化日志]
    E --> TR
    API --> TR
    TR -->|租约过期，最多恢复 1 次| P
```

这里最重要的数据边界是：工具在候选快照上工作，当前工程不会因为 Agent 运行而直接改变。只有 `awaiting_approval` 状态下用户明确批准，前端才把候选工程写入 History；拒绝、冲突、安全拦截和执行失败都保留原工程。

| 组件 | 单一职责 | 可检查证据 |
| --- | --- | --- |
| Requirement Parser | 拆分可检查约束、创作偏好和阻塞冲突 | 确认记录与解析来源 |
| 指令安全与约束检查 | 在工具执行前拒绝注入和相互冲突的约束 | `unsafe_instruction` / `conflicting_constraints` |
| Planner | 把意图变成有限工具步骤 | Trace 中的计划与 Tool Call |
| Tool Registry | 暴露 6 个工程级白名单工具并校验参数 | 工具名、状态、输入摘要 |
| Evaluator | 用确定性断言检查结构、约束和可导出性 | Evaluation 结果与失败原因 |
| Revision | 只根据评估反馈进行有限次纠正 | 修订次数与前后 Trace |
| Review / Approval | 展示差异，把最终写入权留给用户 | `approval_granted` / `approval_rejected` |

## Run 状态机

```mermaid
stateDiagram-v2
    [*] --> planning
    planning --> executing: plan_completed
    executing --> validating: execution_completed
    validating --> awaiting_approval: validation_passed
    validating --> revising: validation_failed
    revising --> executing: revision_completed
    awaiting_approval --> completed: approval_granted
    awaiting_approval --> canceled: approval_rejected
    planning --> failed: run_failed
    executing --> failed: run_failed
    validating --> failed: run_failed
    revising --> failed: run_failed
    awaiting_approval --> failed: run_failed
    planning --> canceled: run_canceled
    executing --> canceled: run_canceled
    validating --> canceled: run_canceled
    revising --> canceled: run_canceled
    awaiting_approval --> canceled: run_canceled
    completed --> [*]
    failed --> [*]
    canceled --> [*]
```

`completed`、`failed`、`canceled` 是不可再迁移的终态。运行通过验证并不等于已经修改工程：它先停在 `awaiting_approval`，这是 Agent 自主执行与用户最终控制之间的硬边界。

## 服务重启恢复

活动 Run 在 SQLite 中保存 `execution_owner`、`lease_expires_at`、`recovery_attempts` 和恢复策略。进程运行时每隔约三分之一租约周期续租；新进程只原子接管租约已过期的 `planning`、`executing`、`validating`、`revising` Run。`awaiting_approval` 已有完整候选工程，不需要重新执行；三个终态也不会复活。

恢复不从某个工具调用中间继续。候选工程在执行过程中位于内存，Trace 摘要不足以重建完整状态，因此系统会把未完成 Step / Tool Call 标记为 `canceled`，清除未确认候选，从持久化 `sourceProject` 重新进入 `planning`。这在当前工具集上是安全的，因为所有工具只修改候选快照，用户批准前没有外部工程写入。每个 Run 最多自动恢复一次；再次中断返回 `recovery_limit_reached`。

模型连接只持久化非敏感的地址、模型名和协议。浏览器临时 API Key 绝不写入数据库，因此依赖临时 Key 的 Run 在重启后返回 `recovery_credentials_unavailable`，要求用户重新发起，不能偷偷改用另一个模型。当前租约实现面向单机或共享 SQLite 的少量进程，不宣称是分布式任务队列。

## 为什么不使用多 Agent

当前任务只有一个共享的 `Project` 状态，规划、工具执行与确定性验收也都有清晰接口，并不存在必须由多个自治角色并行探索的子问题。多 Agent 会额外引入：候选快照同步、角色意见仲裁、更多模型调用与更长延迟，而且现有 Eval 没有证明这些成本能换来更高成功率。

因此当前选择“单 Agent + Tool Registry + Evaluator + 有界 Revision”。将来只有在出现可独立评测、可并行且确实提高指标的角色（例如编曲与混音分离）时，才考虑拆分，并用同一套 Eval 做前后对照。

## 如何复现证据

在仓库根目录运行：

```powershell
npm run eval:agent
npm run eval:quality
npm run eval:security
npm run verify
```

第一条命令会同时更新根 README 的指标区块、[完整 Eval 报告](../../server/src/agent/evals/reports/README.md)和[机器可读基线](../../server/src/agent/evals/reports/baseline.json)；第二条命令验证 8 个[客观音乐质量代理案例](../../server/src/agent/evals/reports/quality.md)；第三条命令运行 24 个攻击变体与 8 个正常近似输入，更新[安全基线](../../server/src/agent/evals/reports/security.md)；最后一条命令验证类型、代码规范、测试和构建。主观评价使用独立的盲化准备与私有解盲报告命令，原始响应不进入仓库。资源与权限边界见 [`security.md`](security.md)，质量评价边界见 [`music-quality.md`](music-quality.md)。
