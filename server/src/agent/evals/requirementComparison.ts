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
  estimatedCostUsd: null
}>

export type RequirementComparisonReport = Readonly<{
  schemaVersion: 1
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
    cases: readonly RequirementEvalCaseResult[]
  }>[]
}>

function failureReasons(result: RequirementEvalCaseResult): string[] {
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
): Promise<RequirementComparisonReport> {
  if (!Number.isSafeInteger(config.rounds) || config.rounds < 1 || config.rounds > 10) {
    throw new Error('REQUIREMENT_EVAL_ROUNDS 必须是 1–10 的整数。')
  }
  let modelRequestCount = 0
  const countingModel: AgentRequirementModel = {
    async generateStructured(request) {
      modelRequestCount += 1
      return model.generateStructured(request)
    },
  }
  const rounds: RequirementComparisonReport['rounds'][number][] = []
  for (let round = 1; round <= config.rounds; round += 1) {
    const cases: RequirementEvalCaseResult[] = []
    for (const evalCase of REQUIREMENT_EVAL_CASES) {
      const result = await parseAgentRequirement({
        instruction: evalCase.instruction,
        agentKeyAvailable: true,
      }, { model: countingModel })
      cases.push(scoreRequirementEvalCase(evalCase, result))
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
  return {
    schemaVersion: 1,
    suite: 'sonic-matter-requirement-comparison',
    mode: 'live-opt-in',
    executedAt,
    config,
    local: summarizeRequirementEvalCases(localReport.cases),
    model: {
      ...modelMetrics,
      modelRequestCount,
      estimatedCostUsd: null,
    },
    delta: delta(modelMetrics, localReport.summary),
    failureDistribution,
    rounds,
  }
}
