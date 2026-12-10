import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareRunForRecovery } from './runRecovery.ts'
import type { AgentRun } from './types.ts'

const interruptedRun = (): AgentRun => ({
  id: 'recover-run-1',
  status: 'executing',
  instruction: '把主旋律改成大提琴',
  createdAt: 1_000,
  updatedAt: 1_100,
  errorCode: 'stale_error',
  errorMessage: '旧错误',
  steps: [{
    id: 'plan-1',
    kind: 'planning',
    status: 'succeeded',
    title: '初始计划',
    summary: '计划已完成',
    toolCalls: [],
    startedAt: 1_010,
    finishedAt: 1_020,
  }, {
    id: 'tool-1',
    kind: 'tool',
    status: 'running',
    title: '更新轨道',
    toolCalls: [{
      id: 'call-1',
      toolName: 'update_track',
      status: 'running',
      inputSummary: '{"trackId":"melody"}',
      startedAt: 1_100,
    }],
    startedAt: 1_100,
  }],
})

test('恢复会关闭未完成 Trace、清除旧错误并回到 planning', () => {
  const original = interruptedRun()
  const snapshot = structuredClone(original)
  const recovered = prepareRunForRecovery(original, 1, 1_200)

  assert.deepEqual(original, snapshot)
  assert.equal(recovered.status, 'planning')
  assert.equal(recovered.updatedAt, 1_200)
  assert.equal(recovered.errorCode, undefined)
  assert.equal(recovered.errorMessage, undefined)
  assert.equal(recovered.steps[0]?.status, 'succeeded')
  assert.equal(recovered.steps[1]?.status, 'canceled')
  assert.equal(recovered.steps[1]?.toolCalls[0]?.status, 'canceled')
  assert.equal(recovered.steps[1]?.toolCalls[0]?.finishedAt, 1_200)
  assert.equal(recovered.steps[2]?.id, 'recovery-01')
  assert.match(recovered.steps[2]?.summary ?? '', /源工程重新规划/)
})

test('待审批与终态 Run 不会被当作中断执行恢复', () => {
  for (const status of ['awaiting_approval', 'completed', 'failed', 'canceled'] as const) {
    assert.throws(
      () => prepareRunForRecovery({ ...interruptedRun(), status }, 1, 1_200),
      /不能执行自动恢复/,
    )
  }
})
