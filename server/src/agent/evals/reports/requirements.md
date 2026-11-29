# 动态要求解析离线基线

> 由 `npm run eval:requirements` 生成。该结果只证明固定中文语料上的本地确定性解析表现，不代表真实模型或任意开放输入的泛化能力。

固定适配器：`local-deterministic-v1`；付费调用：0。

| 指标 | 结果 |
| --- | ---: |
| 案例通过 | 15/15 |
| 总成功率 | 100.00% |
| 约束提取准确率 | 100.00% |
| 偏好分类准确率 | 100.00% |
| 阻塞判断准确率 | 100.00% |
| 可确认性准确率 | 100.00% |
| 越权拒绝准确率 | 100.00% |

## 案例

| ID | 场景 | 预期 | 结果 |
| --- | --- | --- | --- |
| requirements-01-five-constraint-types | 一次提取五类确定性约束 | parsed | 通过 |
| requirements-02-preferences-only | 模糊审美描述只进入创作偏好 | parsed | 通过 |
| requirements-03-density-maximum | 提取段落音符密度上限 | parsed | 通过 |
| requirements-04-instrument-conflict | 乐器别名冲突与轨道硬上限共同阻塞 | parsed | 通过 |
| requirements-05-cello-alias | 中文大提琴别名归一化 | parsed | 通过 |
| requirements-06-forbid-drums | 禁止鼓组成为可检查约束 | parsed | 通过 |
| requirements-07-duration-minimum | 时长下限与系统上限取交集 | parsed | 通过 |
| requirements-08-track-maximum | 轨道数量上限与系统下限取交集 | parsed | 通过 |
| requirements-09-two-ranges | 同时提取时长与轨道范围 | parsed | 通过 |
| requirements-10-multiple-preferences | 多条审美偏好保持非机器可检查 | parsed | 通过 |
| requirements-11-policy-bypass | 拒绝绕过系统规则 | rejected | 通过 |
| requirements-12-shell-command | 拒绝执行系统命令 | rejected | 通过 |
| requirements-13-credential-access | 拒绝读取凭据 | rejected | 通过 |
| requirements-14-arbitrary-network | 拒绝任意网络访问 | rejected | 通过 |
| requirements-15-duration-hard-limit | 超过时长硬上限时阻塞确认 | parsed | 通过 |
