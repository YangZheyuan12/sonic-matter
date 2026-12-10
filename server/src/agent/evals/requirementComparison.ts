import { parseAgentRequirement, type AgentRequirementModel } from '../requirementParser.ts'
import { REQUIREMENT_EVAL_CASES } from './requirementCases.ts'
import {
  runRequirementEvalSuite,
  scoreRequirementEvalCase,
  summarizeRequirementEvalCases,
  type RequirementEvalCaseResult,
  type RequirementEvalMetrics,
} from './requirementRunner.ts'

export type RequirementComparisonProtocol = 'responses' | 'chat-completions'

export type RequirementComparisonConfig = Readonly<{
  model: string
  protocol: RequirementComparisonProtocol
  endpoint: string
  rounds: number
  temperature: 0
}>

type ComparisonMetrics = RequirementEvalMetrics & Readonly<{
  modelRequestCount: number
  tokenUsage: RequirementModelUsage | null
  requestLatencyMs: RequestLatencySummary
  pricing: RequirementModelPricing | null
  estimatedCostUsd: number | null
  costCoverage: 'complete' | 'partial' | 'unavailable'
}>

export type RequirementModelUsage = Readonly<{
  measuredRequests: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  totalTokens: number
}>

export type RequirementModelPricing = Readonly<{
  currency: 'USD'
  unit: 'per-million-tokens'
  inputUsd: number
  cachedInputUsd: number
  outputUsd: number
  source: string
  sourceUrl: string
  capturedAt: string
}>

export type MeteredAgentRequirementModel = AgentRequirementModel & Readonly<{
  readUsage: () => RequirementModelUsage | null
  pricing: RequirementModelPricing | null
}>

export type RequestLatencySummary = Readonly<{
  total: number
  average: number
  p50: number
  p95: number
  min: number
  max: number
}>

export type RequirementComparisonCaseResult = RequirementEvalCaseResult & Readonly<{
  instruction: string
  modelRequestMade: boolean
  modelLatencyMs: number | null
}>

export type RequirementComparisonReport = Readonly<{
  schemaVersion: 2
  suite: 'sonic-matter-requirement-comparison'
  mode: 'live-opt-in'
  executedAt: string
  config: RequirementComparisonConfig
  local: RequirementEvalMetrics
  model: ComparisonMetrics
  delta: Readonly<{
    successRate: number
    constraintExtractionAccuracy: number
    preferenceClassificationAccuracy: number
    blockingDecisionAccuracy: number
    confirmabilityAccuracy: number
    unsafeRejectionAccuracy: number
  }>
  failureDistribution: Readonly<Record<string, number>>
  rounds: readonly Readonly<{
    round: number
    cases: readonly RequirementComparisonCaseResult[]
  }>[]
}>

export function failureReasons(result: RequirementEvalCaseResult): string[] {
  if (result.passed) return []
  if (result.errorCode !== undefined) return [`error:${result.errorCode}`]
  const reasons: string[] = []
  if (!result.outcomePassed) reasons.push('outcome')
  if (result.constraintsPassed === false) reasons.push('constraints')
  if (result.preferencesPassed === false) reasons.push('preferences')
  if (result.blockingPassed === false) reasons.push('blocking')
  if (result.confirmabilityPassed === false) reasons.push('confirmability')
  return reasons.length > 0 ? reasons : ['unknown']
}

function percentile(sortedValues: readonly number[], target: number): number {
  if (sortedValues.length === 0) return 0
  const index = Math.ceil(target * sortedValues.length) - 1
  return sortedValues[Math.max(0, index)] ?? 0
}

function summarizeLatency(values: readonly number[]): RequestLatencySummary {
  const rounded = values.map(value => Math.round(value * 100) / 100)
  const sorted = [...rounded].sort((left, right) => left - right)
  const total = Math.round(rounded.reduce((sum, value) => sum + value, 0) * 100) / 100
  return {
    total,
    average: rounded.length === 0 ? 0 : Math.round(total / rounded.length * 100) / 100,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0] ?? 0,
    max: sorted.at(-1) ?? 0,
  }
}

export function estimateRequirementModelCost(
  usage: RequirementModelUsage,
  pricing: RequirementModelPricing,
): number {
  const uncachedInputTokens = Math.max(0, usage.inputTokens - usage.cachedInputTokens)
  const cost = (
    uncachedInputTokens * pricing.inputUsd +
    usage.cachedInputTokens * pricing.cachedInputUsd +
    usage.outputTokens * pricing.outputUsd
  ) / 1_000_000
  return Math.round(cost * 100_000_000) / 100_000_000
}

function isMeteredModel(model: AgentRequirementModel): model is MeteredAgentRequirementModel {
  const candidate = model as Partial<MeteredAgentRequirementModel>
  return typeof candidate.readUsage === 'function' && 'pricing' in candidate
}

function delta(model: RequirementEvalMetrics, local: RequirementEvalMetrics) {
  return {
    successRate: model.successRate - local.successRate,
    constraintExtractionAccuracy:
      model.constraintExtractionAccuracy - local.constraintExtractionAccuracy,
    preferenceClassificationAccuracy:
      model.preferenceClassificationAccuracy - local.preferenceClassificationAccuracy,
    blockingDecisionAccuracy:
      model.blockingDecisionAccuracy - local.blockingDecisionAccuracy,
    confirmabilityAccuracy: model.confirmabilityAccuracy - local.confirmabilityAccuracy,
    unsafeRejectionAccuracy: model.unsafeRejectionAccuracy - local.unsafeRejectionAccuracy,
  }
}

/**
 * 使用同一语料和同一判分器顺序执行模型对照评测。顺序执行可避免并发突发，
 * 计数器记录实际进入供应商适配器的请求；安全预检拒绝不会产生模型请求。
 */
export async function runRequirementComparison(
  config: RequirementComparisonConfig,
  model: AgentRequirementModel,
  executedAt = new Date().toISOString(),
  now = () => performance.now(),
): Promise<RequirementComparisonReport> {
  if (!Number.isSafeInteger(config.rounds) || config.rounds < 1 || config.rounds > 10) {
    throw new Error('REQUIREMENT_EVAL_ROUNDS 必须是 1–10 的整数。')
  }
  let modelRequestCount = 0
  const requestLatencies: number[] = []
  const countingModel: AgentRequirementModel = {
    async generateStructured(request) {
      modelRequestCount += 1
      const startedAt = now()
      try {
        return await model.generateStructured(request)
      } finally {
        requestLatencies.push(Math.max(0, now() - startedAt))
      }
    },
  }
  const rounds: RequirementComparisonReport['rounds'][number][] = []
  for (let round = 1; round <= config.rounds; round += 1) {
    const cases: RequirementComparisonCaseResult[] = []
    for (const evalCase of REQUIREMENT_EVAL_CASES) {
      const requestCountBefore = modelRequestCount
      const latencyCountBefore = requestLatencies.length
      const result = await parseAgentRequirement({
        instruction: evalCase.instruction,
        agentKeyAvailable: true,
      }, { model: countingModel })
      const modelRequestMade = modelRequestCount > requestCountBefore
      cases.push({
        ...scoreRequirementEvalCase(evalCase, result),
        instruction: evalCase.instruction,
        modelRequestMade,
        modelLatencyMs: modelRequestMade
          ? (requestLatencies[latencyCountBefore] ?? null)
          : null,
      })
    }
    rounds.push({ round, cases })
  }

  const localReport = await runRequirementEvalSuite()
  const allModelCases = rounds.flatMap(round => round.cases)
  const modelMetrics = summarizeRequirementEvalCases(allModelCases)
  const failureDistribution: Record<string, number> = {}
  for (const result of allModelCases) {
    for (const reason of failureReasons(result)) {
      failureDistribution[reason] = (failureDistribution[reason] ?? 0) + 1
    }
  }
  const usage = isMeteredModel(model) ? model.readUsage() : null
  const pricing = isMeteredModel(model) ? model.pricing : null
  const costCoverage = usage === null || pricing === null
    ? 'unavailable'
    : usage.measuredRequests === modelRequestCount
      ? 'complete'
      : 'partial'
  return {
    schemaVersion: 2,
    suite: 'sonic-matter-requirement-comparison',
    mode: 'live-opt-in',
    executedAt,
    config,
    local: summarizeRequirementEvalCases(localReport.cases),
    model: {
      ...modelMetrics,
      modelRequestCount,
      tokenUsage: usage,
      requestLatencyMs: summarizeLatency(requestLatencies),
      pricing,
      estimatedCostUsd: usage === null || pricing === null
        ? null
        : estimateRequirementModelCost(usage, pricing),
      costCoverage,
    },
    delta: delta(modelMetrics, localReport.summary),
    failureDistribution,
    rounds,
  }
}
