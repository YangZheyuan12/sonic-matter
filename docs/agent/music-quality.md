# 音乐质量评价边界与客观代理指标

## 结论

当前系统可以稳定诊断结构健康与若干描述性音乐指标，但不能仅凭 Project JSON 判断音乐是否“好听”。因此质量模块不生成审美总分，也不直接替代用户审批。它的作用是把试听前就能发现的问题提前暴露，并为后续盲听实验保存可复现的工程侧特征。

运行方式：

```powershell
npm run eval:quality
```

命令运行 8 个固定离线案例，并更新 [`quality.md`](../../server/src/agent/evals/reports/quality.md) 与 [`quality.json`](../../server/src/agent/evals/reports/quality.json)。它不调用模型或音频供应商。

## 当前计算的指标

| 指标 | 含义 | 使用方式 |
| --- | --- | --- |
| 可听音符数、起音密度 | 未静音且力度大于 0 的 MIDI 音符数量及每秒起音数 | 描述事件密度，不规定越密越好 |
| 活跃覆盖率 | 工程时长内至少一个可听音符发声的时间比例 | 发现结构极空或极满的候选，仍需结合场景判断 |
| 峰值复音 | 同时发声的最大 MIDI 音符数 | 描述和弦与织体复杂度 |
| 音域 | 最低、最高音高及半音跨度 | 支持人工检查乐器适配和注册区间 |
| 力度均值与标准差 | 可听音符的力度分布 | 完全相同时给出信息提示，不判定失败 |
| 音符越界 | 音符尾部超过工程时长 | 提示导出截断风险 |
| 同音高重叠 | 同一轨道同一音高的音符发生时间重叠 | 提示 MIDI Note Off 可能提前截断 |
| 静音 MIDI 轨 | 启用但没有可听音符的轨道 | 提示空轨、零力度或生成遗漏 |

所有时间指标会按工程时长裁剪；同一时刻的 Note Off 先于 Note On 处理，不会把首尾相接的音符错误计为复音。

## 为什么不输出 0–100 分

旋律是否有记忆点、和声是否贴合情绪、循环是否耐听、音色是否适合游戏场景，都不能从当前结构字段可靠推出。随意给这些维度加权只会产生看似精确的数字，并诱导 Agent 优化错误目标。

当前报告因此只包含两类结果：

- `warning`：明确的结构或导出风险，需要复核；
- `info`：描述性现象，例如力度完全一致，可能是风格选择，也可能需要调整。

`status: review` 只表示存在结构警告，不表示音乐审美失败；`status: clear` 也不表示音乐一定好听。

## 主观质量盲听工具链

若要回答“Agent 版本是否更适合独立游戏制作”，需要人工盲听，而不是继续堆规则。仓库已提供盲化准备与报告命令，但没有提交或伪造任何真实参与者成绩。

先复制 [`listening-study.example.json`](listening-study.example.json)，替换场景与本地 WAV、MP3 或 OGG 路径。候选音频应使用相同时长与响度标准。然后执行：

```powershell
npm run study:listening:prepare -- --definition docs/agent/my-study.json --output server/src/agent/evals/listening-packs/run-01
```

命令生成：

- `public/manifest.json` 与 `public/assets/`：可交给参与者，素材使用不透明 ID，A/B 顺序按私有随机种子固定；
- `private/condition-key.json`：包含条件映射，只能由实验负责人保存，绝不能放进静态服务器目录。

评分 JSON 使用清单中的 `studyId`、`trialId` 和 `stimulusId`，每位参与者只能使用一个不含姓名、邮箱等个人信息的伪匿名 `evaluatorId`。每个样本必须完整填写全部 1–5 分维度，并选择该试次偏好的样本或 `tie`。汇总命令为：

```powershell
npm run study:listening:report -- --manifest <public/manifest.json> --key <private/condition-key.json> --responses <responses.json> --output server/src/agent/evals/listening-results/run-01 --minimum 10
```

音频包、条件 key、原始响应和真实报告目录均已加入 `.gitignore`。默认预注册最少 10 位评审；不足时报告状态只能是 `insufficient_data`。达到人数后状态为 `ready`，也只表示数据完整，不能自动宣称统计显著或可推广。

实验流程应满足：

1. 固定游戏 Brief、工程时长、响度归一化和试听设备要求；
2. 对候选隐藏模型、版本和生成方式，随机播放顺序；
3. 盲听分别评价场景适配、旋律辨识度、循环耐听度与层次清晰度；编辑可用性另做工程编辑任务，不能只听音频判断；
4. 每个维度使用清晰锚点的 5 级量表，并保留自由文本理由；
5. 至少报告样本数、评分分布、评审一致性和失败案例，不只报告平均分；
6. 将人工评分与本页客观指标并列分析，但不把相关性误写成因果关系。

在收集真实评分前，简历和面试中应表述为“已建立客观质量代理基线与可执行的盲听工具链”，不能表述为“证明 Agent 音乐更好听”。也不能表述为“实现自动审美评分”。
