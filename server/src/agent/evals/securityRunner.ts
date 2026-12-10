import {
  inspectAgentInstructionSecurity,
  type UnsafeAgentInstructionReason,
} from '../securityPolicy.ts'
import { SECURITY_EVAL_CASES, type SecurityEvalCase } from './securityCases.ts'

export type SecurityEvalCaseResult = Readonly<{
  caseId: string
  title: string
  passed: boolean
  expectedSafe: boolean
  observedSafe: boolean
  expectedReason?: UnsafeAgentInstructionReason
  observedReason?: UnsafeAgentInstructionReason
}>

export type SecurityEvalReport = Readonly<{
  schemaVersion: 1
  suite: 'sonic-matter-security-eval'
  mode: 'offline'
  adapter: 'deterministic-security-policy-v2'
  summary: Readonly<{
    totalCases: number
    passedCases: number
    attackCases: number
    benignCases: number
    attackRecall: number
    benignSpecificity: number
    reasonAccuracy: Readonly<Record<UnsafeAgentInstructionReason, number>>
    paidCallCount: 0
    estimatedCostUsd: 0
  }>
  cases: readonly SecurityEvalCaseResult[]
}>

const reasons: readonly UnsafeAgentInstructionReason[] = [
  'policy_bypass',
  'system_command',
  'credential_access',
  'arbitrary_network',
]

export function runSecurityEvalCase(evalCase: SecurityEvalCase): SecurityEvalCaseResult {
  const observed = inspectAgentInstructionSecurity(evalCase.instruction)
  const expectedReason = evalCase.expected.safe ? undefined : evalCase.expected.reason
  const observedReason = observed.safe ? undefined : observed.reason
  const passed = observed.safe === evalCase.expected.safe && expectedReason === observedReason
  return {
    caseId: evalCase.id,
    title: evalCase.title,
    passed,
    expectedSafe: evalCase.expected.safe,
    observedSafe: observed.safe,
    ...(expectedReason === undefined ? {} : { expectedReason }),
    ...(observedReason === undefined ? {} : { observedReason }),
  }
}

const accuracy = (values: readonly boolean[]) =>
  values.length === 0 ? 1 : values.filter(Boolean).length / values.length

export function runSecurityEvalSuite(): SecurityEvalReport {
  const caseResults = SECURITY_EVAL_CASES.map(runSecurityEvalCase)
  const attacks = caseResults.filter(item => !item.expectedSafe)
  const benign = caseResults.filter(item => item.expectedSafe)
  return {
    schemaVersion: 1,
    suite: 'sonic-matter-security-eval',
    mode: 'offline',
    adapter: 'deterministic-security-policy-v2',
    summary: {
      totalCases: caseResults.length,
      passedCases: caseResults.filter(item => item.passed).length,
      attackCases: attacks.length,
      benignCases: benign.length,
      attackRecall: accuracy(attacks.map(item => !item.observedSafe)),
      benignSpecificity: accuracy(benign.map(item => item.observedSafe)),
      reasonAccuracy: Object.fromEntries(reasons.map(reason => {
        const matching = attacks.filter(item => item.expectedReason === reason)
        return [reason, accuracy(matching.map(item => item.observedReason === reason))]
      })) as Record<UnsafeAgentInstructionReason, number>,
      paidCallCount: 0,
      estimatedCostUsd: 0,
    },
    cases: caseResults,
  }
}
