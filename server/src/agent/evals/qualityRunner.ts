import { analyzeMusicQuality } from '../musicQuality.ts'
import { QUALITY_EVAL_CASES, type QualityEvalCase } from './qualityCases.ts'

export type QualityEvalCaseResult = Readonly<{
  caseId: string
  title: string
  passed: boolean
  diagnosticsPassed: boolean
  metricsPassed: boolean
  observedDiagnosticCodes: readonly string[]
}>

export type QualityEvalReport = Readonly<{
  schemaVersion: 1
  suite: 'sonic-matter-objective-quality-eval'
  mode: 'offline'
  summary: Readonly<{
    totalCases: number
    passedCases: number
    successRate: number
    paidCallCount: 0
    estimatedCostUsd: 0
  }>
  cases: readonly QualityEvalCaseResult[]
  limitations: readonly string[]
}>

export function runQualityEvalCase(evalCase: QualityEvalCase): QualityEvalCaseResult {
  const result = analyzeMusicQuality(evalCase.project)
  if (!result.ok) {
    return {
      caseId: evalCase.id,
      title: evalCase.title,
      passed: false,
      diagnosticsPassed: false,
      metricsPassed: false,
      observedDiagnosticCodes: [],
    }
  }
  const observedDiagnosticCodes = result.report.diagnostics.map(item => item.code)
  const diagnosticsPassed = JSON.stringify(observedDiagnosticCodes) ===
    JSON.stringify(evalCase.expectedDiagnosticCodes)
  const metrics = result.report.metrics as unknown as Record<string, number | null>
  const metricsPassed = Object.entries(evalCase.expectedMetrics).every(([key, value]) =>
    metrics[key] === value)
  return {
    caseId: evalCase.id,
    title: evalCase.title,
    passed: diagnosticsPassed && metricsPassed,
    diagnosticsPassed,
    metricsPassed,
    observedDiagnosticCodes,
  }
}

export function runQualityEvalSuite(): QualityEvalReport {
  const cases = QUALITY_EVAL_CASES.map(runQualityEvalCase)
  return {
    schemaVersion: 1,
    suite: 'sonic-matter-objective-quality-eval',
    mode: 'offline',
    summary: {
      totalCases: cases.length,
      passedCases: cases.filter(item => item.passed).length,
      successRate: cases.length === 0 ? 1 : cases.filter(item => item.passed).length / cases.length,
      paidCallCount: 0,
      estimatedCostUsd: 0,
    },
    cases,
    limitations: [
      '该基线验证客观代理指标的实现，不衡量旋律、和声、情绪表达或游戏场景适配。',
      '主观质量需要后续盲听协议、人类评分与场景内 A/B。',
    ],
  }
}
