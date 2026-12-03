# 音乐客观质量代理基线

> 由 `npm run eval:quality` 生成。它验证结构健康与描述性指标，不输出审美总分，也不代表音乐“好听”。

| 指标 | 结果 |
| --- | ---: |
| 案例通过 | 8/8 |
| 实现一致率 | 100.00% |
| 付费调用 | 0 |

## 案例

| ID | 场景 | 诊断 | 指标 | 结果 |
| --- | --- | --- | --- | --- |
| quality-01-monophonic-clean | 单旋律结构健康 | 通过 | 通过 | 通过 |
| quality-02-chord-polyphony | 和弦复音描述 | 通过 | 通过 | 通过 |
| quality-03-same-pitch-overlap | 同音高重叠 | 通过 | 通过 | 通过 |
| quality-04-note-outside | 音符超出工程 | 通过 | 通过 | 通过 |
| quality-05-empty-track | 启用的空 MIDI 轨 | 通过 | 通过 | 通过 |
| quality-06-muted-track | 静音轨不误报为空轨 | 通过 | 通过 | 通过 |
| quality-07-flat-velocity | 力度完全一致需人工复核 | 通过 | 通过 | 通过 |
| quality-08-audio-and-midi | 混合轨统计 | 通过 | 通过 | 通过 |

## 边界

- 该基线验证客观代理指标的实现，不衡量旋律、和声、情绪表达或游戏场景适配。
- 主观质量需要后续盲听协议、人类评分与场景内 A/B。
