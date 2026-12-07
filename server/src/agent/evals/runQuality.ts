import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runQualityEvalSuite } from './qualityRunner.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const reportsDir = path.join(here, 'reports')
const report = runQualityEvalSuite()
const markdown = [
  '# 音乐客观质量代理基线',
  '',
  '> 由 `npm run eval:quality` 生成。它验证结构健康与描述性指标，不输出审美总分，也不代表音乐“好听”。',
  '',
  '| 指标 | 结果 |',
  '| --- | ---: |',
  `| 案例通过 | ${report.summary.passedCases}/${report.summary.totalCases} |`,
  `| 实现一致率 | ${(report.summary.successRate * 100).toFixed(2)}% |`,
  `| 付费调用 | ${report.summary.paidCallCount} |`,
  '',
  '## 案例',
  '',
  '| ID | 场景 | 诊断 | 指标 | 结果 |',
  '| --- | --- | --- | --- | --- |',
  ...report.cases.map(item =>
    `| ${item.caseId} | ${item.title} | ${item.diagnosticsPassed ? '通过' : '失败'} | ${item.metricsPassed ? '通过' : '失败'} | ${item.passed ? '通过' : '失败'} |`),
  '',
  '## 边界',
  '',
  ...report.limitations.map(item => `- ${item}`),
  '',
].join('\n')

await mkdir(reportsDir, { recursive: true })
await Promise.all([
  writeFile(path.join(reportsDir, 'quality.json'), `${JSON.stringify(report, null, 2)}\n`),
  writeFile(path.join(reportsDir, 'quality.md'), markdown),
])
console.log(`Quality Eval: ${report.summary.passedCases}/${report.summary.totalCases} 通过`)
if (report.summary.passedCases < report.summary.totalCases) process.exitCode = 1
