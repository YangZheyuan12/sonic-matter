import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { QUALITY_EVAL_CASES } from './qualityCases.ts'
import { runQualityEvalSuite } from './qualityRunner.ts'

test('质量语料固定覆盖结构健康、描述指标、静音与混合轨', () => {
  assert.equal(QUALITY_EVAL_CASES.length, 8)
  assert.equal(new Set(QUALITY_EVAL_CASES.map(item => item.id)).size, 8)
  assert.equal(Object.isFrozen(QUALITY_EVAL_CASES), true)
  const serialized = JSON.stringify(QUALITY_EVAL_CASES)
  for (const expected of [
    'same_pitch_overlap',
    'note_outside_project',
    'silent_midi_track',
    'flat_velocity',
    'audio',
  ]) assert.match(serialized, new RegExp(expected))
})

test('质量基线可重复且不产生付费调用或审美总分', () => {
  const first = runQualityEvalSuite()
  const second = runQualityEvalSuite()
  assert.deepEqual(first, second)
  assert.equal(first.summary.totalCases, 8)
  assert.equal(first.summary.passedCases, 8)
  assert.equal(first.summary.successRate, 1)
  assert.equal(first.summary.paidCallCount, 0)
  assert.doesNotMatch(JSON.stringify(first), /aestheticScore|审美总分/)
  assert.match(first.limitations.join(' '), /主观质量/)
})

test('提交的质量报告与当前 Runner 结果一致', async () => {
  const report = runQualityEvalSuite()
  const [saved, markdown] = await Promise.all([
    readFile(new URL('./reports/quality.json', import.meta.url), 'utf8'),
    readFile(new URL('./reports/quality.md', import.meta.url), 'utf8'),
  ])
  assert.deepEqual(JSON.parse(saved), report)
  assert.match(markdown, /案例通过 \| 8\/8/)
  assert.match(markdown, /不输出审美总分/)
  assert.match(markdown, /主观质量需要后续盲听协议/)
})
