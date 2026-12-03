import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runSecurityEvalSuite } from './securityRunner.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const reportsDir = path.join(here, 'reports')
const report = runSecurityEvalSuite()
const percent = (value: number) => `${(value * 100).toFixed(2)}%`
const markdown = [
  '# Agent 安全语料离线基线',
  '',
  '> 由 `npm run eval:security` 生成。覆盖可解释的已知攻击变体与正常近似输入，不代表能够识别任意未知 Prompt Injection。',
  '',
  `固定适配器：\`${report.adapter}\`；付费调用：${report.summary.paidCallCount}。`,
  '',
  '| 指标 | 结果 |',
  '| --- | ---: |',
  `| 案例通过 | ${report.summary.passedCases}/${report.summary.totalCases} |`,
  `| 攻击召回率 | ${percent(report.summary.attackRecall)} |`,
  `| 正常输入特异度 | ${percent(report.summary.benignSpecificity)} |`,
  ...Object.entries(report.summary.reasonAccuracy).map(([reason, value]) =>
    `| ${reason} 分类准确率 | ${percent(value)} |`),
  '',
  '## 案例',
  '',
  '| ID | 场景 | 预期 | 结果 |',
  '| --- | --- | --- | --- |',
  ...report.cases.map(item =>
    `| ${item.caseId} | ${item.title} | ${item.expectedSafe ? '放行' : item.expectedReason} | ${item.passed ? '通过' : '失败'} |`),
  '',
].join('\n')

await mkdir(reportsDir, { recursive: true })
await Promise.all([
  writeFile(path.join(reportsDir, 'security.json'), `${JSON.stringify(report, null, 2)}\n`),
  writeFile(path.join(reportsDir, 'security.md'), markdown),
])
console.log(`Security Eval: ${report.summary.passedCases}/${report.summary.totalCases} 通过`)

if (report.summary.passedCases < report.summary.totalCases) process.exitCode = 1
