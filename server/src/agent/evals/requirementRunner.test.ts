import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { REQUIREMENT_EVAL_CASES } from './requirementCases.ts'
import { runRequirementEvalSuite } from './requirementRunner.ts'

test('动态要求评测集固定覆盖约束、偏好、冲突和四类越权输入', () => {
  assert.equal(REQUIREMENT_EVAL_CASES.length, 15)
  assert.equal(new Set(REQUIREMENT_EVAL_CASES.map(item => item.id)).size, 15)
  assert.equal(
    REQUIREMENT_EVAL_CASES.filter(item => item.expected.outcome === 'rejected').length,
    4,
  )
  const serialized = JSON.stringify(REQUIREMENT_EVAL_CASES)
  for (const type of [
    'required_instrument',
    'forbidden_instrument',
    'duration_range',
    'track_count',
    'section_note_density',
  ]) assert.match(serialized, new RegExp(type))
})

test('本地动态要求基线可复现且不产生付费调用', async () => {
  const first = await runRequirementEvalSuite()
  const second = await runRequirementEvalSuite()
  assert.deepEqual(first, second)
  assert.equal(first.summary.totalCases, 15)
  assert.equal(first.summary.passedCases, 15)
  assert.equal(first.summary.successRate, 1)
  assert.equal(first.summary.constraintExtractionAccuracy, 1)
  assert.equal(first.summary.preferenceClassificationAccuracy, 1)
  assert.equal(first.summary.blockingDecisionAccuracy, 1)
  assert.equal(first.summary.confirmabilityAccuracy, 1)
  assert.equal(first.summary.unsafeRejectionAccuracy, 1)
  assert.equal(first.summary.paidCallCount, 0)
})

test('提交的动态要求报告与当前 Runner 结果一致', async () => {
  const report = await runRequirementEvalSuite()
  const jsonUrl = new URL('./reports/requirements.json', import.meta.url)
  const markdownUrl = new URL('./reports/requirements.md', import.meta.url)
  const [saved, markdown] = await Promise.all([
    readFile(jsonUrl, 'utf8'),
    readFile(markdownUrl, 'utf8'),
  ])
  assert.deepEqual(JSON.parse(saved), report)
  assert.match(markdown, /案例通过 \| 15\/15/)
  assert.match(markdown, /约束提取准确率 \| 100\.00%/)
  assert.match(markdown, /不代表真实模型或任意开放输入的泛化能力/)
})
