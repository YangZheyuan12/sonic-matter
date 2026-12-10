import { agentRunSchema, type AgentRun, type AgentStep, type ToolCall } from './types.ts'

export const recoverableRunStatuses = [
  'planning',
  'executing',
  'validating',
  'revising',
] as const

export type RecoverableRunStatus = (typeof recoverableRunStatuses)[number]

const recoverableStatusSet = new Set<AgentRun['status']>(recoverableRunStatuses)

export function isRecoverableRunStatus(
  status: AgentRun['status'],
): status is RecoverableRunStatus {
  return recoverableStatusSet.has(status)
}

function canceledToolCall(call: ToolCall, occurredAt: number): ToolCall {
  if (call.status !== 'pending' && call.status !== 'running') return call
  return {
    id: call.id,
    toolName: call.toolName,
    status: 'canceled',
    inputSummary: call.inputSummary,
    ...(call.status === 'running' ? { startedAt: call.startedAt } : {}),
    finishedAt: Math.max(occurredAt, call.status === 'running' ? call.startedAt : 0),
    errorMessage: '服务进程中断，工具结果未被继续采用。',
  }
}

function canceledStep(step: AgentStep, occurredAt: number): AgentStep {
  const toolCalls = step.toolCalls.map(call => canceledToolCall(call, occurredAt))
  if (step.status !== 'pending' && step.status !== 'running') {
    return { ...step, toolCalls }
  }
  return {
    ...step,
    status: 'canceled',
    toolCalls,
    finishedAt: Math.max(occurredAt, step.startedAt ?? 0),
    errorCode: 'run_interrupted',
    errorMessage: '服务进程中断，本步骤已取消并将从源工程重新执行。',
  }
}

/**
 * 恢复不会猜测内存中的候选工程，而是关闭未完成 Trace 后回到 planning，
 * 后续从持久化的 sourceProject 完整重放。工具只修改候选快照，批准前无外部写入。
 */
export function prepareRunForRecovery(
  run: AgentRun,
  attempt: number,
  rawOccurredAt: number,
): AgentRun {
  if (!isRecoverableRunStatus(run.status)) {
    throw new Error(`状态 ${run.status} 不能执行自动恢复。`)
  }
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error('恢复次数必须是正整数。')
  }
  const occurredAt = Math.max(Math.floor(rawOccurredAt), run.updatedAt)
  const steps = run.steps.map(step => canceledStep(step, occurredAt))
  if (steps.length < 32) {
    steps.push({
      id: `recovery-${String(attempt).padStart(2, '0')}`,
      kind: 'planning',
      status: 'succeeded',
      title: `服务重启恢复（第 ${attempt} 次）`,
      summary: '已放弃中断时的内存候选工程，将从持久化源工程重新规划和执行。',
      toolCalls: [],
      startedAt: occurredAt,
      finishedAt: occurredAt,
    })
  }
  const { errorCode: _errorCode, errorMessage: _errorMessage, ...withoutError } = run
  return agentRunSchema.parse({
    ...withoutError,
    status: 'planning',
    updatedAt: occurredAt,
    summary: '服务重启后正在从源工程恢复执行。',
    steps,
  })
}
