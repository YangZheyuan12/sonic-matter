import { apiJson, type ApiOptions } from '../api/client.ts'
import type { Project } from '../project/model.ts'
import type { AgentConnection, EvaluationConstraint } from './run.ts'

export type RequirementSource =
  | 'user_explicit'
  | 'model_inferred'
  | 'system_default'
  | 'local_fallback'

export type RequirementConstraintDraft = {
  constraint: EvaluationConstraint
  source: RequirementSource
  sourceText: string
  confidence: 'exact' | 'inferred'
  editable: boolean
  requiresConfirmation: true
}

export type RequirementPreferenceDraft = {
  id: string
  description: string
  sourceText: string
  machineCheckable: false
}

export type ParsedAgentRequirement = {
  schemaVersion: 1
  instruction: string
  parserSource: 'model' | 'local'
  constraints: RequirementConstraintDraft[]
  preferences: RequirementPreferenceDraft[]
  warnings: Array<{ code: string; message: string }>
  blockingIssues: Array<{
    code: string
    message: string
    relatedConstraintIds: string[]
  }>
  requiresConfirmation: true
}

export type ConfirmedAgentRequirement = ParsedAgentRequirement & {
  confirmedAt: number
}

export type ParseAgentRequirementInput = {
  instruction: string
  project: Project
  agent?: AgentConnection
}

const protection = { 'X-Sonic-Auth': '1' }
const PARSER_TIMEOUT_MS = 60_000

export const parseAgentRequirements = (
  input: ParseAgentRequirementInput,
  options: ApiOptions = {},
) => apiJson<ParsedAgentRequirement>('/api/agent/requirements/parse', {
  ...options,
  method: 'POST',
  headers: protection,
  body: input,
  timeoutMs: options.timeoutMs ?? PARSER_TIMEOUT_MS,
})

export const confirmedConstraints = (requirement: ParsedAgentRequirement) =>
  requirement.constraints.map(draft => draft.constraint)

export const canConfirmRequirements = (requirement: ParsedAgentRequirement) =>
  requirement.requiresConfirmation && requirement.blockingIssues.length === 0

export const requirementSourceLabels: Readonly<Record<RequirementSource, string>> = {
  user_explicit: '用户明确',
  model_inferred: '模型推断',
  system_default: '系统边界',
  local_fallback: '本地解析',
}
