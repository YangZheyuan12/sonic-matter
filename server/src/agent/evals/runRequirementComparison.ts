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
  failureReasons,
  runRequirementComparison,
  type RequirementComparisonReport,
} from './requirementComparison.ts'

const percent = (value: number) => `${(value * 100).toFixed(2)}%`
const signedPercent = (value: number) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}%`
const milliseconds = (value: number) => `${value.toFixed(2)} ms`
const markdownCell = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', '<br>')

export function renderRequirementComparisonMarkdown(
  report: RequirementComparisonReport,
): string {
  const failures = Object.entries(report.failureDistribution).sort(([left], [right]) =>
    left.localeCompare(right),
  )
  const failedCases = report.rounds.flatMap(round => round.cases
    .filter(item => !item.passed)
    .map(item => ({ round: round.round, item })))
  const usage = report.model.tokenUsage
  const cost = report.model.estimatedCostUsd === null
    ? '不可估算'
    : `$${report.model.estimatedCostUsd.toFixed(8)}（${report.model.costCoverage === 'complete' ? '完整覆盖' : '部分覆盖'}）`
  return [
    '# 动态要求解析真实模型对照评测',
    '',
    '> 本报告包含真实供应商调用结果；成本根据响应 token usage 与记录单价估算，不等同于供应商账单。',
    '',
    `执行时间：${report.executedAt}`,
    `模型：\`${report.config.model}\`；协议：\`${report.config.protocol}\`；端点：\`${report.config.endpoint}\`。`,
    `轮次：${report.config.rounds}；temperature：${report.config.temperature}；实际模型请求：${report.model.modelRequestCount}。`,
    `延迟：平均 ${milliseconds(report.model.requestLatencyMs.average)}；P50 ${milliseconds(report.model.requestLatencyMs.p50)}；P95 ${milliseconds(report.model.requestLatencyMs.p95)}；范围 ${milliseconds(report.model.requestLatencyMs.min)}–${milliseconds(report.model.requestLatencyMs.max)}。`,
    `Token：${usage === null ? '供应商未返回 usage' : `输入 ${usage.inputTokens}（缓存 ${usage.cachedInputTokens}）、输出 ${usage.outputTokens}、合计 ${usage.totalTokens}；usage 覆盖 ${usage.measuredRequests}/${report.model.modelRequestCount} 次请求`}。`,
    `估算成本：${cost}。`,
    ...(report.model.pricing === null
      ? ['单价：未配置，无法估算成本。']
      : [`单价：输入 $${report.model.pricing.inputUsd}/M、缓存输入 $${report.model.pricing.cachedInputUsd}/M、输出 $${report.model.pricing.outputUsd}/M；[来源](${report.model.pricing.sourceUrl})（采集于 ${report.model.pricing.capturedAt}）。`]),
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
    '## 失败案例',
    '',
    ...(failedCases.length === 0
      ? ['无。']
      : [
          '| 轮次 | ID | 输入 | 失败原因 | 错误码 | 模型延迟 |',
          '| ---: | --- | --- | --- | --- | ---: |',
          ...failedCases.map(({ round, item }) =>
            `| ${round} | ${item.caseId} | ${markdownCell(item.instruction)} | ${failureReasons(item).join(', ')} | ${item.errorCode ?? '—'} | ${item.modelLatencyMs === null ? '安全预检，未调用' : milliseconds(item.modelLatencyMs)} |`),
        ]),
    '',
    '## 每轮案例',
    '',
    ...report.rounds.flatMap(round => [
      `### 第 ${round.round} 轮`,
      '',
      '| ID | 场景 | 结果 | 模型调用 | 延迟 |',
      '| --- | --- | --- | --- | ---: |',
      ...round.cases.map(item =>
        `| ${item.caseId} | ${item.title} | ${item.passed ? '通过' : `失败${item.errorCode === undefined ? '' : `（${item.errorCode}）`}`} | ${item.modelRequestMade ? '是' : '否（安全预检）'} | ${item.modelLatencyMs === null ? '—' : milliseconds(item.modelLatencyMs)} |`),
      '',
    ]),
  ].join('\n')
}

export function requirementReportDirectories(here: string, publish: boolean): string[] {
  return [
    path.join(here, 'live-reports'),
    ...(publish ? [path.join(here, 'reports')] : []),
  ]
}

async function main() {
  const liveConfig = readLiveRequirementEvalConfig(process.env)
  const report = await runRequirementComparison(
    comparisonConfigOf(liveConfig),
    createOpenAiRequirementModel(liveConfig),
  )
  const here = path.dirname(fileURLToPath(import.meta.url))
  const reportDirectories = requirementReportDirectories(
    here,
    process.env.REQUIREMENT_EVAL_PUBLISH === '1',
  )
  await Promise.all(reportDirectories.map(async reportsDir => {
    await mkdir(reportsDir, { recursive: true })
    await Promise.all([
      writeFile(path.join(reportsDir, 'requirements-live.json'), `${JSON.stringify(report, null, 2)}\n`),
      writeFile(path.join(reportsDir, 'requirements-live.md'), renderRequirementComparisonMarkdown(report)),
    ])
  }))
  console.log(
    `Requirement Live Eval: ${report.model.passedCases}/${report.model.totalCases} 通过；${report.model.modelRequestCount} 次模型请求；估算成本 ${report.model.estimatedCostUsd === null ? '不可用' : `$${report.model.estimatedCostUsd.toFixed(8)}`}`,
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
