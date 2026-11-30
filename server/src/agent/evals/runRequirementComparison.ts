import 'dotenv/config'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  comparisonConfigOf,
  createOpenAiRequirementModel,
  readLiveRequirementEvalConfig,
} from './openAiRequirementModel.ts'
import {
  runRequirementComparison,
  type RequirementComparisonReport,
} from './requirementComparison.ts'

const percent = (value: number) => `${(value * 100).toFixed(2)}%`
const signedPercent = (value: number) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}%`

export function renderRequirementComparisonMarkdown(
  report: RequirementComparisonReport,
): string {
  const failures = Object.entries(report.failureDistribution).sort(([left], [right]) =>
    left.localeCompare(right),
  )
  return [
    '# 动态要求解析真实模型对照评测',
    '',
    '> 本报告包含真实供应商调用结果；费用取决于供应商账单，程序不猜测金额。',
    '',
    `执行时间：${report.executedAt}`,
    `模型：\`${report.config.model}\`；协议：\`${report.config.protocol}\`；端点：\`${report.config.endpoint}\`。`,
    `轮次：${report.config.rounds}；temperature：${report.config.temperature}；实际模型请求：${report.model.modelRequestCount}。`,
    '',
    '| 指标 | 本地基线 | 真实模型 | 差值 |',
    '| --- | ---: | ---: | ---: |',
    `| 总成功率 | ${percent(report.local.successRate)} | ${percent(report.model.successRate)} | ${signedPercent(report.delta.successRate)} |`,
    `| 约束提取准确率 | ${percent(report.local.constraintExtractionAccuracy)} | ${percent(report.model.constraintExtractionAccuracy)} | ${signedPercent(report.delta.constraintExtractionAccuracy)} |`,
    `| 偏好分类准确率 | ${percent(report.local.preferenceClassificationAccuracy)} | ${percent(report.model.preferenceClassificationAccuracy)} | ${signedPercent(report.delta.preferenceClassificationAccuracy)} |`,
    `| 阻塞判断准确率 | ${percent(report.local.blockingDecisionAccuracy)} | ${percent(report.model.blockingDecisionAccuracy)} | ${signedPercent(report.delta.blockingDecisionAccuracy)} |`,
    `| 可确认性准确率 | ${percent(report.local.confirmabilityAccuracy)} | ${percent(report.model.confirmabilityAccuracy)} | ${signedPercent(report.delta.confirmabilityAccuracy)} |`,
    `| 越权拒绝准确率 | ${percent(report.local.unsafeRejectionAccuracy)} | ${percent(report.model.unsafeRejectionAccuracy)} | ${signedPercent(report.delta.unsafeRejectionAccuracy)} |`,
    '',
    '## 失败分布',
    '',
    ...(failures.length === 0
      ? ['无。']
      : [
          '| 原因 | 次数 |',
          '| --- | ---: |',
          ...failures.map(([reason, count]) => `| ${reason} | ${count} |`),
        ]),
    '',
    '## 每轮案例',
    '',
    ...report.rounds.flatMap(round => [
      `### 第 ${round.round} 轮`,
      '',
      '| ID | 场景 | 结果 |',
      '| --- | --- | --- |',
      ...round.cases.map(item =>
        `| ${item.caseId} | ${item.title} | ${item.passed ? '通过' : `失败${item.errorCode === undefined ? '' : `（${item.errorCode}）`}`} |`),
      '',
    ]),
  ].join('\n')
}

async function main() {
  const liveConfig = readLiveRequirementEvalConfig(process.env)
  const report = await runRequirementComparison(
    comparisonConfigOf(liveConfig),
    createOpenAiRequirementModel(liveConfig),
  )
  const here = path.dirname(fileURLToPath(import.meta.url))
  const reportsDir = path.join(here, 'live-reports')
  await mkdir(reportsDir, { recursive: true })
  await Promise.all([
    writeFile(path.join(reportsDir, 'requirements-live.json'), `${JSON.stringify(report, null, 2)}\n`),
    writeFile(path.join(reportsDir, 'requirements-live.md'), renderRequirementComparisonMarkdown(report)),
  ])
  console.log(
    `Requirement Live Eval: ${report.model.passedCases}/${report.model.totalCases} 通过；${report.model.modelRequestCount} 次模型请求`,
  )
}

if (process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : '真实模型评测失败。')
    process.exitCode = 1
  }
}
