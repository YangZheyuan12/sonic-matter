import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runRequirementEvalSuite } from './requirementRunner.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const reportsDir = path.join(here, 'reports')
const report = await runRequirementEvalSuite()
const percent = (value: number) => `${(value * 100).toFixed(2)}%`
const markdown = [
  '# 动态要求解析离线基线',
  '',
  '> 由 `npm run eval:requirements` 生成。该结果只证明固定中文语料上的本地确定性解析表现，不代表真实模型或任意开放输入的泛化能力。',
  '',
  `固定适配器：\`${report.adapter}\`；付费调用：${report.summary.paidCallCount}。`,
  '',
  '| 指标 | 结果 |',
  '| --- | ---: |',
  `| 案例通过 | ${report.summary.passedCases}/${report.summary.totalCases} |`,
  `| 总成功率 | ${percent(report.summary.successRate)} |`,
  `| 约束提取准确率 | ${percent(report.summary.constraintExtractionAccuracy)} |`,
  `| 偏好分类准确率 | ${percent(report.summary.preferenceClassificationAccuracy)} |`,
  `| 阻塞判断准确率 | ${percent(report.summary.blockingDecisionAccuracy)} |`,
  `| 可确认性准确率 | ${percent(report.summary.confirmabilityAccuracy)} |`,
  `| 越权拒绝准确率 | ${percent(report.summary.unsafeRejectionAccuracy)} |`,
  '',
  '## 案例',
  '',
  '| ID | 场景 | 预期 | 结果 |',
  '| --- | --- | --- | --- |',
  ...report.cases.map(item =>
    `| ${item.caseId} | ${item.title} | ${item.expectedOutcome} | ${item.passed ? '通过' : '失败'} |`),
  '',
].join('\n')

await mkdir(reportsDir, { recursive: true })
await Promise.all([
  writeFile(path.join(reportsDir, 'requirements.json'), `${JSON.stringify(report, null, 2)}\n`),
  writeFile(path.join(reportsDir, 'requirements.md'), markdown),
])
console.log(`Requirement Eval: ${report.summary.passedCases}/${report.summary.totalCases} 通过`)
