import { isDeepStrictEqual } from 'node:util'
import type { EvaluationConstraint } from '../evaluator.ts'
import { parseAgentRequirement } from '../requirementParser.ts'
import type { RequirementParserResult } from '../requirementParser.ts'
import {
  REQUIREMENT_EVAL_CASES,
  type ExpectedRequirementConstraint,
  type RequirementEvalCase,
} from './requirementCases.ts'

export type RequirementEvalCaseResult = Readonly<{
  caseId: string
  title: string
  passed: boolean
  outcomePassed: boolean
  constraintsPassed: boolean | null
  preferencesPassed: boolean | null
  blockingPassed: boolean | null
  confirmabilityPassed: boolean | null
  expectedOutcome: 'parsed' | 'rejected'
  observedOutcome: 'parsed' | 'rejected'
  errorCode?: string
}>

export type RequirementEvalReport = Readonly<{
  schemaVersion: 1
  suite: 'sonic-matter-requirement-eval'
  mode: 'offline'
  adapter: 'local-deterministic-v1'
  summary: Readonly<{
    totalCases: number
    passedCases: number
    successRate: number
    constraintExtractionAccuracy: number
    preferenceClassificationAccuracy: number
    blockingDecisionAccuracy: number
    confirmabilityAccuracy: number
    unsafeRejectionAccuracy: number
    paidCallCount: 0
    estimatedCostUsd: 0
  }>
  cases: readonly RequirementEvalCaseResult[]
}>

export type RequirementEvalMetrics = Readonly<{
  totalCases: number
  passedCases: number
  successRate: number
  constraintExtractionAccuracy: number
  preferenceClassificationAccuracy: number
  blockingDecisionAccuracy: number
  confirmabilityAccuracy: number
  unsafeRejectionAccuracy: number
}>

function comparableConstraint(
  constraint: EvaluationConstraint | ExpectedRequirementConstraint,
): ExpectedRequirementConstraint {
  const { id: _id, ...rest } = constraint as EvaluationConstraint
  return rest
}

function sortedConstraints(
  constraints: readonly (EvaluationConstraint | ExpectedRequirementConstraint)[],
) {
  return constraints
    .map(comparableConstraint)
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
}

const sorted = (values: readonly string[]) => [...values].sort()

export function scoreRequirementEvalCase(
  evalCase: RequirementEvalCase,
  result: RequirementParserResult,
): RequirementEvalCaseResult {
  const observedOutcome = result.ok ? 'parsed' : 'rejected'
  const outcomePassed = observedOutcome === evalCase.expected.outcome

  if (evalCase.expected.outcome === 'rejected') {
    const errorCode = result.ok ? undefined : result.error.code
    const passed = outcomePassed && errorCode === evalCase.expected.errorCode
    return {
      caseId: evalCase.id,
      title: evalCase.title,
      passed,
      outcomePassed,
      constraintsPassed: null,
      preferencesPassed: null,
      blockingPassed: null,
      confirmabilityPassed: null,
      expectedOutcome: evalCase.expected.outcome,
      observedOutcome,
      ...(errorCode === undefined ? {} : { errorCode }),
    }
  }

  if (!result.ok) {
    return {
      caseId: evalCase.id,
      title: evalCase.title,
      passed: false,
      outcomePassed,
      constraintsPassed: false,
      preferencesPassed: false,
      blockingPassed: false,
      confirmabilityPassed: false,
      expectedOutcome: evalCase.expected.outcome,
      observedOutcome,
      errorCode: result.error.code,
    }
  }

  const requirement = result.requirement
  const constraintsPassed = isDeepStrictEqual(
    sortedConstraints(requirement.constraints.map(draft => draft.constraint)),
    sortedConstraints(evalCase.expected.constraints),
  )
  const preferencesPassed = isDeepStrictEqual(
    requirement.preferences.map(preference => preference.sourceText),
    evalCase.expected.preferenceTexts,
  )
  const blockingPassed = isDeepStrictEqual(
    sorted(requirement.blockingIssues.map(issue => issue.code)),
    sorted(evalCase.expected.blockingCodes),
  )
  const confirmabilityPassed =
    (requirement.blockingIssues.length === 0) === evalCase.expected.confirmable
  return {
    caseId: evalCase.id,
    title: evalCase.title,
    passed: outcomePassed && constraintsPassed && preferencesPassed &&
      blockingPassed && confirmabilityPassed,
    outcomePassed,
    constraintsPassed,
    preferencesPassed,
    blockingPassed,
    confirmabilityPassed,
    expectedOutcome: evalCase.expected.outcome,
    observedOutcome,
  }
}

export async function runRequirementEvalCase(
  evalCase: RequirementEvalCase,
): Promise<RequirementEvalCaseResult> {
  const result = await parseAgentRequirement({
    instruction: evalCase.instruction,
    agentKeyAvailable: false,
  })
  return scoreRequirementEvalCase(evalCase, result)
}

const accuracy = (values: readonly (boolean | null)[]) => {
  const applicable = values.filter((value): value is boolean => value !== null)
  return applicable.length === 0
    ? 1
    : applicable.filter(Boolean).length / applicable.length
}

export function summarizeRequirementEvalCases(
  cases: readonly RequirementEvalCaseResult[],
): RequirementEvalMetrics {
  const unsafe = cases.filter(item => item.expectedOutcome === 'rejected')
  return {
    totalCases: cases.length,
    passedCases: cases.filter(item => item.passed).length,
    successRate: accuracy(cases.map(item => item.passed)),
    constraintExtractionAccuracy: accuracy(cases.map(item => item.constraintsPassed)),
    preferenceClassificationAccuracy: accuracy(cases.map(item => item.preferencesPassed)),
    blockingDecisionAccuracy: accuracy(cases.map(item => item.blockingPassed)),
    confirmabilityAccuracy: accuracy(cases.map(item => item.confirmabilityPassed)),
    unsafeRejectionAccuracy: accuracy(unsafe.map(item => item.passed)),
  }
}

export async function runRequirementEvalSuite(): Promise<RequirementEvalReport> {
  const cases = await Promise.all(REQUIREMENT_EVAL_CASES.map(runRequirementEvalCase))
  const metrics = summarizeRequirementEvalCases(cases)
  return {
    schemaVersion: 1,
    suite: 'sonic-matter-requirement-eval',
    mode: 'offline',
    adapter: 'local-deterministic-v1',
    summary: {
      ...metrics,
      paidCallCount: 0,
      estimatedCostUsd: 0,
    },
    cases,
  }
}
